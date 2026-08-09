import {
    badge,
    banner,
    button,
    clearChildren,
    el,
    emptyState,
    select,
    toggle,
} from '../dom-helpers.js';
import {
    resolveSceneCharacterAssets,
    resolveSceneCharacterProfile,
    resolveSceneCharacters,
} from '../../lib/scene-character-resolver.js';
import {
    activateScenePreset,
    buildLorebookEntryCharacterId,
    buildSceneWorkspace,
    createLocalScenePreset,
    deleteScenePreset,
    getSceneLorebookSelection,
    patchSceneCharacterBinding,
    patchSceneLorebookEntries,
    patchSceneLorebookEntry,
    patchSceneLorebookSelection,
    removeSceneCharacterBinding,
    saveScenePreset,
    upsertLorebookEntryCharacter,
} from '../../lib/character-scene-editor.js';
import {
    getSelectableLorebooks,
    loadSelectableLorebook,
} from '../../lib/lorebook-adapter.js';
import { getCharacterDisplayName, resolveCharacterKey } from '../../lib/character-resolver.js';
import { buildCardId } from '../../lib/character-library-schema.js';
import { CharacterMemoryExtractor } from '../../lib/character-memory-extractor.js';
import {
    approveCharacterMemoryDraftFact,
    listApprovedCharacterMemoryFacts,
    listCharacterMemoryDraftFacts,
    rejectCharacterMemoryDraftFact,
    setCharacterMemoryDraft,
    setCharacterMemoryFactLocked,
} from '../../lib/character-memory-review.js';
import {
    patchCharacterProfile,
    patchLoraBinding,
    prepareCharacterProfile,
    prepareLoraBinding,
} from '../../lib/lora-profile-editor.js';
import {
    createLoraBinding,
    deepClone,
} from '../../lib/schema.js';
import { createLoraCatalogControlState } from '../../lib/lora-catalog-controls.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';
import { LORA_ROLE } from '../../lib/constants.js';

const LORA_ROLE_OPTIONS = [
    { value: LORA_ROLE.CHARACTER, label: 'Nhận dạng nhân vật' },
    { value: LORA_ROLE.STYLE, label: 'Phong cách' },
    { value: LORA_ROLE.DETAIL, label: 'Chi tiết' },
    { value: LORA_ROLE.UNSPECIFIED, label: 'Tương thích cũ' },
];

let activeCleanup = null;

export const CharactersPage = {
    render: async context => {
        activeCleanup?.();

        const { store, shell, hostAdapter: host } = context;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();
        const characterMemoryExtractor = context.characterMemoryExtractor
            || new CharacterMemoryExtractor();
        const workspaceHost = el('div', { className: 'ih46-scene-workspace-host' });
        const liveStatus = el('div', {
            className: 'ih46-scene-live-status',
            role: 'status',
            'aria-live': 'polite',
        });

        let disposed = false;
        let extractionRun = 0;
        let memoryAbortController = null;
        let selectedCharacterId = null;
        let detailMode = 'facts';
        let showPreview = false;
        let cardEntrySearch = '';
        let lorebookSearch = '';
        let entrySearch = '';
        let selectedCardLorebookId = '';
        let selectedPromptLorebookId = '';
        let availableLorebooks = [];
        let lorebookListError = '';
        let lorebookRefreshRun = 0;
        let lorebookCharacterKey = null;
        const lorebookLoadStates = new Map();
        let renamingPreset = false;
        let renameValue = '';
        let pendingPresetDelete = null;
        let openLoraBindingId = null;
        let pendingLoraDelete = null;
        let connectionStatus = 'unknown';
        let loraCatalog = [];
        let allowConnectionRerender = false;
        let focusAfterRender = '';
        let searchRenderTimer = null;
        let renderWorkspace = () => {};

        const getActiveCard = () => {
            const mesId = currentMessageIndex(host);
            const characterKey = resolveCharacterKey(host, mesId);
            if (!characterKey) return { mesId, characterKey: null, cardId: null, displayName: '' };
            return {
                mesId,
                characterKey,
                cardId: buildCardId(characterKey),
                displayName: getCharacterDisplayName(host, characterKey),
            };
        };
        const initialCard = getActiveCard();
        try {
            availableLorebooks = initialCard.characterKey
                ? await getSelectableLorebooks(host, [initialCard.characterKey])
                : [];
            selectedCardLorebookId = availableLorebooks
                .find(item => item.sourceType === 'embedded-character-card')?.id || '';
            selectedPromptLorebookId = availableLorebooks
                .find(item => item.sourceType === 'world-info')?.id || '';
            lorebookCharacterKey = initialCard.characterKey;
        } catch (error) {
            lorebookListError = error?.message || String(error);
        }

        const connectionStatusControl = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
            onSnapshot: snapshot => {
                connectionStatus = snapshot.status;
                loraCatalog = Array.isArray(snapshot.capabilities?.loras)
                    ? snapshot.capabilities.loras
                    : [];
                if (allowConnectionRerender) renderWorkspace();
            },
        });
        allowConnectionRerender = true;

        activeCleanup = () => {
            disposed = true;
            extractionRun += 1;
            memoryAbortController?.abort();
            if (searchRenderTimer) clearTimeout(searchRenderTimer);
            connectionStatusControl.dispose?.();
        };

        const announce = message => {
            clearChildren(liveStatus);
            if (message) liveStatus.appendChild(el('span', null, message));
        };

        const captureWorkspaceScroll = () => {
            const scrollHost = workspaceHost.closest?.('.ih46-main') || shell?.mainContent || null;
            const nested = new Map();
            for (const element of workspaceHost.querySelectorAll('[data-scroll-key]')) {
                nested.set(element.dataset.scrollKey, {
                    left: Number(element.scrollLeft) || 0,
                    top: Number(element.scrollTop) || 0,
                });
            }
            return {
                scrollHost,
                mainTop: Number(scrollHost?.scrollTop) || 0,
                nested,
            };
        };

        const restoreWorkspaceScroll = state => {
            const restore = () => {
                if (disposed || !workspaceHost.isConnected) return;
                if (state.scrollHost?.isConnected) state.scrollHost.scrollTop = state.mainTop;
                for (const element of workspaceHost.querySelectorAll('[data-scroll-key]')) {
                    const position = state.nested.get(element.dataset.scrollKey);
                    if (!position) continue;
                    element.scrollLeft = position.left;
                    element.scrollTop = position.top;
                }
            };
            restore();
            queueMicrotask(restore);
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore);
        };

        const getCurrentWorkspace = () => {
            const settings = store.getSettings();
            const activeCard = getActiveCard();
            return {
                settings,
                ...activeCard,
                ...buildSceneWorkspace(settings, [], activeCard),
            };
        };

        const scheduleSearchRender = (input, assignValue, focusId) => {
            assignValue(input.value);
            if (searchRenderTimer) clearTimeout(searchRenderTimer);
            const start = input.selectionStart;
            const end = input.selectionEnd;
            searchRenderTimer = setTimeout(() => {
                searchRenderTimer = null;
                focusAfterRender = { id: focusId, start, end };
                renderWorkspace();
            }, 120);
        };

        const applyLibrary = (library, message, focusId = '') => {
            store.updateSettings({ characterLibrary: library });
            shell?.setDirty?.(true);
            focusAfterRender = focusId;
            announce(message);
            renderWorkspace();
        };

        const editableScene = workspace => (
            workspace.activeScenePreset
                ? deepClone(workspace.activeScenePreset)
                : createLocalScenePreset(workspace.library, workspace.rows, {
                    displayName: 'Cảnh hiện tại',
                    cardId: workspace.cardId,
                    characterKey: workspace.characterKey,
                })
        );

        const removeSceneCharacter = (row, message) => {
            const workspace = getCurrentWorkspace();
            if (!workspace.activeScenePreset) return;
            const nextScene = removeSceneCharacterBinding(workspace.activeScenePreset, row.characterId);
            selectedCharacterId = selectedCharacterId === row.characterId ? null : selectedCharacterId;
            applyLibrary(
                saveScenePreset(workspace.library, nextScene),
                message,
                'card-lorebook-entry-search',
            );
        };

        const refreshLorebooks = async () => {
            const run = ++lorebookRefreshRun;
            lorebookListError = '';
            try {
                const activeCard = getActiveCard();
                const next = activeCard.characterKey
                    ? await getSelectableLorebooks(host, [activeCard.characterKey])
                    : [];
                if (disposed || run !== lorebookRefreshRun) return;
                availableLorebooks = next;
                lorebookLoadStates.clear();
                if (!next.some(item => item.id === selectedCardLorebookId)) {
                    selectedCardLorebookId = next.find(item => item.sourceType === 'embedded-character-card')?.id || '';
                }
                if (!next.some(item => item.id === selectedPromptLorebookId)) {
                    selectedPromptLorebookId = next.find(item => item.sourceType === 'world-info')?.id || '';
                }
                announce(`Đã làm mới ${next.length} Lorebook.`);
            } catch (error) {
                if (disposed || run !== lorebookRefreshRun) return;
                lorebookListError = error?.message || String(error);
                announce('Không làm mới được danh sách Lorebook.');
            }
            renderWorkspace();
        };

        const ensureLorebookLoaded = async option => {
            if (!option || lorebookLoadStates.has(option.id)) return;
            lorebookLoadStates.set(option.id, { status: 'loading', book: null, error: '' });
            renderWorkspace();
            try {
                const book = await loadSelectableLorebook(host, option);
                if (disposed) return;
                lorebookLoadStates.set(option.id, { status: 'ready', book, error: '' });
            } catch (error) {
                if (disposed) return;
                lorebookLoadStates.set(option.id, {
                    status: 'error',
                    book: null,
                    error: error?.message || String(error),
                });
            }
            renderWorkspace();
        };

        const updateSceneLorebook = (option, patch, message) => {
            const workspace = getCurrentWorkspace();
            const nextScene = patchSceneLorebookSelection(editableScene(workspace), option, {
                ...patch,
                purpose: 'prompt-template',
            });
            selectedPromptLorebookId = option.id;
            applyLibrary(
                saveScenePreset(workspace.library, nextScene),
                message,
                `lorebook-${option.id}`,
            );
        };

        const updateCardLorebookCharacter = (option, entry, enabled) => {
            const workspace = getCurrentWorkspace();
            if (!workspace.characterKey || !workspace.cardId) return;
            let nextLibrary = workspace.library;
            let characterId = buildLorebookEntryCharacterId(
                workspace.characterKey,
                option.bookId || option.name,
                entry.uid,
            );
            let scene = editableScene(workspace);
            if (enabled) {
                const upserted = upsertLorebookEntryCharacter(nextLibrary, {
                    avatar: workspace.characterKey,
                    bookId: option.bookId || option.name,
                    bookName: option.name,
                    entry,
                });
                nextLibrary = upserted.library;
                characterId = upserted.characterId;
                scene = patchSceneCharacterBinding(scene, characterId, { enabled: true });
            } else {
                scene = removeSceneCharacterBinding(scene, characterId);
                if (selectedCharacterId === characterId) selectedCharacterId = null;
            }
            selectedCardLorebookId = option.id;
            applyLibrary(
                saveScenePreset(nextLibrary, scene),
                enabled
                    ? `Đã đưa ${entry.comment || `entry #${entry.uid}`} vào bảng nhân vật của card.`
                    : 'Đã bỏ nhân vật khỏi cảnh; dữ liệu và LoRA riêng vẫn được giữ.',
                `card-lorebook-entry-${option.id}-${entry.uid}`,
            );
        };

        const updateSceneLorebookEntry = (option, entryUid, enabled) => {
            const workspace = getCurrentWorkspace();
            const nextScene = patchSceneLorebookEntry(
                editableScene(workspace),
                option,
                entryUid,
                enabled,
            );
            applyLibrary(
                saveScenePreset(workspace.library, nextScene),
                enabled ? 'Đã bật entry cho bộ cảnh.' : 'Đã tắt entry trong bộ cảnh.',
                `lorebook-entry-${option.id}-${entryUid}`,
            );
        };

        const updateAllSceneLorebookEntries = (option, entries, enabled) => {
            const workspace = getCurrentWorkspace();
            const nextScene = patchSceneLorebookEntries(
                editableScene(workspace),
                option,
                entries.map(entry => entry.uid),
                enabled,
            );
            applyLibrary(
                saveScenePreset(workspace.library, nextScene),
                enabled ? 'Đã bật tất cả entry đang xem.' : 'Đã tắt tất cả entry đang xem.',
                `lorebook-${option.id}`,
            );
        };

        const saveProfileForRow = (row, nextProfile, message) => {
            const settings = store.getSettings();
            const resolved = resolveSceneCharacterProfile(settings, row);
            const prepared = prepareCharacterProfile(nextProfile, row.displayName);
            if (resolved.profileKey.startsWith('character:')) {
                store.updateSettings({
                    characterProfiles: {
                        ...settings.characterProfiles,
                        [resolved.profileKey]: prepared,
                    },
                });
            } else if (resolved.asset?.id) {
                const library = deepClone(settings.characterLibrary);
                library.characters[resolved.asset.id] = {
                    ...library.characters[resolved.asset.id],
                    enabled: prepared.enabled !== false,
                    characterMemory: prepared.characterMemory,
                    loraBindings: prepared.loraBindings,
                };
                store.updateSettings({ characterLibrary: library });
            } else {
                return;
            }
            shell?.setDirty?.(true);
            announce(message);
            renderWorkspace();
        };

        const renderSceneToolbar = workspace => {
            const presetOptions = [
                { value: '', label: 'Chưa có bộ nhân vật cho card này' },
                ...workspace.scenePresets.map(item => ({
                    value: item.id,
                    label: item.displayName || item.id,
                })),
            ];
            const presetSelect = select(
                presetOptions,
                workspace.activeScenePreset?.id || '',
                presetId => {
                    const current = getCurrentWorkspace();
                    selectedCharacterId = null;
                    renamingPreset = false;
                    pendingPresetDelete = null;
                    applyLibrary(
                        activateScenePreset(current.library, presetId, current.cardId),
                        presetId ? 'Đã đổi bộ nhân vật của card.' : 'Đã tắt bộ nhân vật của card này.',
                        'scene-preset',
                    );
                },
                {
                    'aria-label': 'Bộ nhân vật đang dùng',
                    dataset: { focusId: 'scene-preset' },
                },
            );

            const createButton = button('Mới', () => {
                const current = getCurrentWorkspace();
                const scene = createLocalScenePreset(current.library, current.rows, {
                    cardId: current.cardId,
                    characterKey: current.characterKey,
                });
                applyLibrary(
                    saveScenePreset(current.library, scene),
                    `Đã tạo ${scene.displayName}.`,
                    'scene-preset',
                );
            }, 'secondary', { icon: 'fa-plus' });

            const renameButton = button('Sửa tên', () => {
                renamingPreset = true;
                renameValue = workspace.activeScenePreset?.displayName || '';
                pendingPresetDelete = null;
                focusAfterRender = 'scene-rename';
                renderWorkspace();
            }, 'ghost', {
                icon: 'fa-pen',
                disabled: !workspace.activeScenePreset,
            });

            const deleteButton = button(
                pendingPresetDelete === workspace.activeScenePreset?.id ? 'Xác nhận xóa' : 'Xóa',
                () => {
                    const sceneId = workspace.activeScenePreset?.id;
                    if (!sceneId) return;
                    if (pendingPresetDelete !== sceneId) {
                        pendingPresetDelete = sceneId;
                        renamingPreset = false;
                        announce('Bấm “Xác nhận xóa” để xóa bộ này. Asset trong thư viện không bị xóa.');
                        renderWorkspace();
                        return;
                    }
                    const current = getCurrentWorkspace();
                    selectedCharacterId = null;
                    pendingPresetDelete = null;
                    applyLibrary(
                        deleteScenePreset(current.library, sceneId),
                        'Đã xóa bộ. Asset nhân vật, dữ kiện và LoRA riêng vẫn được giữ.',
                        'scene-preset',
                    );
                },
                pendingPresetDelete === workspace.activeScenePreset?.id ? 'danger' : 'ghost',
                { icon: 'fa-trash', disabled: !workspace.activeScenePreset },
            );

            const toolbar = el(
                'section',
                { className: 'ih46-scene-toolbar', 'aria-label': 'Điều khiển bộ nhân vật' },
                el(
                    'div',
                    { className: 'ih46-scene-preset-field' },
                    el('label', { className: 'ih46-scene-field-label' }, 'Bộ đang dùng'),
                    presetSelect,
                ),
                el('div', { className: 'ih46-scene-toolbar-actions' },
                    createButton,
                    renameButton,
                    deleteButton,
                ),
                badge(
                    `${workspace.rows.filter(row => row.enabled).length} người đang dùng`,
                    workspace.rows.some(row => row.enabled) ? 'connected' : 'neutral',
                ),
            );

            if (renamingPreset && workspace.activeScenePreset) {
                const nameInput = el('input', {
                    type: 'text',
                    className: 'ih46-input',
                    value: renameValue,
                    maxlength: 100,
                    'aria-label': 'Tên mới của bộ đang dùng',
                    dataset: { focusId: 'scene-rename' },
                });
                nameInput.addEventListener('input', () => {
                    renameValue = nameInput.value;
                });
                toolbar.appendChild(el(
                    'div',
                    { className: 'ih46-scene-rename-row' },
                    nameInput,
                    button('Lưu tên', () => {
                        const nextName = renameValue.trim();
                        if (!nextName) {
                            announce('Tên bộ không được để trống.');
                            nameInput.focus();
                            return;
                        }
                        const current = getCurrentWorkspace();
                        const scene = {
                            ...deepClone(current.activeScenePreset),
                            displayName: nextName,
                        };
                        renamingPreset = false;
                        applyLibrary(
                            saveScenePreset(current.library, scene),
                            'Đã đổi tên bộ.',
                            'scene-preset',
                        );
                    }, 'primary'),
                    button('Hủy', () => {
                        renamingPreset = false;
                        renderWorkspace();
                    }, 'ghost'),
                ));
            }
            return toolbar;
        };

        const renderSceneRow = (workspace, row) => {
            const profileState = getProfileState(workspace.settings, row);
            const bindings = profileState.profile.loraBindings.map(prepareLoraBinding);
            const enabledLoras = bindings.filter(item => item.enabled !== false).length;

            const nameButton = button(row.displayName, () => {
                selectedCharacterId = row.characterId;
                detailMode = 'facts';
                openLoraBindingId = null;
                focusAfterRender = 'character-detail';
                renderWorkspace();
            }, 'ghost', {
                className: 'ih46-scene-character-name',
                ariaLabel: `Mở dữ kiện của ${row.displayName}`,
            });
            const loraButton = button(
                bindings.length > 0 ? `${enabledLoras}/${bindings.length} bật` : 'Chưa dùng',
                () => {
                    selectedCharacterId = row.characterId;
                    detailMode = 'loras';
                    focusAfterRender = 'character-detail';
                    renderWorkspace();
                },
                'ghost',
                {
                    className: 'ih46-scene-lora-button',
                    icon: 'fa-layer-group',
                    ariaLabel: `Mở LoRA của ${row.displayName}`,
                },
            );

            return el(
                'div',
                {
                    className: `ih46-scene-character-row${row.enabled ? '' : ' is-disabled'}`,
                    role: 'row',
                    dataset: { focusId: `character-${row.characterId}` },
                    tabindex: '-1',
                },
                el(
                    'div',
                    { className: 'ih46-scene-character-cell', role: 'cell' },
                    el(
                        'div',
                        { className: 'ih46-scene-character-identity' },
                        nameButton,
                        el('span', { className: 'ih46-scene-source' }, `Entry #${row.sourceEntryUid ?? '?'} · ${row.sourceBookName || 'Lorebook trong card'}`),
                    ),
                ),
                el('div', { className: 'ih46-scene-character-source-cell', role: 'cell' },
                    el('span', { className: 'ih46-scene-mobile-label' }, 'Mô tả nguồn'),
                    el('p', null, truncateText(row.sourcePreview, 160) || 'Entry chưa có nội dung.'),
                ),
                el(
                    'div',
                    { className: 'ih46-scene-asset-cell', role: 'cell' },
                    el('span', { className: 'ih46-scene-mobile-label' }, 'LoRA'),
                    loraButton,
                ),
                button('Bỏ', () => removeSceneCharacter(
                    row,
                    `Đã bỏ ${row.displayName} khỏi bảng nhân vật của card.`,
                ), 'ghost', { icon: 'fa-xmark', ariaLabel: `Bỏ ${row.displayName} khỏi cảnh` }),
            );
        };

        const renderCharacterTable = workspace => {
            const table = el('section', {
                className: 'ih46-scene-table',
                role: 'table',
                'aria-label': 'Nhân vật trong card hoặc cảnh hiện tại',
            });
            table.appendChild(el(
                'div',
                { className: 'ih46-scene-table-header', role: 'row' },
                el('span', { role: 'columnheader' }, 'Nhân vật'),
                el('span', { role: 'columnheader' }, 'Mô tả từ Lorebook'),
                el('span', { role: 'columnheader' }, 'LoRA'),
                el('span', { role: 'columnheader' }, 'Thao tác'),
            ));
            const body = el('div', { className: 'ih46-scene-table-body', role: 'rowgroup' });
            if (workspace.rows.length === 0) {
                body.appendChild(emptyState(
                    'fa-users-slash',
                    'Chưa chọn nhân vật. Tích entry nhân vật trong Lorebook của card ở phần bên dưới.',
                ));
            } else {
                for (const row of workspace.rows) body.appendChild(renderSceneRow(workspace, row));
            }
            table.appendChild(body);
            return table;
        };

        const renderSceneActions = workspace => {
            const previewButton = button('Xem thử', () => {
                showPreview = !showPreview;
                focusAfterRender = showPreview ? 'preview-panel' : 'scene-actions';
                renderWorkspace();
            }, 'secondary', { icon: 'fa-eye' });
            previewButton.setAttribute('aria-expanded', String(showPreview));

            return el(
                'div',
                { className: 'ih46-scene-actions', dataset: { focusId: 'scene-actions' }, tabindex: '-1' },
                el('div', { className: 'ih46-scene-secondary-actions' }, previewButton),
            );
        };

        const renderCardLorebookPicker = workspace => {
            const pickerOptions = availableLorebooks
                .filter(option => (
                    option.sourceType === 'embedded-character-card'
                    && option.characterKey === workspace.characterKey
                ));
            if (!pickerOptions.some(option => option.id === selectedCardLorebookId)) {
                selectedCardLorebookId = pickerOptions[0]?.id || '';
            }
            const selectedOption = pickerOptions.find(option => option.id === selectedCardLorebookId) || null;
            if (selectedOption && !lorebookLoadStates.has(selectedOption.id)) {
                queueMicrotask(() => void ensureLorebookLoaded(selectedOption));
            }
            const loadState = selectedOption ? lorebookLoadStates.get(selectedOption.id) : null;
            const selectedIds = new Set(
                (workspace.activeScenePreset?.characterBindings || [])
                    .filter(binding => binding?.enabled !== false)
                    .map(binding => binding.characterId),
            );
            const sourceList = el('div', {
                className: 'ih46-source-list',
                role: 'list',
                'aria-label': 'Lorebook nằm trong card đang chơi',
                dataset: { scrollKey: 'card-lorebook-sources' },
            });
            for (const option of pickerOptions) {
                const nameButton = button(option.name, () => {
                    selectedCardLorebookId = option.id;
                    cardEntrySearch = '';
                    renderWorkspace();
                }, 'ghost', {
                    className: 'ih46-source-name',
                    ariaLabel: `Xem entry của ${option.name}`,
                });
                sourceList.appendChild(el(
                    'div',
                    {
                        className: `ih46-source-row ih46-source-row-card${option.id === selectedCardLorebookId ? ' is-active' : ''}`,
                        role: 'listitem',
                    },
                    el('i', { className: 'fa-solid fa-address-book', 'aria-hidden': 'true' }),
                    el('div', { className: 'ih46-source-copy' },
                        nameButton,
                        el('span', { className: 'ih46-scene-source' }, 'Gắn trực tiếp trong Character Card'),
                    ),
                    badge(`${option.entryCount ?? 0} entry`, 'neutral'),
                ));
            }
            if (pickerOptions.length === 0) {
                sourceList.appendChild(emptyState(
                    'fa-book-open',
                    'Card này không có Character Book nhúng hoặc SillyTavern chưa cung cấp dữ liệu đó.',
                ));
            }

            const entryPanel = el('div', { className: 'ih46-entry-panel' });
            entryPanel.appendChild(el('div', { className: 'ih46-source-pane-header' },
                el('h4', null, selectedOption?.name || 'Entry nhân vật'),
                el('p', { className: 'ih46-text-muted' },
                    'Tích entry mô tả nhân vật để đưa vào bảng phía trên. Mỗi lựa chọn chỉ lưu cho card này.',
                ),
            ));
            if (!selectedOption) {
                entryPanel.appendChild(emptyState('fa-arrow-left', 'Chưa có Lorebook trong card để chọn.'));
            } else if (!loadState || loadState.status === 'loading') {
                entryPanel.appendChild(banner('Đang tải entry trong card…', 'info', 'fa-spinner'));
            } else if (loadState.status === 'error') {
                entryPanel.appendChild(banner(`Không tải được Lorebook: ${loadState.error}`, 'error'));
            } else {
                const searchInput = el('input', {
                    type: 'search',
                    className: 'ih46-input',
                    value: cardEntrySearch,
                    placeholder: 'Tìm tên hoặc nội dung entry nhân vật…',
                    'aria-label': `Tìm entry nhân vật trong ${selectedOption.name}`,
                    dataset: { focusId: 'card-lorebook-entry-search' },
                });
                searchInput.addEventListener('input', () => scheduleSearchRender(
                    searchInput,
                    value => { cardEntrySearch = value; },
                    'card-lorebook-entry-search',
                ));
                entryPanel.appendChild(el('div', { className: 'ih46-entry-tools ih46-entry-tools-single' }, searchInput));
                const query = normalizeSearch(cardEntrySearch);
                const entries = (loadState.book?.entries || []).filter(entry => (
                    !query || [entry.comment, entry.content, ...(entry.key || [])]
                        .some(value => normalizeSearch(value).includes(query))
                ));
                const entryList = el('div', {
                    className: 'ih46-entry-list',
                    role: 'list',
                    dataset: { scrollKey: 'card-lorebook-entries' },
                });
                for (const entry of entries) {
                    const hasUid = entry.uid !== null && entry.uid !== undefined;
                    const characterId = hasUid
                        ? buildLorebookEntryCharacterId(workspace.characterKey, selectedOption.bookId || selectedOption.name, entry.uid)
                        : '';
                    const checked = hasUid && selectedIds.has(characterId);
                    const checkbox = el('input', {
                        type: 'checkbox',
                        className: 'ih46-source-checkbox',
                        disabled: !hasUid,
                        'aria-label': `Đưa ${entry.comment || `entry #${entry.uid ?? '?'}`} vào bảng nhân vật`,
                    });
                    checkbox.checked = checked;
                    checkbox.addEventListener('change', () => updateCardLorebookCharacter(
                        selectedOption,
                        entry,
                        checkbox.checked,
                    ));
                    entryList.appendChild(el(
                        'div',
                        {
                            className: `ih46-entry-row${checked ? ' is-enabled' : ''}`,
                            role: 'listitem',
                            dataset: { focusId: `card-lorebook-entry-${selectedOption.id}-${entry.uid}` },
                        },
                        checkbox,
                        el('div', { className: 'ih46-entry-copy' },
                            el('strong', null, entry.comment || `Entry #${entry.uid ?? '?'}`),
                            el('span', { className: 'ih46-scene-source' },
                                entry.key?.length ? entry.key.join(', ') : 'Không có khóa kích hoạt',
                            ),
                            el('p', null, truncateText(entry.content, 220)),
                        ),
                    ));
                }
                if (entries.length === 0) entryList.appendChild(emptyState('fa-filter-circle-xmark', 'Không có entry khớp từ khóa.'));
                entryPanel.appendChild(entryList);
            }

            return el(
                'section',
                { className: 'ih46-lorebook-section', 'aria-labelledby': 'ih46-card-lorebook-title' },
                el('div', { className: 'ih46-scene-section-heading' },
                    el('div', null,
                        el('h3', { id: 'ih46-card-lorebook-title' }, 'Nhân vật trong Lorebook của card'),
                        el('p', { className: 'ih46-text-muted' },
                            `Chỉ đọc Character Book gắn với “${workspace.displayName}”; không trộn Lorebook của card khác.`,
                        ),
                    ),
                    badge(`${workspace.rows.length} nhân vật đã chọn`, workspace.rows.length ? 'connected' : 'neutral'),
                ),
                el('div', { className: 'ih46-lorebook-picker' },
                    el('div', { className: 'ih46-source-pane' },
                        el('div', { className: 'ih46-source-pane-header' },
                            el('h4', null, 'Character Book trong card'),
                            el('div', { className: 'ih46-source-pane-actions' },
                                button('Làm mới', () => void refreshLorebooks(), 'secondary', { icon: 'fa-rotate', small: true }),
                            ),
                        ),
                        sourceList,
                    ),
                    entryPanel,
                ),
            );
        };

        const renderPromptLibraryPicker = workspace => {
            const sceneSelections = workspace.activeScenePreset?.lorebookSelections || [];
            const pickerOptions = availableLorebooks.filter(option => option.sourceType === 'world-info');
            for (const selection of sceneSelections) {
                if (selection.sourceType === 'embedded-character-card') continue;
                if (pickerOptions.some(option => option.id === selection.id)) continue;
                pickerOptions.push({
                    id: selection.id || `world:${normalizeSearch(selection.name)}`,
                    name: selection.name,
                    bookId: selection.bookId || selection.name,
                    sourceType: 'world-info',
                    entryCount: null,
                    missing: true,
                });
            }
            if (!pickerOptions.some(option => option.id === selectedPromptLorebookId)) {
                selectedPromptLorebookId = pickerOptions[0]?.id || '';
            }
            const effectiveEnabled = option => (
                getSceneLorebookSelection(workspace.activeScenePreset, option)?.enabled !== false
                && Boolean(getSceneLorebookSelection(workspace.activeScenePreset, option))
            );
            const query = normalizeSearch(lorebookSearch);
            const visibleOptions = pickerOptions.filter(option => !query || normalizeSearch(option.name).includes(query));
            const bookSearch = el('input', {
                type: 'search',
                className: 'ih46-input',
                value: lorebookSearch,
                placeholder: 'Tìm thư viện prompt ngoài…',
                'aria-label': 'Tìm Lorebook thư viện prompt ngoài',
                dataset: { focusId: 'lorebook-search' },
            });
            bookSearch.addEventListener('input', () => scheduleSearchRender(
                bookSearch,
                value => { lorebookSearch = value; },
                'lorebook-search',
            ));
            const sourceList = el('div', {
                className: 'ih46-source-list',
                role: 'list',
                dataset: { scrollKey: 'prompt-lorebook-sources' },
            });
            for (const option of visibleOptions) {
                const enabled = effectiveEnabled(option);
                const checkbox = el('input', {
                    type: 'checkbox',
                    className: 'ih46-source-checkbox',
                    'aria-label': `Dùng thư viện prompt ${option.name}`,
                });
                checkbox.checked = enabled;
                checkbox.addEventListener('change', () => updateSceneLorebook(
                    option,
                    { enabled: checkbox.checked },
                    checkbox.checked
                        ? `Đã dùng thư viện prompt ${option.name}.`
                        : `Đã bỏ thư viện prompt ${option.name} khỏi card.`,
                ));
                const nameButton = button(option.name, () => {
                    selectedPromptLorebookId = option.id;
                    entrySearch = '';
                    renderWorkspace();
                }, 'ghost', { className: 'ih46-source-name', ariaLabel: `Xem mẫu prompt của ${option.name}` });
                sourceList.appendChild(el(
                    'div',
                    { className: `ih46-source-row${option.id === selectedPromptLorebookId ? ' is-active' : ''}${enabled ? ' is-enabled' : ''}`, role: 'listitem' },
                    checkbox,
                    el('div', { className: 'ih46-source-copy' },
                        nameButton,
                        el('span', { className: 'ih46-scene-source' }, option.missing ? 'Không còn trong SillyTavern' : 'Lorebook ngoài · mẫu prompt'),
                    ),
                    option.entryCount === null ? null : badge(`${option.entryCount} entry`, 'neutral'),
                ));
            }
            if (visibleOptions.length === 0) sourceList.appendChild(emptyState('fa-book-open', 'Không tìm thấy Lorebook ngoài phù hợp.'));

            const selectedOption = pickerOptions.find(option => option.id === selectedPromptLorebookId) || null;
            if (selectedOption && !lorebookLoadStates.has(selectedOption.id)) queueMicrotask(() => void ensureLorebookLoaded(selectedOption));
            const loadState = selectedOption ? lorebookLoadStates.get(selectedOption.id) : null;
            const entryPanel = el('div', { className: 'ih46-entry-panel' });
            entryPanel.appendChild(el('div', { className: 'ih46-source-pane-header' },
                el('h4', null, selectedOption?.name || 'Mẫu prompt'),
                el('p', { className: 'ih46-text-muted' }, 'Dùng entry làm mẫu tóc, trang phục hoặc tư thế theo từng cảnh. Lorebook gốc không bị sửa.'),
            ));
            if (!selectedOption) {
                entryPanel.appendChild(emptyState('fa-arrow-left', 'Chọn một Lorebook ngoài để xem mẫu prompt.'));
            } else if (!loadState || loadState.status === 'loading') {
                entryPanel.appendChild(banner('Đang tải mẫu prompt…', 'info', 'fa-spinner'));
            } else if (loadState.status === 'error') {
                entryPanel.appendChild(banner(`Không tải được Lorebook: ${loadState.error}`, 'error'));
            } else {
                const selection = getSceneLorebookSelection(workspace.activeScenePreset, selectedOption);
                const overrides = selection?.entryOverrides || {};
                const entryQuery = normalizeSearch(entrySearch);
                const entries = (loadState.book?.entries || []).filter(entry => (
                    !entryQuery || [entry.comment, entry.content, ...(entry.key || [])]
                        .some(value => normalizeSearch(value).includes(entryQuery))
                ));
                const searchInput = el('input', {
                    type: 'search',
                    className: 'ih46-input',
                    value: entrySearch,
                    placeholder: 'Tìm mẫu tóc, trang phục, tư thế…',
                    'aria-label': `Tìm mẫu prompt trong ${selectedOption.name}`,
                    dataset: { focusId: 'lorebook-entry-search' },
                });
                searchInput.addEventListener('input', () => scheduleSearchRender(
                    searchInput,
                    value => { entrySearch = value; },
                    'lorebook-entry-search',
                ));
                entryPanel.appendChild(el('div', { className: 'ih46-entry-tools' },
                    searchInput,
                    el('div', { className: 'ih46-entry-batch-actions' },
                        button('Chọn tất cả', () => updateAllSceneLorebookEntries(selectedOption, entries, true), 'secondary', { small: true }),
                        button('Bỏ tất cả', () => updateAllSceneLorebookEntries(selectedOption, entries, false), 'ghost', { small: true }),
                    ),
                ));
                const entryList = el('div', {
                    className: 'ih46-entry-list',
                    role: 'list',
                    dataset: { scrollKey: 'prompt-lorebook-entries' },
                });
                for (const entry of entries) {
                    const key = entry.uid === null || entry.uid === undefined ? null : String(entry.uid);
                    const checked = key !== null && Object.hasOwn(overrides, key) ? overrides[key] : false;
                    const checkbox = el('input', {
                        type: 'checkbox',
                        className: 'ih46-source-checkbox',
                        disabled: key === null,
                        'aria-label': `Dùng mẫu prompt ${entry.comment || entry.uid || 'không tên'}`,
                    });
                    checkbox.checked = checked;
                    checkbox.addEventListener('change', () => updateSceneLorebookEntry(selectedOption, entry.uid, checkbox.checked));
                    entryList.appendChild(el(
                        'div',
                        { className: `ih46-entry-row${checked ? ' is-enabled' : ''}`, role: 'listitem', dataset: { focusId: `lorebook-entry-${selectedOption.id}-${entry.uid}` } },
                        checkbox,
                        el('div', { className: 'ih46-entry-copy' },
                            el('strong', null, entry.comment || `Entry #${entry.uid ?? '?'}`),
                            el('span', { className: 'ih46-scene-source' }, entry.key?.length ? entry.key.join(', ') : 'Mẫu prompt không cần khóa'),
                            el('p', null, truncateText(entry.content, 220)),
                        ),
                    ));
                }
                if (entries.length === 0) entryList.appendChild(emptyState('fa-filter-circle-xmark', 'Không có mẫu prompt khớp từ khóa.'));
                entryPanel.appendChild(entryList);
            }

            const selectedCount = pickerOptions.filter(effectiveEnabled).length;
            return el(
                'section',
                { className: 'ih46-lorebook-section', 'aria-labelledby': 'ih46-prompt-library-title' },
                el('div', { className: 'ih46-scene-section-heading' },
                    el('div', null,
                        el('h3', { id: 'ih46-prompt-library-title' }, 'Thư viện prompt ngoài'),
                        el('p', { className: 'ih46-text-muted' }, 'Lorebook độc lập chỉ dùng làm mẫu tóc, trang phục và tư thế; không tạo nhân vật cố định.'),
                    ),
                    badge(`${selectedCount} thư viện đang dùng`, selectedCount ? 'connected' : 'neutral'),
                ),
                lorebookListError ? banner(`Không đọc được danh sách Lorebook: ${lorebookListError}`, 'error') : null,
                el('div', { className: 'ih46-lorebook-picker' },
                    el('div', { className: 'ih46-source-pane' },
                        el('div', { className: 'ih46-source-pane-header' },
                            el('h4', null, 'Lorebook ngoài'),
                            bookSearch,
                            el('div', { className: 'ih46-source-pane-actions' },
                                button('Làm mới', () => void refreshLorebooks(), 'secondary', { icon: 'fa-rotate', small: true }),
                            ),
                        ),
                        sourceList,
                    ),
                    entryPanel,
                ),
            );
        };

        const renderPreviewPanel = workspace => {
            const resolved = resolveSceneCharacters(host, workspace.mesId, {
                settings: workspace.settings,
                characterKey: workspace.characterKey,
            });
            const list = el('div', { className: 'ih46-scene-preview-list' });
            for (const descriptor of resolved) {
                const assets = resolveSceneCharacterAssets(workspace.settings, descriptor);
                list.appendChild(el(
                    'div',
                    { className: 'ih46-scene-preview-item' },
                    el('strong', null, descriptor.displayName),
                    el('span', null, assets.characterAsset?.source?.raw?.bookName || 'Lorebook trong card'),
                    el('span', null, truncateText(assets.characterAsset?.positivePrompt, 140)),
                ));
            }
            return el(
                'section',
                {
                    className: 'ih46-scene-panel',
                    tabindex: '-1',
                    dataset: { focusId: 'preview-panel' },
                    'aria-labelledby': 'ih46-scene-preview-title',
                },
                el('div', { className: 'ih46-scene-panel-heading' },
                    el('div', null,
                        el('h3', { id: 'ih46-scene-preview-title' }, 'Cảnh sẽ gửi đi'),
                        el('p', { className: 'ih46-text-muted' },
                            'Nhân vật lấy từ entry Lorebook đã chọn; trang phục và tư thế để prompt theo từng đoạn chat quyết định.',
                        ),
                    ),
                    button('Đóng', () => {
                        showPreview = false;
                        renderWorkspace();
                    }, 'ghost', { icon: 'fa-xmark' }),
                ),
                resolved.length > 0
                    ? list
                    : banner('Cảnh hiện tại không có nhân vật nào đang bật.', 'warning', 'fa-users-slash'),
            );
        };

        const renderCharacterDetails = (workspace, row) => {
            const profileState = getProfileState(workspace.settings, row);
            const panel = el('aside', {
                className: 'ih46-scene-panel ih46-character-detail-panel',
                tabindex: '-1',
                dataset: { focusId: 'character-detail' },
                'aria-labelledby': 'ih46-character-detail-title',
            });
            const factsButton = button('Dữ kiện', () => {
                detailMode = 'facts';
                renderWorkspace();
            }, detailMode === 'facts' ? 'primary' : 'ghost');
            const lorasButton = button('LoRA', () => {
                detailMode = 'loras';
                renderWorkspace();
            }, detailMode === 'loras' ? 'primary' : 'ghost');
            panel.appendChild(el(
                'div',
                { className: 'ih46-scene-panel-heading' },
                el('div', null,
                    el('h3', { id: 'ih46-character-detail-title' }, row.displayName),
                    el('p', { className: 'ih46-text-muted' },
                        row.sourceType === 'st-chatu8' ? 'Nhập từ chatu8' : 'Liên kết với card hiện tại',
                    ),
                ),
                el('div', { className: 'ih46-character-detail-actions' },
                    factsButton,
                    lorasButton,
                    button('Đóng', () => {
                        selectedCharacterId = null;
                        renderWorkspace();
                    }, 'ghost', { icon: 'fa-xmark' }),
                ),
            ));

            if (detailMode === 'loras') {
                panel.appendChild(renderLoraPanel(row, profileState.profile));
            } else {
                panel.appendChild(renderFactsPanel(workspace, row, profileState.profile));
            }
            return panel;
        };

        const renderFactsPanel = (workspace, row, profile) => {
            const memory = profile.characterMemory;
            const approvedFacts = listApprovedCharacterMemoryFacts(memory);
            const draftFacts = listCharacterMemoryDraftFacts(memory);
            const extractionStatus = el('div', {
                className: 'ih46-scene-inline-status',
                role: 'status',
                'aria-live': 'polite',
            });
            const canExtract = Boolean(row.characterKey) && workspace.settings.llm?.enabled === true;
            const extractButton = button(
                approvedFacts.length > 0 || draftFacts.length > 0 ? 'AI cập nhật dữ liệu' : 'AI lấy dữ liệu',
                async () => {
                    memoryAbortController?.abort();
                    const runId = ++extractionRun;
                    const controller = new AbortController();
                    memoryAbortController = controller;
                    extractButton.disabled = true;
                    extractionStatus.appendChild(el('span', null, 'Đang đọc card, Lorebook và đoạn chat gần đây…'));
                    try {
                        const result = await characterMemoryExtractor.extract({
                            settings: store.getSettings(),
                            context: host,
                            characterKey: row.characterKey,
                            mesId: workspace.mesId,
                            signal: controller.signal,
                        });
                        if (disposed || controller.signal.aborted || runId !== extractionRun) return;
                        const current = getProfileState(store.getSettings(), row).profile;
                        saveProfileForRow(row, patchCharacterProfile(current, {
                            characterMemory: setCharacterMemoryDraft(
                                current.characterMemory,
                                result.draft,
                            ),
                        }), 'Đã tạo đề xuất mới. Hãy duyệt từng dữ kiện trước khi dùng.');
                    } catch (error) {
                        if (error?.name !== 'AbortError') {
                            clearChildren(extractionStatus);
                            extractionStatus.appendChild(banner(
                                error?.message || 'Không lấy được dữ liệu nhân vật.',
                                'error',
                                'fa-triangle-exclamation',
                            ));
                        }
                    } finally {
                        if (extractButton.isConnected) extractButton.disabled = !canExtract;
                    }
                },
                'primary',
                {
                    icon: 'fa-wand-magic-sparkles',
                    disabled: !canExtract,
                    title: row.characterKey
                        ? (workspace.settings.llm?.enabled === true
                            ? 'Đọc dữ liệu cho nhân vật này'
                            : 'Bật AI tạo mô tả ảnh trước')
                        : 'Preset thư viện này chưa liên kết với card để AI đọc nguồn',
                },
            );
            const body = el('div', { className: 'ih46-character-facts' },
                el('div', { className: 'ih46-character-facts-toolbar' },
                    el('p', { className: 'ih46-text-muted' },
                        'Chỉ dữ kiện đã duyệt mới đi vào lúc tạo ảnh. Bản đề xuất không được dùng tự động.',
                    ),
                    extractButton,
                ),
                extractionStatus,
            );

            if (approvedFacts.length > 0) {
                body.appendChild(el('h4', null, 'Đang sử dụng'));
                const approvedList = el('div', { className: 'ih46-character-fact-list' });
                for (const fact of approvedFacts) {
                    approvedList.appendChild(renderApprovedFact(fact, locked => {
                        const current = getProfileState(store.getSettings(), row).profile;
                        saveProfileForRow(row, patchCharacterProfile(current, {
                            characterMemory: setCharacterMemoryFactLocked(
                                current.characterMemory,
                                fact.path,
                                locked,
                            ),
                        }), locked ? 'Đã khóa dữ kiện.' : 'Đã mở khóa dữ kiện.');
                    }));
                }
                body.appendChild(approvedList);
            } else {
                body.appendChild(emptyState('fa-user-check', 'Chưa có dữ kiện nào được duyệt.'));
            }

            if (draftFacts.length > 0) {
                body.appendChild(el('h4', null, 'Đề xuất cần duyệt'));
                const draftList = el('div', { className: 'ih46-character-fact-list' });
                for (const fact of draftFacts) {
                    draftList.appendChild(renderDraftFact(fact, action => {
                        const current = getProfileState(store.getSettings(), row).profile;
                        let nextMemory = current.characterMemory;
                        if (action === 'approve') {
                            nextMemory = approveCharacterMemoryDraftFact(nextMemory, fact.path);
                        } else if (action === 'approve-lock') {
                            nextMemory = approveCharacterMemoryDraftFact(nextMemory, fact.path, { lock: true });
                        } else {
                            nextMemory = rejectCharacterMemoryDraftFact(nextMemory, fact.path);
                        }
                        saveProfileForRow(row, patchCharacterProfile(current, {
                            characterMemory: nextMemory,
                        }), action === 'reject' ? 'Đã từ chối đề xuất.' : 'Đã duyệt dữ kiện.');
                    }));
                }
                body.appendChild(draftList);
            }

            if (memory?.draft?.dynamicObservations) {
                body.appendChild(banner(
                    'Trang phục, tư thế, biểu cảm và hành động chỉ thuộc cảnh hiện tại; chúng không ghi vào bộ nhớ ổn định.',
                    'info',
                    'fa-circle-info',
                ));
            }
            return body;
        };

        const renderLoraPanel = (row, profile) => {
            const bindings = profile.loraBindings.map(prepareLoraBinding);
            const list = el('div', { className: 'ih46-character-lora-list' });
            if (bindings.length === 0) {
                list.appendChild(emptyState('fa-layer-group', 'Nhân vật này chưa dùng LoRA.'));
            }
            bindings.forEach((binding, index) => {
                const bindingName = binding.lora.name || 'Chưa chọn tệp LoRA';
                const item = el('div', { className: 'ih46-character-lora-item' });
                item.appendChild(el(
                    'div',
                    { className: 'ih46-character-lora-summary' },
                    toggle(binding.enabled !== false, enabled => {
                        saveLoraBinding(row, profile, bindings, index, patchLoraBinding(binding, { enabled }));
                    }, bindingName, { id: `ih46-lora-${safeDomId(binding.id)}` }),
                    button(openLoraBindingId === binding.id ? 'Đóng sửa' : 'Sửa', () => {
                        openLoraBindingId = openLoraBindingId === binding.id ? null : binding.id;
                        pendingLoraDelete = null;
                        renderWorkspace();
                    }, 'ghost', { icon: 'fa-pen' }),
                ));
                if (openLoraBindingId === binding.id) {
                    item.appendChild(renderLoraEditor(row, profile, bindings, binding, index));
                }
                list.appendChild(item);
            });

            const addState = createLoraCatalogControlState(loraCatalog, '', connectionStatus);
            const addButton = button('Thêm LoRA', () => {
                const nextBinding = createLoraBinding({
                    role: LORA_ROLE.CHARACTER,
                    loraName: loraCatalog[0] || '',
                });
                openLoraBindingId = nextBinding.id;
                saveProfileForRow(row, patchCharacterProfile(profile, {
                    loraBindings: [...bindings, nextBinding],
                }), 'Đã thêm LoRA cho nhân vật.');
            }, 'secondary', {
                icon: 'fa-plus',
                disabled: !addState.canAdd,
                title: addState.canAdd ? 'Thêm LoRA cho nhân vật này' : 'Kết nối ComfyUI và nạp catalog LoRA trước',
            });

            return el('div', { className: 'ih46-character-loras' },
                el('p', { className: 'ih46-text-muted' },
                    'Bật hoặc tắt bằng một lần bấm. Chỉ mở Sửa khi cần đổi tệp hoặc độ mạnh.',
                ),
                connectionStatusControl.element,
                list,
                addButton,
            );
        };

        const renderLoraEditor = (row, profile, bindings, binding, index) => {
            const catalogState = createLoraCatalogControlState(
                loraCatalog,
                binding.lora.name,
                connectionStatus,
            );
            const loraSelect = select(
                catalogState.options,
                binding.lora.name,
                loraName => saveLoraBinding(
                    row,
                    profile,
                    bindings,
                    index,
                    patchLoraBinding(binding, { lora: { name: loraName } }),
                ),
                { disabled: catalogState.disabled, 'aria-label': 'Tệp LoRA' },
            );
            const roleSelect = select(
                LORA_ROLE_OPTIONS,
                binding.role,
                role => saveLoraBinding(
                    row,
                    profile,
                    bindings,
                    index,
                    patchLoraBinding(binding, { role }),
                ),
                { 'aria-label': 'Vai trò LoRA' },
            );
            const deleteButton = button(
                pendingLoraDelete === binding.id ? 'Xác nhận xóa' : 'Xóa LoRA',
                () => {
                    if (pendingLoraDelete !== binding.id) {
                        pendingLoraDelete = binding.id;
                        renderWorkspace();
                        return;
                    }
                    pendingLoraDelete = null;
                    openLoraBindingId = null;
                    saveProfileForRow(row, patchCharacterProfile(profile, {
                        loraBindings: bindings.filter((_, itemIndex) => itemIndex !== index),
                    }), 'Đã xóa liên kết LoRA.');
                },
                pendingLoraDelete === binding.id ? 'danger' : 'ghost',
                { icon: 'fa-trash' },
            );

            return el('div', { className: 'ih46-character-lora-editor' },
                renderLabeledField('Tệp LoRA', loraSelect),
                renderLabeledField('Vai trò', roleSelect),
                renderLabeledField('Độ mạnh model', createNumberInput(
                    binding.lora.modelStrength,
                    value => saveLoraBinding(
                        row,
                        profile,
                        bindings,
                        index,
                        patchLoraBinding(binding, { lora: { modelStrength: value } }),
                    ),
                    'Độ mạnh model',
                )),
                renderLabeledField('Độ mạnh CLIP', createNumberInput(
                    binding.lora.clipStrength,
                    value => saveLoraBinding(
                        row,
                        profile,
                        bindings,
                        index,
                        patchLoraBinding(binding, { lora: { clipStrength: value } }),
                    ),
                    'Độ mạnh CLIP',
                )),
                deleteButton,
            );
        };

        const saveLoraBinding = (row, profile, bindings, index, binding) => {
            const nextBindings = bindings.map((item, itemIndex) => (
                itemIndex === index ? prepareLoraBinding(binding) : item
            ));
            saveProfileForRow(row, patchCharacterProfile(profile, {
                loraBindings: nextBindings,
            }), 'Đã cập nhật LoRA.');
        };

        renderWorkspace = () => {
            if (disposed) return;
            const scrollState = captureWorkspaceScroll();
            const workspace = getCurrentWorkspace();
            if (selectedCharacterId && !workspace.rows.some(row => row.characterId === selectedCharacterId)) {
                selectedCharacterId = null;
            }

            clearChildren(workspaceHost);
            if (!workspace.characterKey || !workspace.cardId) {
                workspaceHost.appendChild(emptyState(
                    'fa-address-card',
                    'Hãy mở một Character Card để xem Lorebook và bảng nhân vật riêng của card đó.',
                ));
                restoreWorkspaceScroll(scrollState);
                return;
            }
            if (lorebookCharacterKey !== workspace.characterKey) {
                lorebookCharacterKey = workspace.characterKey;
                availableLorebooks = [];
                lorebookLoadStates.clear();
                selectedCardLorebookId = '';
                selectedPromptLorebookId = '';
                queueMicrotask(() => void refreshLorebooks());
            }
            workspaceHost.append(
                el('section', { className: 'ih46-active-card-banner', 'aria-label': 'Character Card đang chơi' },
                    el('div', null,
                        el('span', { className: 'ih46-scene-field-label' }, 'CARD ĐANG CHƠI'),
                        el('strong', null, workspace.displayName),
                        el('span', { className: 'ih46-scene-source' }, workspace.characterKey),
                    ),
                    badge('Dữ liệu tách riêng theo card', 'connected'),
                ),
                renderSceneToolbar(workspace),
                el('div', { className: 'ih46-scene-section-heading' },
                    el('div', null,
                        el('h3', null, 'Nhân vật trong cảnh'),
                        el('p', { className: 'ih46-text-muted' },
                            'Chỉ gồm entry nhân vật đã chọn từ Lorebook của card hiện tại. Mỗi nhân vật có LoRA riêng.',
                        ),
                    ),
                    badge(`${workspace.rows.length} nhân vật`, workspace.rows.length ? 'connected' : 'neutral'),
                ),
                renderCharacterTable(workspace),
                renderCardLorebookPicker(workspace),
                renderPromptLibraryPicker(workspace),
                renderSceneActions(workspace),
            );
            if (showPreview) workspaceHost.appendChild(renderPreviewPanel(workspace));
            if (selectedCharacterId) {
                const row = workspace.rows.find(item => item.characterId === selectedCharacterId);
                if (row) workspaceHost.appendChild(renderCharacterDetails(workspace, row));
            }

            if (focusAfterRender) {
                const focusState = typeof focusAfterRender === 'string'
                    ? { id: focusAfterRender }
                    : focusAfterRender;
                focusAfterRender = '';
                queueMicrotask(() => {
                    const target = [...workspaceHost.querySelectorAll('[data-focus-id]')]
                        .find(item => item.dataset.focusId === focusState.id);
                    target?.focus?.({ preventScroll: true });
                    if (
                        target
                        && typeof target.setSelectionRange === 'function'
                        && Number.isInteger(focusState.start)
                    ) {
                        target.setSelectionRange(focusState.start, focusState.end ?? focusState.start);
                    }
                });
            }
            restoreWorkspaceScroll(scrollState);
        };

        renderWorkspace();

        return el(
            'div',
            { className: 'ih46-page ih46-page-wide ih46-characters-page' },
            el('h2', { className: 'ih46-page-title' }, 'Nhân vật trong cảnh'),
            el('p', { className: 'ih46-page-desc' },
                'Chọn nhân vật từ Lorebook nhúng của Character Card đang chơi, rồi gán LoRA riêng cho từng người.',
            ),
            liveStatus,
            workspaceHost,
        );
    },
    unmount: () => {
        activeCleanup?.();
        activeCleanup = null;
    },
};

function getProfileState(settings, row) {
    const resolved = resolveSceneCharacterProfile(settings, row);
    return {
        ...resolved,
        profile: prepareCharacterProfile(resolved.profile, row.displayName),
    };
}

function renderLabeledField(label, control) {
    return el('label', { className: 'ih46-character-lora-field' },
        el('span', { className: 'ih46-scene-field-label' }, label),
        control,
    );
}

function createNumberInput(value, onChange, ariaLabel) {
    const control = el('input', {
        type: 'number',
        className: 'ih46-input',
        value: String(Number(value) || 0),
        min: '-5',
        max: '5',
        step: '0.05',
        'aria-label': ariaLabel,
    });
    control.addEventListener('change', () => {
        const parsed = Number(control.value);
        onChange(Number.isFinite(parsed) ? Math.max(-5, Math.min(5, parsed)) : 0);
    });
    return control;
}

function renderApprovedFact(fact, onLockChange) {
    return el('div', { className: 'ih46-character-fact-row' },
        el('div', null,
            el('strong', null, factLabel(fact.path)),
            el('p', null, formatFactValue(fact.value)),
        ),
        button(fact.locked ? 'Mở khóa' : 'Khóa', () => onLockChange(!fact.locked), 'ghost', {
            icon: fact.locked ? 'fa-lock-open' : 'fa-lock',
        }),
    );
}

function renderDraftFact(fact, onAction) {
    return el('div', { className: 'ih46-character-fact-row is-draft' },
        el('div', null,
            el('strong', null, factLabel(fact.path)),
            el('p', null, formatFactValue(fact.value)),
        ),
        el('div', { className: 'ih46-character-fact-actions' },
            button('Duyệt', () => onAction('approve'), 'secondary'),
            button('Duyệt & khóa', () => onAction('approve-lock'), 'primary'),
            button('Từ chối', () => onAction('reject'), 'ghost'),
        ),
    );
}

function factLabel(path) {
    const labels = {
        'identity.fullName': 'Tên đầy đủ',
        'identity.displayName': 'Tên hiển thị',
        'identity.gender': 'Giới tính',
        'identity.age': 'Tuổi',
        'identity.species': 'Chủng loài',
        'appearance.hair': 'Tóc',
        'appearance.eyes': 'Mắt',
        'appearance.body': 'Dáng người',
        'appearance.skin': 'Làn da',
        'appearance.distinguishingMarks': 'Dấu hiệu nhận dạng',
        promptAnchors: 'Dấu hiệu mô tả',
        negativeAnchors: 'Điều cần tránh',
    };
    return labels[path] || String(path || '').replace(/([A-Z])/g, ' $1').trim();
}

function formatFactValue(value) {
    return Array.isArray(value) ? value.join(', ') : String(value ?? '');
}

function currentMessageIndex(host) {
    const value = Number(host?.chat?.length) - 1;
    return Number.isInteger(value) && value >= 0 ? value : -1;
}

function safeDomId(value) {
    return String(value || '').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 80);
}

function normalizeSearch(value) {
    return String(value || '').trim().toLocaleLowerCase();
}

function truncateText(value, limit) {
    const text = String(value || '').trim();
    return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
