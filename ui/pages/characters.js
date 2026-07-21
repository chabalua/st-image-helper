import {
    badge,
    banner,
    button,
    clearChildren,
    disclosure,
    el,
    emptyState,
    formGroup,
    formRow,
    input,
    select,
    toggle,
} from '../dom-helpers.js';
import {
    buildProfileKey,
    getCharacterDisplayName,
    resolveCharacterKey,
} from '../../lib/character-resolver.js';
import { createLoraBinding } from '../../lib/schema.js';
import { getLinkedLorebooks } from '../../lib/lorebook-adapter.js';
import {
    LORA_SKIP_REASON,
    resolveLorasForCharacterKey,
} from '../../lib/lora-binding-service.js';
import {
    patchCharacterProfile,
    patchLoraBinding,
    prepareCharacterProfile,
    prepareLoraBinding,
} from '../../lib/lora-profile-editor.js';
import { createLoraCatalogControlState } from '../../lib/lora-catalog-controls.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';
import { LORA_STRATEGY, LORA_TRIGGER, MAX_LORAS_DEFAULT } from '../../lib/constants.js';

const SCOPE_OPTIONS = [
    { value: 'character', label: 'Nhân vật đang chọn' },
    { value: 'global', label: 'Toàn cục — mọi generation' },
];

const TRIGGER_OPTIONS = [
    { value: LORA_TRIGGER.CHARACTER, label: 'Khi đúng nhân vật này' },
    { value: LORA_TRIGGER.LINKED_LOREBOOK, label: 'Khi Lorebook liên kết hoạt động' },
    { value: LORA_TRIGGER.LOREBOOK_ENTRY, label: 'Khi entry Lorebook khớp' },
    { value: LORA_TRIGGER.ALWAYS_ON, label: 'Luôn bật' },
];

const STRATEGY_OPTIONS = [
    { value: LORA_STRATEGY.AUTO, label: 'Tự động: slot rồi chèn node' },
    { value: LORA_STRATEGY.EXISTING_SLOT, label: 'Chỉ dùng slot có sẵn' },
    { value: LORA_STRATEGY.AUTO_INSERT, label: 'Luôn chèn node mới' },
];

const SKIP_LABELS = {
    [LORA_SKIP_REASON.PROFILE_DISABLED]: 'Profile đang tắt',
    [LORA_SKIP_REASON.DISABLED]: 'Binding đang tắt',
    [LORA_SKIP_REASON.MISSING_NAME]: 'Chưa chọn LoRA',
    [LORA_SKIP_REASON.TRIGGER_MISMATCH]: 'Điều kiện không khớp',
    [LORA_SKIP_REASON.INVALID_TRIGGER]: 'Điều kiện không hợp lệ',
    [LORA_SKIP_REASON.DUPLICATE]: 'Trùng LoRA',
    [LORA_SKIP_REASON.ZERO_STRENGTH]: 'Strength bằng 0',
    [LORA_SKIP_REASON.LIMIT]: 'Vượt giới hạn',
};

let activeCleanup = null;

export const CharactersPage = {
    render: async context => {
        activeCleanup?.();

        const { store, shell, hostAdapter: host } = context;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();
        const characters = Array.isArray(host?.characters)
            ? host.characters.filter(character => character?.avatar)
            : [];
        let selectedAvatar = resolveCharacterKey(host) || characters[0]?.avatar || '';
        let selectedScope = selectedAvatar ? 'character' : 'global';
        let connectionStatus = 'unknown';
        let loraCatalog = [];
        let previewTimer = null;
        let previewRun = 0;
        let contentRun = 0;
        let disposed = false;
        let connectionStatusControl = null;
        let allowConnectionRerender = false;

        activeCleanup = () => {
            disposed = true;
            previewRun += 1;
            contentRun += 1;
            if (previewTimer) clearTimeout(previewTimer);
            connectionStatusControl?.dispose?.();
        };

        const title = el('h2', { className: 'ih46-page-title' }, 'Nhân vật & LoRA');
        const desc = el(
            'p',
            { className: 'ih46-page-desc' },
            'Chọn phạm vi, thêm LoRA từ catalog ComfyUI thật, đặt điều kiện áp dụng và kiểm tra kết quả cuối trước khi tạo ảnh.',
        );
        const content = el('div');
        const catalogSummary = el('div', { className: 'ih46-lora-catalog-summary' });
        let previewContainer = null;

        const scopeSelect = select(SCOPE_OPTIONS, selectedScope, value => {
            selectedScope = value === 'global' ? 'global' : 'character';
            if (selectedScope === 'character' && !selectedAvatar && characters[0]?.avatar) {
                selectedAvatar = characters[0].avatar;
            }
            void renderContent();
        });
        const characterSelect = select(
            characters.length > 0
                ? characters.map(character => ({
                    value: character.avatar,
                    label: character.name || character.avatar,
                }))
                : [{ value: '', label: '-- Không có nhân vật --' }],
            selectedAvatar,
            value => {
                selectedAvatar = value;
                void renderContent();
            },
            { disabled: characters.length === 0 },
        );

        const maxLorasInput = input(
            'number',
            store.getSettings().maxLoras || MAX_LORAS_DEFAULT,
            value => {
                const parsed = Math.max(1, Math.floor(Number(value) || MAX_LORAS_DEFAULT));
                store.updateSettings({ maxLoras: parsed });
                shell.setDirty(true);
                schedulePreview();
            },
            { min: 1, max: 100, step: 1 },
        );
        const contextCard = el(
            'section',
            { className: 'ih46-card ih46-lora-context-card' },
            el('h3', { className: 'ih46-card-title' }, '1. Chọn phạm vi cấu hình'),
            formRow(
                formGroup('Phạm vi cấu hình', scopeSelect),
                formGroup('Nhân vật xem preview', characterSelect, {
                    hint: 'Profile của chat solo đang mở được chọn tự động.',
                }),
            ),
            disclosure('Nâng cao trang', formGroup(
                'Số LoRA tối đa',
                maxLorasInput,
                { hint: 'Binding vượt giới hạn sẽ hiện rõ trong preview.' },
            )),
        );

        const schedulePreview = () => {
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = setTimeout(() => {
                previewTimer = null;
                void refreshPreview();
            }, 180);
        };

        const refreshPreview = async () => {
            if (!previewContainer || disposed) return;
            const runId = ++previewRun;
            clearChildren(previewContainer);
            previewContainer.appendChild(el('p', { className: 'ih46-text-muted' }, 'Đang phân giải LoRA…'));
            try {
                const result = await resolveLorasForCharacterKey(host, selectedAvatar || null);
                if (disposed || runId !== previewRun || !previewContainer) return;
                renderResolutionPreview(previewContainer, result);
            } catch (error) {
                if (disposed || runId !== previewRun || !previewContainer) return;
                clearChildren(previewContainer);
                previewContainer.appendChild(banner(
                    `Không thể xem trước LoRA: ${error?.message || String(error)}`,
                    'error',
                ));
            }
        };

        const renderContent = async () => {
            const runId = ++contentRun;
            const renderAvatar = selectedAvatar;
            const renderScope = selectedScope;
            const settings = store.getSettings();
            const profileKey = renderAvatar ? buildProfileKey(renderAvatar) : '';
            let profile = renderAvatar
                ? prepareCharacterProfile(
                    settings.characterProfiles?.[profileKey],
                    getCharacterDisplayName(host, renderAvatar),
                )
                : null;
            const linkedBooks = renderAvatar ? await getLinkedLorebooks(host, renderAvatar) : [];
            if (disposed || runId !== contentRun) return;

            clearChildren(content);
            const saveProfile = (nextProfile, rerender = false) => {
                if (!profileKey) return;
                profile = prepareCharacterProfile(nextProfile, profile?.displayName || '');
                store.updateSettings({
                    characterProfiles: {
                        ...store.getSettings().characterProfiles,
                        [profileKey]: profile,
                    },
                });
                shell.setDirty(true);
                if (rerender) void renderContent();
                else schedulePreview();
            };
            const saveGlobalLoras = (nextBindings, rerender = false) => {
                store.updateSettings({ globalLoras: nextBindings.map(prepareLoraBinding) });
                shell.setDirty(true);
                if (rerender) void renderContent();
                else schedulePreview();
            };

            const editorCard = renderScope === 'character'
                ? renderCharacterScopeCard({
                    profile,
                    linkedBooks,
                    loraCatalog,
                    connectionStatus,
                    onProfileChange: saveProfile,
                })
                : renderGlobalScopeCard({
                    bindings: Array.isArray(settings.globalLoras) ? settings.globalLoras : [],
                    loraCatalog,
                    connectionStatus,
                    onBindingsChange: saveGlobalLoras,
                });

            previewContainer = el('div', { className: 'ih46-lora-preview' });
            const previewCard = el(
                'section',
                { className: 'ih46-card ih46-lora-preview-card' },
                el('h3', { className: 'ih46-card-title' }, '3. Preview LoRA cuối cùng'),
                el(
                    'p',
                    { className: 'ih46-text-muted' },
                    renderAvatar
                        ? `Kết quả resolver cho ${getCharacterDisplayName(host, renderAvatar)}; generation dùng cùng nguồn sự thật này.`
                        : 'Không có nhân vật: chỉ LoRA toàn cục được xét.',
                ),
                previewContainer,
            );
            content.appendChild(el(
                'div',
                { className: 'ih46-lora-workflow-layout' },
                editorCard,
                previewCard,
            ));
            await refreshPreview();
        };

        const renderCatalogSummary = () => {
            clearChildren(catalogSummary);
            if (connectionStatus === 'ready') {
                catalogSummary.appendChild(banner(
                    loraCatalog.length > 0
                        ? `${loraCatalog.length} LoRA khả dụng từ capability cache ComfyUI.`
                        : 'ComfyUI đã kết nối nhưng catalog không có LoRA. Hãy kiểm tra thư mục models/loras và rescan phía ComfyUI.',
                    loraCatalog.length > 0 ? 'info' : 'warning',
                    'fa-layer-group',
                ));
            } else {
                catalogSummary.appendChild(banner(
                    'Kết nối ComfyUI để chọn hoặc thêm LoRA từ catalog thật. Filename đã lưu vẫn được hiển thị nhưng không thể đổi khi offline.',
                    'warning',
                    'fa-plug-circle-xmark',
                ));
            }
        };

        connectionStatusControl = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
            onSnapshot: snapshot => {
                connectionStatus = snapshot.status;
                loraCatalog = Array.isArray(snapshot.capabilities?.loras)
                    ? snapshot.capabilities.loras
                    : [];
                renderCatalogSummary();
                if (allowConnectionRerender) void renderContent();
            },
        });
        allowConnectionRerender = true;
        const connectionCard = el(
            'section',
            { className: 'ih46-card ih46-lora-catalog-card' },
            el('h3', { className: 'ih46-card-title' }, '2. Catalog LoRA ComfyUI'),
            connectionStatusControl.element,
            catalogSummary,
        );

        await renderContent();
        return el('div', { className: 'ih46-page' }, title, desc, contextCard, connectionCard, content);
    },
    unmount: () => {
        activeCleanup?.();
        activeCleanup = null;
    },
};

function renderCharacterScopeCard({
    profile,
    linkedBooks,
    loraCatalog,
    connectionStatus,
    onProfileChange,
}) {
    const card = el(
        'section',
        { className: 'ih46-card ih46-lora-editor-card' },
        el('h3', { className: 'ih46-card-title' }, 'LoRA của nhân vật'),
    );
    if (!profile) {
        card.appendChild(emptyState('fa-user-slash', 'Không có nhân vật để cấu hình. Hãy chuyển sang phạm vi Toàn cục.'));
        return card;
    }

    card.appendChild(toggle(
        profile.enabled !== false,
        enabled => onProfileChange(patchCharacterProfile(profile, { enabled })),
        'Bật profile nhân vật',
    ));
    if (linkedBooks.length > 0) {
        card.appendChild(el(
            'div',
            { className: 'ih46-lorebook-summary' },
            ...linkedBooks.map(book => badge(`${book.bookName} · ${book.entries.length} mục`, 'neutral')),
        ));
    } else {
        card.appendChild(el('p', { className: 'ih46-text-muted' }, 'Nhân vật chưa liên kết Lorebook.'));
    }

    const list = el('div', { className: 'ih46-binding-list' });
    if (profile.loraBindings.length === 0) {
        list.appendChild(emptyState('fa-layer-group', 'Chưa có LoRA cho nhân vật này.'));
    } else {
        profile.loraBindings.forEach((rawBinding, index) => {
            list.appendChild(createBindingEditor({
                binding: prepareLoraBinding(rawBinding),
                linkedBooks,
                showTrigger: true,
                loraCatalog,
                connectionStatus,
                onChange: nextBinding => {
                    const nextBindings = [...profile.loraBindings];
                    nextBindings[index] = nextBinding;
                    profile = patchCharacterProfile(profile, { loraBindings: nextBindings });
                    onProfileChange(profile);
                },
                onStructuralChange: nextBinding => {
                    const nextBindings = [...profile.loraBindings];
                    nextBindings[index] = nextBinding;
                    profile = patchCharacterProfile(profile, { loraBindings: nextBindings });
                    onProfileChange(profile, true);
                },
                onDelete: () => {
                    profile = patchCharacterProfile(profile, {
                        loraBindings: profile.loraBindings.filter((_, itemIndex) => itemIndex !== index),
                    });
                    onProfileChange(profile, true);
                },
            }));
        });
    }

    const addState = createLoraCatalogControlState(loraCatalog, '', connectionStatus);
    card.append(
        list,
        button('Thêm LoRA', () => {
            const nextBindings = [...profile.loraBindings, createLoraBinding()];
            profile = patchCharacterProfile(profile, { loraBindings: nextBindings });
            onProfileChange(profile, true);
        }, 'primary', {
            icon: 'fa-plus',
            disabled: !addState.canAdd,
        }),
    );
    return card;
}

function renderGlobalScopeCard({ bindings, loraCatalog, connectionStatus, onBindingsChange }) {
    let currentBindings = bindings.map(prepareLoraBinding);
    const card = el(
        'section',
        { className: 'ih46-card ih46-lora-editor-card' },
        el('h3', { className: 'ih46-card-title' }, 'LoRA toàn cục'),
        el('p', { className: 'ih46-text-muted' }, 'Các LoRA này được xét trong mọi generation.'),
    );
    const list = el('div', { className: 'ih46-binding-list' });
    if (currentBindings.length === 0) {
        list.appendChild(emptyState('fa-earth-asia', 'Chưa có LoRA toàn cục.'));
    } else {
        currentBindings.forEach((binding, index) => {
            list.appendChild(createBindingEditor({
                binding,
                linkedBooks: [],
                showTrigger: false,
                loraCatalog,
                connectionStatus,
                onChange: nextBinding => {
                    currentBindings = currentBindings.map((item, itemIndex) => itemIndex === index ? nextBinding : item);
                    onBindingsChange(currentBindings);
                },
                onStructuralChange: nextBinding => {
                    currentBindings = currentBindings.map((item, itemIndex) => itemIndex === index ? nextBinding : item);
                    onBindingsChange(currentBindings, true);
                },
                onDelete: () => {
                    currentBindings = currentBindings.filter((_, itemIndex) => itemIndex !== index);
                    onBindingsChange(currentBindings, true);
                },
            }));
        });
    }

    const addState = createLoraCatalogControlState(loraCatalog, '', connectionStatus);
    card.append(
        list,
        button('Thêm LoRA', () => {
            currentBindings = [
                ...currentBindings,
                createLoraBinding({ triggerType: LORA_TRIGGER.ALWAYS_ON }),
            ];
            onBindingsChange(currentBindings, true);
        }, 'primary', {
            icon: 'fa-plus',
            disabled: !addState.canAdd,
        }),
    );
    return card;
}

function createBindingEditor({
    binding,
    linkedBooks,
    showTrigger,
    loraCatalog,
    connectionStatus,
    onChange,
    onStructuralChange,
    onDelete,
}) {
    let current = prepareLoraBinding(binding);
    const commit = (patch, structural = false) => {
        current = patchLoraBinding(current, patch);
        if (structural) onStructuralChange(current);
        else onChange(current);
    };
    const catalogState = createLoraCatalogControlState(
        loraCatalog,
        current.lora.name,
        connectionStatus,
    );
    const nameSelect = select(
        catalogState.options,
        current.lora.name,
        value => commit({ lora: { name: value } }),
        {
            disabled: catalogState.disabled,
            title: catalogState.disabled ? 'Kết nối ComfyUI để chọn filename từ catalog.' : '',
        },
    );
    const header = el(
        'div',
        { className: 'ih46-lora-binding-header' },
        toggle(current.enabled !== false, enabled => commit({ enabled }), 'Bật LoRA'),
        button('Xóa', onDelete, 'danger', { icon: 'fa-trash', small: true }),
    );
    const fields = [header];
    if (catalogState.missingFromCatalog) {
        fields.push(banner(
            `Filename “${current.lora.name}” đang được giữ nguyên nhưng không còn trong catalog ComfyUI.`,
            'warning',
            'fa-triangle-exclamation',
        ));
    }
    fields.push(formGroup('Filename LoRA', nameSelect));

    if (showTrigger) {
        const triggerSelect = select(
            TRIGGER_OPTIONS,
            current.trigger.type || LORA_TRIGGER.CHARACTER,
            value => commit({ trigger: { type: value } }, true),
        );
        fields.push(formGroup('Điều kiện áp dụng', triggerSelect));
        if (current.trigger.type === LORA_TRIGGER.LINKED_LOREBOOK) {
            const bookOptions = linkedBooks.map(book => ({
                value: String(book.bookId || book.bookName),
                label: book.bookName || String(book.bookId),
            }));
            const currentBookId = current.trigger.bookId == null ? '' : String(current.trigger.bookId);
            if (currentBookId && !bookOptions.some(option => option.value === currentBookId)) {
                bookOptions.unshift({ value: currentBookId, label: `${currentBookId} (không còn liên kết)` });
            }
            fields.push(formGroup('Lorebook', select(
                [{ value: '', label: '-- Chọn Lorebook --' }, ...bookOptions],
                currentBookId,
                value => commit({ trigger: { bookId: value || null } }),
            )));
        } else if (current.trigger.type === LORA_TRIGGER.LOREBOOK_ENTRY) {
            fields.push(formGroup(
                'Entry UID',
                input('text', current.trigger.entryUid ?? '', value => commit({
                    trigger: { entryUid: value || null },
                }), { placeholder: 'Ví dụ: 12' }),
                { hint: 'UID phải tồn tại trong Lorebook liên kết.' },
            ));
        }
    }

    fields.push(formRow(
        formGroup('Model strength', input(
            'number',
            current.lora.modelStrength,
            value => commit({ lora: { modelStrength: Number(value) } }),
            { min: -10, max: 10, step: 0.05 },
        )),
        formGroup('CLIP strength', input(
            'number',
            current.lora.clipStrength,
            value => commit({ lora: { clipStrength: Number(value) } }),
            { min: -10, max: 10, step: 0.05 },
        )),
    ));

    const advanced = el('div', { className: 'ih46-lora-advanced-grid' },
        formRow(
            formGroup('Priority', input(
                'number',
                current.priority,
                value => commit({ priority: Number(value) }),
                { min: 0, max: 10000, step: 1 },
            ), { hint: 'Số nhỏ chạy trước.' }),
            formGroup('Strategy', select(
                STRATEGY_OPTIONS,
                current.target.strategy || LORA_STRATEGY.AUTO,
                value => commit({ target: { strategy: value } }, true),
            )),
        ),
        formRow(
            formGroup('Slot', input(
                'text',
                current.target.slot || '',
                value => commit({ target: { slot: value || null } }),
                { placeholder: 'Tên / chỉ số slot' },
            )),
            formGroup('Node ID', input(
                'text',
                current.target.nodeId || '',
                value => commit({ target: { nodeId: value || null } }),
                { placeholder: 'Node ID chính xác' },
            )),
        ),
    );
    fields.push(disclosure('Nâng cao', advanced));

    return el('section', {
        className: 'ih46-lora-binding',
        dataset: { bindingId: current.id || '' },
    }, ...fields);
}

function renderResolutionPreview(container, result) {
    clearChildren(container);
    container.appendChild(el(
        'div',
        { className: 'ih46-lora-preview-summary' },
        badge(`${result.loras.length} áp dụng`, result.loras.length ? 'connected' : 'neutral'),
        badge(`${result.skipped.length} bỏ qua`, result.skipped.length ? 'warning' : 'neutral'),
        badge(`${result.conflicts.length} trùng`, result.conflicts.length ? 'error' : 'neutral'),
    ));
    for (const warning of result.warnings) container.appendChild(banner(warning, 'warning'));

    container.appendChild(el('h4', { className: 'ih46-section-title' }, 'Sẽ áp dụng'));
    if (result.loras.length === 0) {
        container.appendChild(emptyState('fa-circle-minus', 'Không có LoRA hoạt động trong ngữ cảnh này.'));
    } else {
        const activeList = el('div', { className: 'ih46-lora-result-list' });
        for (const lora of result.loras) {
            activeList.appendChild(el(
                'div',
                { className: 'ih46-lora-result ih46-lora-result-active' },
                el('strong', null, lora.name),
                el('span', { className: 'ih46-text-muted' },
                    `Model ${formatNumber(lora.modelStrength)} · CLIP ${formatNumber(lora.clipStrength)}`,
                ),
                el('span', { className: 'ih46-text-muted' }, lora.source),
                disclosure('Chi tiết kỹ thuật', el(
                    'span',
                    { className: 'ih46-text-muted' },
                    `Priority ${lora.priority} · Strategy ${lora.target?.strategy || LORA_STRATEGY.AUTO}` +
                    `${lora.target?.slot ? ` · slot ${lora.target.slot}` : ''}` +
                    `${lora.target?.nodeId ? ` · node ${lora.target.nodeId}` : ''}`,
                )),
            ));
        }
        container.appendChild(activeList);
    }

    if (result.skipped.length > 0) {
        container.appendChild(el('h4', { className: 'ih46-section-title' }, 'Bị bỏ qua'));
        const skippedList = el('div', { className: 'ih46-lora-result-list' });
        for (const item of result.skipped) {
            skippedList.appendChild(el(
                'div',
                { className: 'ih46-lora-result ih46-lora-result-skipped' },
                el('div', { className: 'ih46-flex-center ih46-gap-3' },
                    badge(SKIP_LABELS[item.reason] || item.reason, 'warning'),
                    el('strong', null, item.name || '(chưa chọn LoRA)'),
                ),
                el('span', { className: 'ih46-text-muted' }, item.detail),
                el('span', { className: 'ih46-text-muted' }, item.source),
            ));
        }
        container.appendChild(skippedList);
    }
}

function formatNumber(value) {
    return Number.isFinite(value) ? String(Math.round(value * 100) / 100) : '1';
}
