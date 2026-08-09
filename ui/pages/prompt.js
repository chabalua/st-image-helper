import {
    badge,
    banner,
    button,
    card,
    clearChildren,
    disclosure,
    el,
    formGroup,
    formRow,
    iconButton,
    input,
    select,
    toggle,
} from '../dom-helpers.js';
import { OpenAICompatibleLlmAdapter } from '../../lib/openai-compatible-llm.js';
import {
    PROMPT_AUTHORING_MODE,
    PROMPT_CONTEXT_SLOT,
    compilePromptAuthoringMessages,
    createDefaultPromptPreset,
    createPromptBlock,
    createPromptPresetLibrary,
    exportPromptPresetDocument,
    importPromptPresetDocuments,
    normalizePromptPreset,
    removePromptPresetFromLibrary,
} from '../../lib/prompt-authoring.js';
import {
    buildProfileKey,
    getCharacterDisplayName,
    resolveCharacterKey,
} from '../../lib/character-resolver.js';
import {
    getAvailableLorebooks,
    getLinkedLorebookNames,
} from '../../lib/lorebook-adapter.js';
import { resolveLorebookContext } from '../../lib/lorebook-context-resolver.js';
import { resolveSceneCharacterMemoryContext as resolveCharacterMemoryContext } from '../../lib/character-memory-context.js';
import { resolveSceneCharacters } from '../../lib/scene-character-resolver.js';
import {
    patchCharacterProfile,
    prepareCharacterProfile,
} from '../../lib/lora-profile-editor.js';
import { confirmPromptAction } from '../prompt-dialogs.js';

const MODE_OPTIONS = [
    { value: PROMPT_AUTHORING_MODE.GENERAL, label: 'Prompt tổng' },
    { value: PROMPT_AUTHORING_MODE.PRESET, label: 'Preset' },
];

const ROLE_OPTIONS = [
    { value: 'system', label: 'System' },
    { value: 'user', label: 'User' },
    { value: 'assistant', label: 'Assistant' },
];

const SLOT_OPTIONS = [
    { value: PROMPT_CONTEXT_SLOT.NONE, label: 'Nội dung tĩnh' },
    { value: PROMPT_CONTEXT_SLOT.LOREBOOK, label: 'Lorebook đã phân giải' },
    { value: PROMPT_CONTEXT_SLOT.CHAT_HISTORY, label: 'Lịch sử chat' },
    { value: PROMPT_CONTEXT_SLOT.LATEST_SCENE, label: 'Cảnh mới nhất' },
];

let activePromptTab = 'authoring';

export const PromptPage = {
    render: async context => {
        const { store, shell, hostAdapter: host } = context;
        const settings = store.getSettings();
        const prompt = settings.promptInjection;
        const mode = prompt.authoringMode === PROMPT_AUTHORING_MODE.PRESET
            ? PROMPT_AUTHORING_MODE.PRESET
            : PROMPT_AUTHORING_MODE.GENERAL;
        const characterMemoryContext = resolveCharacterMemoryContext({
            settings,
            context: host,
            mesId: currentMessageIndex(host),
        });
        const rerender = () => shell.router.navigate('prompt', context);
        const updateSection = (section, patch, shouldRerender = false) => {
            store.updateSettings({ [section]: patch });
            shell.setDirty(true);
            if (shouldRerender) rerender();
        };
        const updatePrompt = (patch, shouldRerender = false) => {
            updateSection('promptInjection', patch, shouldRerender);
        };

        const title = el('h2', { className: 'ih46-page-title' }, 'AI tạo mô tả ảnh');
        const desc = el(
            'p',
            { className: 'ih46-page-desc' },
            'Soạn hướng dẫn, chọn nguồn dữ liệu và kiểm tra nội dung trước khi gửi cho AI.',
        );
        const enabledToggle = toggle(
            prompt.enabled,
            value => updatePrompt({ enabled: value }),
            'Bật LLM tạo prompt độc lập',
        );
        const modeCard = card(
            'Cách soạn mô tả',
            formGroup(null, enabledToggle, {
                hint: 'Image Helper chỉ bọc kết quả bằng IMG_GEN; nội dung prompt ảnh do chỉ dẫn bên dưới quyết định.',
            }),
            formGroup('Chế độ', select(
                MODE_OPTIONS,
                mode,
                value => updatePrompt({ authoringMode: value }, true),
                { 'aria-label': 'Chế độ soạn prompt' },
            )),
            formGroup('Dạng phản hồi', select([
                { value: 'json-insertions', label: 'JSON insertions theo đoạn' },
                { value: 'raw-prompt', label: 'Một raw prompt' },
            ], prompt.outputContract, value => updatePrompt({ outputContract: value }))),
            mode === PROMPT_AUTHORING_MODE.PRESET
                ? el(
                    'div',
                    { className: 'ih46-prompt-runtime-defaults' },
                    banner('Khi dùng preset st-chatu8, ba giá trị này sẽ hiện lại để bạn đổi trước mỗi lần bấm Tạo prompt ảnh.', 'info'),
                    formRow(
                        formGroup('Số prompt ảnh mặc định', input(
                            'number',
                            prompt.targetImageCount || 1,
                            value => updatePrompt({ targetImageCount: clampImagePromptCount(value) }),
                            { min: 1, max: 8, step: 1, 'aria-label': 'Số prompt ảnh mong muốn' },
                        ), {
                            hint: 'Liên kết với {@getvar::生图数量@}; mỗi prompt được đưa vào queue riêng.',
                        }),
                        formGroup('Góc nhìn mặc định', input(
                            'text',
                            prompt.viewpointRequirement || '',
                            value => updatePrompt({ viewpointRequirement: value }),
                            { placeholder: 'Ví dụ: góc thấp, từ phía sau, POV…' },
                        )),
                    ),
                    formGroup('Yêu cầu phụ mặc định', createTextarea(
                        prompt.additionalRequirement || '',
                        value => updatePrompt({ additionalRequirement: value }),
                        'Ví dụ: ưu tiên cao trào cuối đoạn…',
                        3,
                    ), {
                        hint: 'Góc nhìn và yêu cầu phụ được đưa vào {{用户需求}} của preset hiện tại.',
                    }),
                )
                : null,
            buildCharacterMemoryVariableHelp(characterMemoryContext),
            mode === PROMPT_AUTHORING_MODE.PRESET
                ? buildPresetAuthoring({ prompt, updatePrompt, rerender })
                : buildGeneralAuthoring({ prompt, updatePrompt, rerender }),
        );

        const availableLorebooks = await getAvailableLorebooks(host);
        const lorebookControls = buildLorebookSources({
            store,
            shell,
            host,
            availableLorebooks,
            rerender,
            prompt,
            updatePrompt,
        });
        const previewCard = buildCompiledPreview({ store, host });
        const llmConnectionCard = buildLlmConnection({ store, shell });
        const tabs = createPromptTabs([
            { id: 'authoring', label: 'Soạn mô tả', content: modeCard },
            { id: 'sources', label: 'Nguồn dữ liệu', content: lorebookControls },
            { id: 'preview', label: 'Xem trước', content: previewCard },
            { id: 'connection', label: 'Kết nối AI', content: llmConnectionCard },
        ]);

        return el(
            'div',
            { className: 'ih46-page ih46-page-wide ih46-prompt-authoring-page' },
            title,
            desc,
            tabs,
        );
    },
    unmount: () => {},
};

function createPromptTabs(items) {
    if (!items.some(item => item.id === activePromptTab)) activePromptTab = items[0]?.id || '';
    const tabBar = el('div', {
        className: 'ih46-tab-bar ih46-prompt-tab-bar',
        role: 'tablist',
        'aria-label': 'Các bước tạo mô tả ảnh',
    });
    const panels = {};
    const buttons = {};

    const activate = (tabId, shouldFocus = false) => {
        if (!buttons[tabId]) return;
        activePromptTab = tabId;
        Object.entries(buttons).forEach(([id, tabButton]) => {
            const active = id === tabId;
            tabButton.classList.toggle('active', active);
            tabButton.setAttribute('aria-selected', String(active));
            tabButton.setAttribute('tabindex', active ? '0' : '-1');
        });
        Object.entries(panels).forEach(([id, panel]) => {
            panel.hidden = id !== tabId;
        });
        if (shouldFocus) buttons[tabId].focus();
    };

    items.forEach((item, index) => {
        const active = item.id === activePromptTab;
        const tabId = `ih46-prompt-tab-${item.id}`;
        const panelId = `ih46-prompt-panel-${item.id}`;
        const tabButton = el('button', {
            className: `ih46-tab-btn${active ? ' active' : ''}`,
            type: 'button',
            id: tabId,
            role: 'tab',
            'aria-controls': panelId,
            'aria-selected': String(active),
            tabindex: active ? '0' : '-1',
        }, item.label);
        tabButton.addEventListener('click', () => activate(item.id));
        tabButton.addEventListener('keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const nextIndex = event.key === 'Home'
                ? 0
                : event.key === 'End'
                    ? items.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
            activate(items[nextIndex].id, true);
        });
        buttons[item.id] = tabButton;
        panels[item.id] = el('div', {
            className: 'ih46-tab-content ih46-prompt-tab-content',
            id: panelId,
            role: 'tabpanel',
            'aria-labelledby': tabId,
            tabindex: '0',
            hidden: !active,
        }, item.content);
        tabBar.appendChild(tabButton);
    });

    return el('div', { className: 'ih46-prompt-tabs' }, tabBar, ...Object.values(panels));
}

function buildCharacterMemoryVariableHelp(memoryContext) {
    const variables = [
        ['{{character_memory}} / {{角色记忆}}', 'Toàn bộ dữ kiện ổn định đã duyệt'],
        ['{{character_identity}} / {{角色身份}}', 'Danh tính'],
        ['{{character_appearance}} / {{角色外观}}', 'Ngoại hình ổn định'],
        ['{{character_prompt_anchors}}', 'Anchor dương'],
        ['{{character_negative_anchors}}', 'Anchor âm'],
        ['{{character_memory_revision}}', 'Revision dùng để kiểm tra snapshot'],
        ['{{角色启用列表}}', 'Alias tương thích preset Krea 2/st-chatu8'],
    ];
    return disclosure(
        'Biến Character Memory cho Krea 2',
        el(
            'div',
            { className: 'ih46-lora-result-list' },
            banner(
                memoryContext.available
                    ? `Đang xem ${memoryContext.displayName} · revision ${memoryContext.revision}. Chỉ approved được đưa vào preview/runtime.`
                    : 'Nhân vật hiện tại chưa có dữ kiện approved; các biến này sẽ thành chuỗi rỗng.',
                memoryContext.available ? 'info' : 'warning',
            ),
            ...variables.map(([macro, description]) => el(
                'div',
                { className: 'ih46-lora-result ih46-lora-result-active' },
                el('code', null, macro),
                el('span', { className: 'ih46-text-muted' }, description),
            )),
        ),
    );
}

function buildGeneralAuthoring({ prompt, updatePrompt }) {
    const enginePrompt = createTextarea(
        prompt.enginePrompt,
        value => updatePrompt({ enginePrompt: value }),
        'Dán toàn bộ system prompt / prompt engine tại đây…',
        14,
    );
    const legacyTemplates = Array.isArray(prompt.templates) ? prompt.templates : [];
    const templateName = input('text', '', () => {}, { placeholder: 'Tên mẫu mới' });
    const templateSelect = select([
        { value: '', label: '-- Chọn mẫu Prompt tổng --' },
        ...legacyTemplates.map(item => ({ value: item.id, label: item.name || item.id })),
    ], prompt.activeTemplateId || '', id => {
        const selected = legacyTemplates.find(item => item.id === id);
        if (!selected) return;
        updatePrompt({
            activeTemplateId: id,
            enginePrompt: selected.enginePrompt || '',
            globalPrefix: selected.globalPrefix || '',
            globalSuffix: selected.globalSuffix || '',
            negativePrefix: selected.negativePrefix || '',
        }, true);
    });
    const saveTemplate = () => {
        const name = templateName.value.trim();
        if (!name) return;
        const item = {
            id: `tpl_${Date.now().toString(36)}`,
            name,
            enginePrompt: prompt.enginePrompt || '',
            globalPrefix: prompt.globalPrefix || '',
            globalSuffix: prompt.globalSuffix || '',
            negativePrefix: prompt.negativePrefix || '',
        };
        updatePrompt({
            templates: [...legacyTemplates, item],
            activeTemplateId: item.id,
        }, true);
    };
    const deleteTemplate = () => {
        if (!templateSelect.value) return;
        updatePrompt({
            templates: legacyTemplates.filter(item => item.id !== templateSelect.value),
            activeTemplateId: null,
        }, true);
    };
    return el(
        'div',
        { className: 'ih46-prompt-mode-panel' },
        banner('Prompt tổng dùng trực tiếp enginePrompt hiện có nên hành vi request cũ được giữ nguyên.', 'info'),
        formGroup('Prompt tổng', enginePrompt),
        disclosure('Mẫu Prompt tổng đã lưu', el(
            'div',
            { className: 'ih46-prompt-template-tools' },
            formGroup('Mẫu đang chọn', templateSelect, {
                hint: 'Các template v46/v45 cũ vẫn được giữ nguyên, kể cả field chưa dùng trong giao diện mới.',
            }),
            formRow(
                formGroup('Tên mẫu', templateName),
                el(
                    'div',
                    { className: 'ih46-flex-center ih46-gap-3' },
                    button('Lưu mẫu', saveTemplate, 'primary', { icon: 'fa-bookmark' }),
                    button('Xóa mẫu', deleteTemplate, 'danger', {
                        icon: 'fa-trash',
                        disabled: !prompt.activeTemplateId,
                    }),
                ),
            ),
        )),
    );
}

function buildPresetAuthoring({ prompt, updatePrompt }) {
    const library = createPromptPresetLibrary(prompt);
    const preset = library.activePreset;
    let currentPresets = library.presets;
    let currentPreset = preset;
    let currentActivePresetId = library.activePresetId;
    const status = el('div', { className: 'ih46-preset-io-status', role: 'status' });
    const persistLibrary = (presets, activePresetId, shouldRerender = true) => {
        const activePreset = presets.find(item => item.id === activePresetId) || presets[0];
        currentPresets = presets;
        currentPreset = activePreset;
        currentActivePresetId = activePreset.id;
        updatePrompt({
            presetLibrary: presets,
            activePresetId: activePreset.id,
            // Active mirror retained for older v46 builds and migrations.
            preset: activePreset,
        }, shouldRerender);
    };
    const savePreset = (nextPreset, shouldRerender = true) => {
        const normalized = { ...normalizePromptPreset(nextPreset), id: currentPreset.id };
        const presets = currentPresets.map(item => item.id === currentPreset.id ? normalized : item);
        persistLibrary(presets, currentPreset.id, shouldRerender);
    };
    const fileInput = el('input', {
        type: 'file',
        accept: '.json,application/json',
        className: 'ih46-visually-hidden',
        'aria-label': 'Nhập preset JSON',
        'aria-hidden': 'true',
        tabindex: '-1',
    });
    fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
            const raw = JSON.parse(await file.text());
            const imported = importPromptPresetDocuments(raw, {
                name: file.name.replace(/\.json$/i, ''),
                sourceFileName: file.name,
            });
            const usedIds = new Set(currentPresets.map(item => item.id));
            const importedAt = new Date().toISOString();
            const additions = imported.map((item, index) => ({
                ...item,
                id: createUniquePresetId(item.id || item.name, usedIds),
                sourceFileName: item.sourceFileName || file.name,
                importedAt,
                sourceProfileIndex: index,
            }));
            const presets = [...currentPresets, ...additions];
            persistLibrary(presets, additions[0].id);
        } catch (error) {
            status.textContent = `Không nhập được preset: ${error?.message || String(error)}`;
            status.className = 'ih46-preset-io-status ih46-text-danger';
        } finally {
            fileInput.value = '';
        }
    });
    const exportPreset = () => {
        try {
            const document = exportPromptPresetDocument(currentPreset);
            const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = el('a', {
                href: url,
                download: `${safeFilename(currentPreset.name || 'image-helper-preset')}.json`,
            });
            anchor.click();
            URL.revokeObjectURL(url);
            status.textContent = 'Đã xuất preset.';
            status.className = 'ih46-preset-io-status ih46-text-success';
        } catch (error) {
            status.textContent = `Không xuất được preset: ${error?.message || String(error)}`;
            status.className = 'ih46-preset-io-status ih46-text-danger';
        }
    };
    const createPreset = () => {
        const usedIds = new Set(currentPresets.map(item => item.id));
        const next = {
            ...createDefaultPromptPreset(),
            id: createUniquePresetId('preset-new', usedIds),
            name: `Preset mới ${currentPresets.length + 1}`,
        };
        persistLibrary([...currentPresets, next], next.id);
    };
    const deletePreset = async () => {
        const confirmed = await confirmPromptAction(
            `Xóa preset “${currentPreset.name}”? Các message block bên trong cũng sẽ bị xóa.`,
            'Xóa preset',
        );
        if (!confirmed) return;
        const result = removePromptPresetFromLibrary({
            presets: currentPresets,
            activePresetId: currentActivePresetId,
        }, currentPreset.id);
        persistLibrary(result.presets, result.activePresetId);
    };
    const addBlock = slot => {
        const index = currentPreset.blocks.length;
        const labels = {
            [PROMPT_CONTEXT_SLOT.NONE]: 'Message mới',
            [PROMPT_CONTEXT_SLOT.LOREBOOK]: 'Lorebook',
            [PROMPT_CONTEXT_SLOT.CHAT_HISTORY]: 'Lịch sử chat',
            [PROMPT_CONTEXT_SLOT.LATEST_SCENE]: 'Cảnh mới nhất',
        };
        savePreset({
            ...currentPreset,
            blocks: [...currentPreset.blocks, createPromptBlock({
                id: `msg_${Date.now().toString(36)}_${index}`,
                name: labels[slot],
                role: slot === PROMPT_CONTEXT_SLOT.LATEST_SCENE ? 'user' : 'system',
                slot,
            }, index)],
        });
    };

    const presetSelect = select(
        library.presets.map(item => ({
            value: item.id,
            label: item.sourceFileName ? `${item.name} · ${item.sourceFileName}` : item.name,
        })),
        library.activePresetId,
        id => persistLibrary(currentPresets, id),
        { 'aria-label': 'Preset đang dùng' },
    );

    const list = el(
        'div',
        { className: 'ih46-prompt-block-list' },
        ...preset.blocks.map((block, index) => renderPromptBlock({
            block,
            index,
            count: preset.blocks.length,
            onPatch: patch => {
                const blocks = currentPreset.blocks.map((item, itemIndex) => itemIndex === index
                    ? createPromptBlock({ ...item, ...patch }, itemIndex)
                    : item);
                savePreset({ ...currentPreset, blocks }, false);
            },
            onMove: delta => {
                const target = index + delta;
                if (target < 0 || target >= currentPreset.blocks.length) return;
                const blocks = [...currentPreset.blocks];
                [blocks[index], blocks[target]] = [blocks[target], blocks[index]];
                savePreset({ ...currentPreset, blocks });
            },
            onDelete: () => savePreset({
                ...currentPreset,
                blocks: currentPreset.blocks.filter((_, itemIndex) => itemIndex !== index),
            }),
        })),
    );

    const editorPanel = el(
        'section',
        { className: 'ih46-preset-editor-panel', hidden: true },
        formGroup('Tên preset', input(
            'text',
            preset.name,
            value => savePreset({ ...currentPreset, name: value }, false),
        )),
        el(
            'div',
            { className: 'ih46-preset-source-summary' },
            badge(preset.sourceFormat === 'st-chatu8-context' ? 'st-chatu8 entries' : 'SillyTavern prompts', 'neutral'),
            preset.sourceFileName ? el('span', { className: 'ih46-text-muted' }, preset.sourceFileName) : null,
            el('span', { className: 'ih46-text-muted' }, `${preset.blocks.length} message block`),
        ),
        el('h4', { className: 'ih46-subheading' }, `Các khối nội dung · ${preset.blocks.length}`),
        list,
        el(
            'div',
            { className: 'ih46-flex-center ih46-gap-3 ih46-prompt-add-actions ih46-resource-action-bar' },
            iconButton('Thêm message', () => addBlock(PROMPT_CONTEXT_SLOT.NONE), 'primary', { icon: 'fa-plus' }),
            iconButton('Thêm Lorebook', () => addBlock(PROMPT_CONTEXT_SLOT.LOREBOOK), 'secondary', { icon: 'fa-book' }),
            iconButton('Thêm lịch sử chat', () => addBlock(PROMPT_CONTEXT_SLOT.CHAT_HISTORY), 'secondary', { icon: 'fa-clock-rotate-left' }),
            iconButton('Thêm cảnh mới nhất', () => addBlock(PROMPT_CONTEXT_SLOT.LATEST_SCENE), 'secondary', { icon: 'fa-image' }),
        ),
    );
    let editorVisible = false;
    const editPresetButton = button('Chỉnh nội dung preset', () => {
        editorVisible = !editorVisible;
        editorPanel.hidden = !editorVisible;
        editPresetButton.setAttribute('aria-expanded', String(editorVisible));
        editPresetButton.lastChild.textContent = editorVisible ? 'Thu gọn nội dung preset' : 'Chỉnh nội dung preset';
    }, 'secondary', { icon: 'fa-pen-to-square', small: true });
    editPresetButton.setAttribute('aria-expanded', 'false');

    return el(
        'div',
        { className: 'ih46-prompt-mode-panel' },
        banner(
            'Hỗ trợ preset SillyTavern prompts[] và context profile st-chatu8 entries[]. Phản hồi XML <images>/<image>/<prompts> được tự nhận diện; file gốc vẫn được giữ để export không mất field lạ.',
            'info',
        ),
        formGroup('Preset đang dùng', presetSelect),
        el(
            'div',
            { className: 'ih46-flex-center ih46-gap-3 ih46-preset-io-actions ih46-resource-action-bar' },
            fileInput,
            iconButton('Tạo preset mới', createPreset, 'primary', { icon: 'fa-plus' }),
            iconButton('Nhập thêm preset JSON', () => fileInput.click(), 'secondary', { icon: 'fa-file-import' }),
            editPresetButton,
            iconButton('Xuất preset', exportPreset, 'secondary', { icon: 'fa-file-export' }),
            iconButton('Xóa preset', () => void deletePreset(), 'danger', { icon: 'fa-trash' }),
            status,
        ),
        editorPanel,
    );
}

function renderPromptBlock({ block, index, count, onPatch, onMove, onDelete }) {
    const isStatic = block.slot === PROMPT_CONTEXT_SLOT.NONE;
    const contentHint = isStatic
        ? 'Nội dung được gửi nguyên văn.'
        : 'Để trống để dùng format mặc định; có thể dùng {{lorebook}}, {{latest_scene}} hoặc {{latest_scene_numbered}}.';
    const editor = el(
        'div',
        { className: 'ih46-prompt-block-editor', hidden: true },
        formRow(
            formGroup('Tên', input('text', block.name, value => onPatch({ name: value }))),
            formGroup('Role', select(ROLE_OPTIONS, block.role, value => onPatch({ role: value }))),
            formGroup('Nguồn động', select(SLOT_OPTIONS, block.slot, value => onPatch({ slot: value }))),
        ),
        formRow(
            formGroup('Kích hoạt', select([
                { value: 'always', label: 'Luôn dùng' },
                { value: 'trigger', label: 'Theo từ khóa' },
            ], block.triggerMode || 'always', value => onPatch({ triggerMode: value }))),
            formGroup('Từ khóa OR', input('text', block.triggerWords || '', value => onPatch({ triggerWords: value }), {
                placeholder: 'swimsuit,bikini',
            })),
            formGroup('Nhóm AND bổ sung', input('text', block.andTriggerWords || '', value => onPatch({ andTriggerWords: value }), {
                placeholder: 'beach,pool',
            })),
        ),
        formGroup('Content', createTextarea(
            block.content,
            value => onPatch({ content: value }),
            isStatic ? 'Nội dung message…' : 'Format tùy chọn cho context động…',
            isStatic ? 7 : 3,
        ), { hint: contentHint }),
    );
    let editorVisible = false;
    const editButton = iconButton('Sửa message', () => {
        editorVisible = !editorVisible;
        editor.hidden = !editorVisible;
        editButton.setAttribute('aria-expanded', String(editorVisible));
    }, 'ghost', {
        icon: 'fa-pen',
        small: true,
        ariaLabel: `Sửa ${block.name}`,
    });
    editButton.setAttribute('aria-expanded', 'false');
    return el(
        'article',
        { className: 'ih46-prompt-block', 'data-block-id': block.id },
        el(
            'div',
            { className: 'ih46-prompt-block-header' },
            badge(String(index + 1), 'neutral'),
            toggle(block.enabled, value => onPatch({ enabled: value }), 'Bật'),
            el('span', { className: 'ih46-prompt-block-name' }, block.name || block.id),
            badge(block.role, 'neutral'),
            block.triggerMode === 'trigger' ? badge('trigger', 'warning') : null,
            editButton,
            iconButton('Đưa lên', () => onMove(-1), 'ghost', {
                icon: 'fa-arrow-up',
                small: true,
                disabled: index === 0,
                ariaLabel: `Đưa ${block.name} lên`,
            }),
            iconButton('Đưa xuống', () => onMove(1), 'ghost', {
                icon: 'fa-arrow-down',
                small: true,
                disabled: index === count - 1,
                ariaLabel: `Đưa ${block.name} xuống`,
            }),
            iconButton('Xóa message', onDelete, 'danger', {
                icon: 'fa-trash',
                small: true,
                ariaLabel: `Xóa ${block.name}`,
            }),
        ),
        editor,
    );
}

function buildLorebookSources({
    store,
    shell,
    host,
    availableLorebooks,
    rerender,
    prompt,
    updatePrompt,
}) {
    const settings = store.getSettings();
    const characterKey = resolveCharacterKey(host);
    const profileKey = characterKey ? buildProfileKey(characterKey) : '';
    const profile = profileKey
        ? prepareCharacterProfile(
            settings.characterProfiles?.[profileKey],
            getCharacterDisplayName(host, characterKey),
        )
        : null;
    const globalSelections = Array.isArray(settings.lorebooks?.global) ? settings.lorebooks.global : [];
    const profileSelections = Array.isArray(profile?.promptLorebooks) ? profile.promptLorebooks : [];
    const linkedNames = characterKey ? getLinkedLorebookNames(host, characterKey) : [];
    const bookNameInput = input('text', '', () => {}, {
        placeholder: 'Tên Lorebook chính xác',
        list: 'ih46-lorebook-options',
    });
    const dataList = el(
        'datalist',
        { id: 'ih46-lorebook-options' },
        ...availableLorebooks.map(book => el('option', { value: book.name })),
    );
    const addUnique = (selections, name) => {
        const normalized = name.trim().toLocaleLowerCase();
        if (!normalized || selections.some(item => selectionName(item).toLocaleLowerCase() === normalized)) {
            return selections;
        }
        return [...selections, name.trim()];
    };
    const saveGlobal = selections => {
        store.updateSettings({ lorebooks: { ...store.getSettings().lorebooks, global: selections } });
        shell.setDirty(true);
        rerender();
    };
    const saveProfile = selections => {
        if (!profile || !profileKey) return;
        store.updateSettings({
            characterProfiles: {
                ...store.getSettings().characterProfiles,
                [profileKey]: patchCharacterProfile(profile, { promptLorebooks: selections }),
            },
        });
        shell.setDirty(true);
        rerender();
    };
    const diagnostic = el('div', { className: 'ih46-lorebook-diagnostic' });
    const refreshDiagnostic = async () => {
        clearChildren(diagnostic);
        diagnostic.appendChild(el('span', { className: 'ih46-text-muted' }, 'Đang phân giải Lorebook…'));
        try {
            const currentMesId = currentMessageIndex(host);
            const result = await resolveLorebookContext(host, {
                settings: store.getSettings(),
                mesId: currentMesId,
            });
            clearChildren(diagnostic);
            diagnostic.append(
                badge(`${result.books.length} book`, result.books.length ? 'connected' : 'neutral'),
                badge(`${result.selectedEntries.length} entry dùng`, result.selectedEntries.length ? 'connected' : 'neutral'),
                badge(`${result.skippedEntries.length} entry bỏ qua`, result.skippedEntries.length ? 'warning' : 'neutral'),
            );
            for (const item of result.skippedBooks) diagnostic.appendChild(banner(item.detail, 'warning'));
        } catch (error) {
            clearChildren(diagnostic);
            diagnostic.appendChild(banner(
                `Không phân giải được Lorebook: ${error?.message || String(error)}`,
                'error',
            ));
        }
    };
    void refreshDiagnostic();

    return card(
        'Nguồn dữ liệu',
        formGroup('Số tin nhắn lịch sử', input(
            'number',
            prompt.historyCount,
            value => updatePrompt({ historyCount: Number(value) }),
            { min: 1, max: 100 },
        )),
        banner('Lorebook chỉ được đọc; entry đang disabled không bị Image Helper tự bật.', 'info'),
        formGroup('Tên Lorebook', el('div', null, bookNameInput, dataList)),
        el(
            'div',
            { className: 'ih46-flex-center ih46-gap-3' },
            button('Thêm toàn cục', () => saveGlobal(addUnique(globalSelections, bookNameInput.value)), 'secondary', {
                icon: 'fa-earth-asia',
                small: true,
            }),
            button('Thêm cho nhân vật hiện tại', () => saveProfile(addUnique(profileSelections, bookNameInput.value)), 'secondary', {
                icon: 'fa-user',
                small: true,
                disabled: !profile,
            }),
        ),
        renderSelectionList('Toàn cục', globalSelections, saveGlobal),
        renderSelectionList(`Nhân vật: ${profile?.displayName || 'chưa mở chat'}`, profileSelections, saveProfile),
        renderSelectionList('Gắn trên character card (chỉ đọc)', linkedNames, null),
        button('Làm mới diagnostics Lorebook', () => void refreshDiagnostic(), 'ghost', {
            icon: 'fa-rotate',
            small: true,
        }),
        diagnostic,
    );
}

function buildCompiledPreview({ store, host }) {
    const preview = el('div', { className: 'ih46-compiled-message-preview' });
    const render = async () => {
        clearChildren(preview);
        preview.appendChild(el('span', { className: 'ih46-text-muted' }, 'Đang biên dịch messages…'));
        const settings = store.getSettings();
        const currentMesId = currentMessageIndex(host);
        const latestMessage = currentMesId >= 0 ? String(host?.chat?.[currentMesId]?.mes || '') : '';
        let lorebookContext = '';
        let warning = null;
        try {
            const result = await resolveLorebookContext(host, { settings, mesId: currentMesId });
            lorebookContext = result.contextText || '';
        } catch (error) {
            warning = `Preview Lorebook lỗi: ${error?.message || String(error)}`;
        }
        const sceneCharacters = resolveSceneCharacters(host, currentMesId, {
            settings,
            text: latestMessage,
        });
        const messages = compilePromptAuthoringMessages({
            chat: host?.chat || [],
            currentMesId,
            latestMessage,
            lorebookContext,
            characterMemoryContext: resolveCharacterMemoryContext({
                settings,
                context: host,
                mesId: currentMesId,
                sceneCharacters,
            }),
            promptSettings: {
                ...settings.promptInjection,
                startTag: settings.automation?.triggerTag,
                endTag: settings.automation?.endTag,
            },
        });
        clearChildren(preview);
        if (warning) preview.appendChild(banner(warning, 'warning'));
        if (Array.isArray(messages.warnings)) {
            messages.warnings.forEach(w => preview.appendChild(banner(w, 'warning')));
        }
        preview.appendChild(el(
            'p',
            { className: 'ih46-text-muted' },
            `${messages.length} message · đây là cùng compiler được request runtime sử dụng.`,
        ));
        if (!messages.length) {
            preview.appendChild(banner('Preset chưa tạo ra message nào. Hãy bật hoặc thêm ít nhất một block.', 'warning'));
            return;
        }
        messages.forEach((message, index) => {
            preview.appendChild(el(
                'article',
                { className: 'ih46-compiled-message' },
                el(
                    'div',
                    { className: 'ih46-compiled-message-header' },
                    badge(String(index + 1), 'neutral'),
                    badge(message.role, roleBadgeVariant(message.role)),
                ),
                el('pre', { className: 'ih46-compiled-message-content' }, message.content),
            ));
        });
    };
    void render();
    return card(
        'Bản xem trước nội dung gửi đi',
        banner('Preview chỉ đọc và không gọi API LLM.', 'info'),
        button('Biên dịch lại preview', () => void render(), 'secondary', { icon: 'fa-rotate' }),
        preview,
    );
}

function buildLlmConnection({ store, shell }) {
    const llm = store.getSettings().llm;
    const update = patch => {
        store.updateSettings({ llm: patch });
        shell.setDirty(true);
    };
    const apiStatus = el('div', { role: 'status' });
    const modelField = el('div');
    let models = [];
    const renderModel = () => {
        clearChildren(modelField);
        const live = store.getSettings().llm;
        const options = [
            { value: '', label: '-- Chọn model từ API --' },
            ...models.map(item => ({ value: item.id, label: item.ownedBy ? `${item.id} · ${item.ownedBy}` : item.id })),
        ];
        if (live.model && !models.some(item => item.id === live.model)) {
            options.splice(1, 0, { value: live.model, label: `${live.model} · đã lưu` });
        }
        modelField.appendChild(select(options, live.model, value => update({ model: value })));
    };
    renderModel();
    const discover = async btn => {
        btn.disabled = true;
        apiStatus.textContent = 'Đang lấy danh sách model…';
        try {
            const live = store.getSettings().llm;
            models = await new OpenAICompatibleLlmAdapter().listModels({
                baseUrl: live.baseUrl,
                apiKey: live.apiKey,
                timeout: live.timeout,
            });
            renderModel();
            apiStatus.textContent = `Đã lấy ${models.length} model từ API.`;
            apiStatus.className = 'ih46-text-success';
        } catch (error) {
            apiStatus.textContent = `Không lấy được model: ${error?.message || String(error)}`;
            apiStatus.className = 'ih46-text-danger';
        } finally {
            btn.disabled = false;
        }
    };
    const testApi = async btn => {
        btn.disabled = true;
        apiStatus.textContent = 'Đang kiểm tra API…';
        try {
            const live = store.getSettings().llm;
            const adapter = new OpenAICompatibleLlmAdapter();
            const response = await adapter.complete({
                baseUrl: live.baseUrl,
                apiKey: live.apiKey,
                model: live.model,
                messages: [{ role: 'user', content: 'Reply exactly: OK' }],
                maxTokens: 8,
                temperature: 0,
                topP: 1,
                timeout: live.timeout,
            });
            apiStatus.textContent = `Kết nối thành công · ${response.model || live.model} · ${response.content || 'OK'}`;
            apiStatus.className = 'ih46-text-success';
        } catch (error) {
            apiStatus.textContent = `Không gọi được API: ${error?.message || String(error)}`;
            apiStatus.className = 'ih46-text-danger';
        } finally {
            btn.disabled = false;
        }
    };
    let modelsButton;
    modelsButton = button('Lấy danh sách model', () => void discover(modelsButton), 'secondary', { icon: 'fa-list' });
    let testButton;
    testButton = button('Kiểm tra API LLM', () => void testApi(testButton), 'secondary', { icon: 'fa-flask' });

    return card(
        'Kết nối AI',
        disclosure('Cấu hình API OpenAI-compatible', el(
            'div',
            { className: 'ih46-llm-connection-fields' },
            banner('API key được lưu trong settings SillyTavern và bị loại khỏi file export Image Helper.', 'info'),
            formGroup(null, toggle(llm.enabled, value => update({ enabled: value }), 'Bật kết nối LLM độc lập')),
            formRow(
                formGroup('Base URL', input('url', llm.baseUrl, value => update({ baseUrl: value }), {
                    placeholder: 'https://api.openai.com/v1',
                })),
                formGroup('Model', modelField),
            ),
            formGroup('API key', input('password', llm.apiKey, value => update({ apiKey: value }), {
                autocomplete: 'off',
                placeholder: 'sk-…',
            })),
            formRow(
                formGroup('Max tokens', input('number', llm.maxTokens, value => update({ maxTokens: Number(value) }), { min: 1, max: 65536 })),
                formGroup('Temperature', input('number', llm.temperature, value => update({ temperature: Number(value) }), { min: 0, max: 2, step: 0.1 })),
                formGroup('Top P', input('number', llm.topP ?? 1, value => update({ topP: Number(value) }), { min: 0, max: 1, step: 0.05 })),
                formGroup('Timeout (ms)', input('number', llm.timeout, value => update({ timeout: Number(value) }), { min: 1000, max: 120000, step: 1000 })),
            ),
            el('div', { className: 'ih46-flex-center ih46-gap-3' }, modelsButton, testButton, apiStatus),
        )),
    );
}

function renderSelectionList(label, selections, onRemove) {
    return el(
        'div',
        { className: 'ih46-lorebook-selection-group' },
        el('strong', null, label),
        selections.length
            ? el(
                'div',
                { className: 'ih46-lorebook-summary' },
                ...selections.map((selection, index) => el(
                    'span',
                    { className: 'ih46-lorebook-selection' },
                    badge(selectionName(selection) || '(không tên)', 'neutral'),
                    typeof onRemove === 'function'
                        ? button('Bỏ', () => onRemove(selections.filter((_, itemIndex) => itemIndex !== index)), 'ghost', {
                            icon: 'fa-xmark',
                            small: true,
                            ariaLabel: `Bỏ ${selectionName(selection)}`,
                        })
                        : null,
                )),
            )
            : el('span', { className: 'ih46-text-muted' }, 'Chưa chọn'),
    );
}

function createTextarea(value, onChange, placeholder, rows = 7) {
    const field = el('textarea', { className: 'ih46-input ih46-textarea', placeholder, rows });
    field.value = value || '';
    field.addEventListener('input', () => onChange(field.value));
    return field;
}

function currentMessageIndex(host) {
    return Array.isArray(host?.chat) && host.chat.length ? host.chat.length - 1 : -1;
}

function selectionName(selection) {
    if (typeof selection === 'string') return selection.trim();
    if (!selection || typeof selection !== 'object') return '';
    return String(selection.name ?? selection.bookName ?? selection.id ?? '').trim();
}

function roleBadgeVariant(role) {
    if (role === 'system') return 'connected';
    if (role === 'assistant') return 'warning';
    return 'neutral';
}

function safeFilename(value) {
    return String(value || 'image-helper-preset').replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_').trim() || 'image-helper-preset';
}

function clampImagePromptCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 1;
    return Math.max(1, Math.min(8, Math.round(number)));
}

function createUniquePresetId(value, usedIds) {
    const base = String(value || 'preset')
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 56) || 'preset';
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) {
        id = `${base}-${suffix}`;
        suffix += 1;
    }
    usedIds.add(id);
    return id;
}
