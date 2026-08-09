import { findStoryParagraphSpans } from './story-paragraphs.js';
import { createCharacterMemoryVariables } from './character-memory-context.js';
import { buildVisualContinuityContext } from './visual-continuity-context.js';

const DEFAULT_HISTORY_COUNT = 4;
const DEFAULT_START_TAG = '[IMG_GEN]';
const DEFAULT_END_TAG = '[/IMG_GEN]';

export const PROMPT_AUTHORING_MODE = Object.freeze({
    GENERAL: 'general',
    PRESET: 'preset',
});

export const PROMPT_CONTEXT_SLOT = Object.freeze({
    NONE: '',
    LOREBOOK: 'lorebook',
    CHAT_HISTORY: 'chat-history',
    LATEST_SCENE: 'latest-scene',
});

const VALID_ROLES = new Set(['system', 'user', 'assistant']);
const VALID_SLOTS = new Set(Object.values(PROMPT_CONTEXT_SLOT));
export const CHATU8_SOURCE_FORMAT = 'st-chatu8-context';
export const CHATU8_RESPONSE_DIALECT = 'st-chatu8-images';
const CHATU8_TRIGGER_MODE = Object.freeze({
    ALWAYS: 'always',
    TRIGGER: 'trigger',
});

export function createDefaultPromptPreset() {
    return {
        name: 'Preset mới',
        sourceFormat: 'image-helper-v46',
        sourceDocument: null,
        sourceOrderIndex: null,
        blocks: [
            createPromptBlock({
                id: 'system-instructions',
                name: 'Chỉ dẫn hệ thống',
                role: 'system',
                content: '',
            }),
            createPromptBlock({
                id: 'lorebook-context',
                name: 'Lorebook',
                role: 'system',
                slot: PROMPT_CONTEXT_SLOT.LOREBOOK,
            }),
            createPromptBlock({
                id: 'chat-history',
                name: 'Lịch sử chat',
                role: 'user',
                slot: PROMPT_CONTEXT_SLOT.CHAT_HISTORY,
            }),
            createPromptBlock({
                id: 'latest-scene',
                name: 'Cảnh mới nhất',
                role: 'user',
                slot: PROMPT_CONTEXT_SLOT.LATEST_SCENE,
            }),
        ],
    };
}

export function createPromptBlock(value = {}, index = 0) {
    const source = value && typeof value === 'object' ? value : {};
    const id = String(source.id ?? source.identifier ?? `message-${index + 1}`).trim()
        || `message-${index + 1}`;
    const slot = VALID_SLOTS.has(source.slot) ? source.slot : PROMPT_CONTEXT_SLOT.NONE;
    return {
        ...clone(source),
        id,
        name: String(source.name ?? source.label ?? `Message ${index + 1}`),
        role: normalizeRole(source.role),
        enabled: source.enabled !== false,
        content: String(source.content ?? ''),
        slot,
        triggerMode: source.triggerMode === CHATU8_TRIGGER_MODE.TRIGGER
            ? CHATU8_TRIGGER_MODE.TRIGGER
            : CHATU8_TRIGGER_MODE.ALWAYS,
        triggerWords: String(source.triggerWords ?? ''),
        andTriggerWords: String(source.andTriggerWords ?? ''),
    };
}

export function normalizePromptPreset(value) {
    const source = value && typeof value === 'object' ? value : {};
    const fallback = createDefaultPromptPreset();
    const blocks = Array.isArray(source.blocks)
        ? source.blocks.map((block, index) => createPromptBlock(block, index))
        : fallback.blocks;
    const sourceFormat = String(source.sourceFormat || fallback.sourceFormat);
    return {
        ...clone(source),
        name: String(source.name || fallback.name),
        sourceFormat,
        responseDialect: String(source.responseDialect || inferResponseDialect(sourceFormat, blocks)),
        sourceDocument: source.sourceDocument && typeof source.sourceDocument === 'object'
            ? clone(source.sourceDocument)
            : null,
        sourceOrderIndex: Number.isInteger(source.sourceOrderIndex)
            ? source.sourceOrderIndex
            : null,
        blocks,
    };
}

/**
 * Normalize the saved preset registry while retaining the legacy single-preset
 * field as a lossless fallback for settings created before P2-04D.5b.
 * @param {object} promptSettings
 * @returns {{presets: object[], activePresetId: string, activePreset: object}}
 */
export function createPromptPresetLibrary(promptSettings = {}) {
    const source = promptSettings && typeof promptSettings === 'object' ? promptSettings : {};
    const rawPresets = Array.isArray(source.presetLibrary) ? source.presetLibrary : [];
    const candidates = rawPresets.length > 0
        ? rawPresets
        : [source.preset || createDefaultPromptPreset()];
    const usedIds = new Set();
    const presets = candidates.map((candidate, index) => {
        const normalized = normalizePromptPreset(candidate);
        const baseId = String(normalized.id || `preset-${index + 1}`).trim() || `preset-${index + 1}`;
        let id = baseId;
        let suffix = 2;
        while (usedIds.has(id)) {
            id = `${baseId}-${suffix}`;
            suffix += 1;
        }
        usedIds.add(id);
        return { ...normalized, id };
    });
    const requestedId = String(source.activePresetId || '');
    const activePreset = presets.find(item => item.id === requestedId) || presets[0];
    return {
        presets,
        activePresetId: activePreset.id,
        activePreset,
    };
}

/**
 * Remove one saved preset and choose a deterministic fallback. The registry
 * never becomes empty so preset mode always remains editable.
 * @param {object} libraryOrSettings
 * @param {string} presetId
 */
export function removePromptPresetFromLibrary(libraryOrSettings, presetId) {
    const library = Array.isArray(libraryOrSettings?.presets)
        ? libraryOrSettings
        : createPromptPresetLibrary(libraryOrSettings);
    let presets = library.presets.filter(item => item.id !== presetId);
    if (presets.length === 0) {
        presets = [{ ...createDefaultPromptPreset(), id: 'preset-default' }];
    }
    const activePreset = presets.find(item => item.id === library.activePresetId) || presets[0];
    return {
        presets,
        activePresetId: activePreset.id,
        activePreset,
    };
}

/**
 * Import every supported preset contained by one JSON document. SillyTavern
 * OpenAI Settings stores prompts directly, while st-chatu8 exports a map whose
 * values contain ordered `entries` arrays.
 * @param {object} document
 * @param {{name?: string, sourceFileName?: string}} [options]
 * @returns {object[]}
 */
export function importPromptPresetDocuments(document, options = {}) {
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
        throw new TypeError('Preset phải là một JSON object.');
    }
    if (Array.isArray(document.prompts)) {
        return [importSillyTavernPromptPreset(document, options)];
    }

    const profiles = [];
    if (Array.isArray(document.entries)) {
        profiles.push({ name: options.name || document.name || 'Preset st-chatu8 đã nhập', profile: document, direct: true });
    } else {
        for (const [name, value] of Object.entries(document)) {
            if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.entries)) {
                profiles.push({ name, profile: value, direct: false });
            }
        }
    }
    if (profiles.length === 0) {
        throw new TypeError('Không nhận diện được preset: cần prompts[] của SillyTavern hoặc entries[] của st-chatu8.');
    }
    return profiles.map(({ name, profile, direct }) => importChatu8PromptPreset(document, profile, {
        ...options,
        name,
        direct,
    }));
}

export function importSillyTavernPromptPreset(document, options = {}) {
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
        throw new TypeError('Preset SillyTavern phải là một JSON object.');
    }
    const sourceDocument = clone(document);
    const prompts = Array.isArray(sourceDocument.prompts) ? sourceDocument.prompts : [];
    if (!prompts.length) {
        throw new TypeError('Preset SillyTavern không có mảng prompts.');
    }

    const sourceOrderIndex = choosePromptOrderIndex(sourceDocument.prompt_order);
    const sourceOrder = sourceOrderIndex === null
        ? []
        : sourceDocument.prompt_order[sourceOrderIndex].order;
    const orderById = new Map(sourceOrder.map(item => [String(item?.identifier ?? ''), item]));
    const promptById = new Map();
    prompts.forEach((prompt, index) => {
        promptById.set(resolvePromptIdentifier(prompt, index), { prompt, index });
    });
    const orderedIds = [
        ...sourceOrder.map(item => String(item?.identifier ?? '')).filter(id => promptById.has(id)),
        ...[...promptById.keys()].filter(id => !orderById.has(id)),
    ];
    const blocks = orderedIds.map((id, blockIndex) => {
        const { prompt, index } = promptById.get(id);
        const orderItem = orderById.get(id);
        const enabled = typeof prompt.enabled === 'boolean'
            ? prompt.enabled
            : (typeof orderItem?.enabled === 'boolean' ? orderItem.enabled : true);
        return createPromptBlock({
            id,
            identifier: id,
            name: prompt.name || id,
            role: prompt.role,
            enabled,
            content: prompt.content || '',
            slot: markerToContextSlot(prompt),
            sourceIndex: index,
            sourceOrderItem: orderItem ? clone(orderItem) : null,
        }, blockIndex);
    });
    const lorebookMarkers = blocks.filter(block =>
        block.slot === PROMPT_CONTEXT_SLOT.LOREBOOK &&
        (block.identifier === 'worldInfoBefore' || block.identifier === 'worldInfoAfter'),
    );
    const activeLorebookMarker = lorebookMarkers.find(block => block.enabled) || lorebookMarkers[0];
    lorebookMarkers.forEach(block => {
        if (block !== activeLorebookMarker) block.slot = PROMPT_CONTEXT_SLOT.NONE;
    });

    const extensionBlocks = sourceDocument.extensions?.imageHelperV46?.contextBlocks;
    if (Array.isArray(extensionBlocks)) {
        extensionBlocks.forEach(block => blocks.push(createPromptBlock(block, blocks.length)));
    }

    if (!blocks.some(block => block.slot === PROMPT_CONTEXT_SLOT.LATEST_SCENE)) {
        blocks.push(createPromptBlock({
            id: 'ih46-latest-scene',
            name: 'Cảnh mới nhất',
            role: 'user',
            enabled: true,
            slot: PROMPT_CONTEXT_SLOT.LATEST_SCENE,
            sourceIndex: null,
        }, blocks.length));
    }

    return normalizePromptPreset({
        name: options.name || sourceDocument.name || 'Preset SillyTavern đã nhập',
        sourceFormat: 'sillytavern-openai',
        sourceDocument,
        sourceOrderIndex,
        blocks,
    });
}

export function exportSillyTavernPromptPreset(value) {
    const preset = normalizePromptPreset(value);
    const document = preset.sourceDocument
        ? clone(preset.sourceDocument)
        : { prompts: [], prompt_order: [{ character_id: 100001, order: [] }] };
    if (!Array.isArray(document.prompts)) document.prompts = [];

    const documentBlocks = preset.blocks.filter(block =>
        Number.isInteger(block.sourceIndex) || block.slot === PROMPT_CONTEXT_SLOT.NONE,
    );
    for (const block of documentBlocks) {
        if (!Number.isInteger(block.sourceIndex)) {
            block.sourceIndex = document.prompts.length;
            document.prompts.push({
                identifier: block.identifier || block.id,
                name: block.name,
                role: block.role,
                content: block.content,
                system_prompt: false,
            });
        }
        const current = document.prompts[block.sourceIndex];
        if (!current || typeof current !== 'object') continue;
        current.identifier = block.identifier || block.id;
        current.name = block.name;
        current.role = block.role;
        current.content = block.content;
        if (typeof current.enabled === 'boolean') current.enabled = block.enabled;
    }

    if (!Array.isArray(document.prompt_order)) document.prompt_order = [];
    let orderIndex = Number.isInteger(preset.sourceOrderIndex)
        ? preset.sourceOrderIndex
        : choosePromptOrderIndex(document.prompt_order);
    if (orderIndex === null) {
        document.prompt_order.push({ character_id: 100001, order: [] });
        orderIndex = document.prompt_order.length - 1;
    }
    const group = document.prompt_order[orderIndex];
    if (!group || typeof group !== 'object') {
        document.prompt_order[orderIndex] = { character_id: 100001, order: [] };
    }
    const targetGroup = document.prompt_order[orderIndex];
    const previousItems = new Map(
        (Array.isArray(targetGroup.order) ? targetGroup.order : [])
            .map(item => [String(item?.identifier ?? ''), item]),
    );
    targetGroup.order = documentBlocks.map(block => ({
        ...clone(previousItems.get(block.identifier || block.id) || block.sourceOrderItem || {}),
        identifier: block.identifier || block.id,
        enabled: block.enabled,
    }));
    const dynamicBlocks = preset.blocks.filter(block =>
        !Number.isInteger(block.sourceIndex) && block.slot !== PROMPT_CONTEXT_SLOT.NONE,
    );
    if (dynamicBlocks.length) {
        if (!document.extensions || typeof document.extensions !== 'object' || Array.isArray(document.extensions)) {
            document.extensions = {};
        }
        const existing = document.extensions.imageHelperV46;
        document.extensions.imageHelperV46 = {
            ...(existing && typeof existing === 'object' ? existing : {}),
            presetName: preset.name,
            contextBlocks: dynamicBlocks.map(block => clone(block)),
        };
    }
    return document;
}

/**
 * Export using the same vendor document shape that was imported.
 * @param {object} value
 * @returns {object}
 */
export function exportPromptPresetDocument(value) {
    const preset = normalizePromptPreset(value);
    if (preset.sourceFormat === CHATU8_SOURCE_FORMAT) {
        return exportChatu8PromptPreset(preset);
    }
    return exportSillyTavernPromptPreset(preset);
}

const CHARACTER_MEMORY_MACRO_PATTERNS = [
    '{{character_memory}}',
    '{{character_memory_json}}',
    '{{character_memory_revision}}',
    '{{character_identity}}',
    '{{character_appearance}}',
    '{{character_prompt_anchors}}',
    '{{character_negative_anchors}}',
    '{{角色记忆}}',
    '{{角色描述}}',
    '{{角色身份}}',
    '{{角色外观}}',
    '{{角色正向锚点}}',
    '{{角色负向锚点}}',
    '{{getvar::角色记忆}}',
    '{@getvar::角色记忆@}',
    '{{getvar::character_memory}}',
    '{@getvar::character_memory@}',
    '{{角色启用列表}}',
];

const UNSUPPORTED_MACRO_PATTERNS = [
    '{{通用角色启用列表}}',
    '{{通用服装启用列表}}',
];

const VISUAL_CONTINUITY_MACRO_PATTERNS = [
    '{{image_continuity}}',
    '{{visual_continuity}}',
    '{{trạng_thái_ảnh}}',
    '{{图像连续性}}',
    '{{上次图像状态}}',
];

export function compilePromptAuthoringMessages({
    chat,
    currentMesId,
    latestMessage,
    lorebookContext = '',
    characterMemoryContext = null,
    promptSettings = {},
}) {
    if (promptSettings.authoringMode !== PROMPT_AUTHORING_MODE.PRESET) {
        return compileGeneralPromptMessages({
            chat,
            currentMesId,
            latestMessage,
            lorebookContext,
            characterMemoryContext,
            promptSettings,
        });
    }

    const preset = createPromptPresetLibrary(promptSettings).activePreset;
    const history = buildHistory(chat, currentMesId, promptSettings);
    const visualContinuity = buildVisualContinuityContext({ chat, currentMesId });
    const messages = [];
    const warnings = [];

    let presetHasCharacterMacro = false;
    let presetHasVisualContinuityMacro = false;
    for (const block of preset.blocks) {
        if (!block.enabled) continue;
        if (!matchesChatu8Trigger(block, latestMessage, history)) continue;
        // A CHAT_HISTORY block discards its own content and inserts history.
        // Macros written there therefore cannot consume Character Memory and
        // must not suppress the automatic fallback message.
        if (block.slot === PROMPT_CONTEXT_SLOT.CHAT_HISTORY) continue;
        const content = String(block.content || '');
        for (const macro of CHARACTER_MEMORY_MACRO_PATTERNS) {
            if (content.includes(macro)) {
                presetHasCharacterMacro = true;
                if (!characterMemoryContext?.available) {
                    const msg = `Macro nhân vật "${macro}" chưa có dữ liệu đã duyệt.`;
                    if (!warnings.includes(msg)) warnings.push(msg);
                }
            }
        }
        for (const macro of VISUAL_CONTINUITY_MACRO_PATTERNS) {
            if (content.includes(macro)) presetHasVisualContinuityMacro = true;
        }
        for (const macro of UNSUPPORTED_MACRO_PATTERNS) {
            if (content.includes(macro)) {
                const msg = `Macro "${macro}" chưa có nguồn dữ liệu.`;
                if (!warnings.includes(msg)) warnings.push(msg);
            }
        }
    }

    if (!presetHasCharacterMacro && characterMemoryContext?.available && characterMemoryContext.text) {
        messages.push({
            role: 'system',
            content: characterMemoryContext.text,
        });
    }
    if (!presetHasVisualContinuityMacro && visualContinuity) {
        messages.push({
            role: 'system',
            content: visualContinuity,
        });
    }

    for (const block of preset.blocks) {
        if (!block.enabled) continue;
        if (!matchesChatu8Trigger(block, latestMessage, history)) continue;
        const blockContent = renderVisualContinuityVariables(
            renderCharacterMemoryVariables(
                block.content,
                characterMemoryContext,
            ),
            visualContinuity,
        );
        if (block.slot === PROMPT_CONTEXT_SLOT.CHAT_HISTORY) {
            messages.push(...history);
            continue;
        }
        if (block.slot === PROMPT_CONTEXT_SLOT.LOREBOOK) {
            const content = renderLorebookSlot(blockContent, lorebookContext);
            if (content) messages.push({ role: block.role, content });
            continue;
        }
        if (block.slot === PROMPT_CONTEXT_SLOT.LATEST_SCENE) {
            const content = renderLatestSceneSlot(
                blockContent,
                latestMessage,
                promptSettings.outputContract || 'json-insertions',
            );
            if (content) messages.push({ role: block.role, content });
            continue;
        }
        if (blockContent.trim()) {
            messages.push({
                role: block.role,
                content: renderKnownContextVariables(blockContent, {
                    history,
                    latestMessage,
                    lorebookContext,
                    targetImageCount: promptSettings.targetImageCount,
                    viewpointRequirement: promptSettings.viewpointRequirement,
                    additionalRequirement: promptSettings.additionalRequirement,
                    visualContinuity,
                }),
            });
        }
    }
    const result = preset.sourceFormat === CHATU8_SOURCE_FORMAT
        ? mergeAdjacentMessages(messages)
        : messages;
    result.warnings = warnings;
    return result;
}

export function numberLatestParagraphs(source) {
    const paragraphs = findStoryParagraphSpans(source).map(paragraph => paragraph.text);
    return paragraphs.map((paragraph, index) => `[P${index + 1}] ${paragraph}`).join('\n\n');
}

function compileGeneralPromptMessages({
    chat,
    currentMesId,
    latestMessage,
    lorebookContext,
    characterMemoryContext,
    promptSettings,
}) {
    const messages = [];
    const warnings = [];
    const enginePrompt = String(promptSettings.enginePrompt || '');
    const visualContinuity = buildVisualContinuityContext({ chat, currentMesId });

    let hasCharacterMacro = false;
    let hasVisualContinuityMacro = false;
    for (const macro of CHARACTER_MEMORY_MACRO_PATTERNS) {
        if (enginePrompt.includes(macro)) {
            hasCharacterMacro = true;
            if (!characterMemoryContext?.available) {
                const msg = `Macro nhân vật "${macro}" chưa có dữ liệu đã duyệt.`;
                if (!warnings.includes(msg)) warnings.push(msg);
            }
        }
    }
    for (const macro of VISUAL_CONTINUITY_MACRO_PATTERNS) {
        if (enginePrompt.includes(macro)) hasVisualContinuityMacro = true;
    }
    for (const macro of UNSUPPORTED_MACRO_PATTERNS) {
        if (enginePrompt.includes(macro)) {
            const msg = `Macro "${macro}" chưa có nguồn dữ liệu.`;
            if (!warnings.includes(msg)) warnings.push(msg);
        }
    }

    if (enginePrompt.trim()) {
        messages.push({
            role: 'system',
            content: renderVisualContinuityVariables(
                renderCharacterMemoryVariables(
                    enginePrompt,
                    characterMemoryContext,
                ),
                visualContinuity,
            ).trim(),
        });
    }

    if (!hasCharacterMacro && characterMemoryContext?.available && characterMemoryContext.text) {
        messages.push({
            role: 'system',
            content: characterMemoryContext.text,
        });
    }
    if (!hasVisualContinuityMacro && visualContinuity) {
        messages.push({
            role: 'system',
            content: visualContinuity,
        });
    }

    const lorebookMessage = renderLorebookSlot('', lorebookContext);
    if (lorebookMessage) messages.push({ role: 'system', content: lorebookMessage });
    messages.push(...buildHistory(chat, currentMesId, promptSettings));
    messages.push({
        role: 'user',
        content: buildLatestSceneInstruction(
            latestMessage,
            promptSettings.outputContract || 'json-insertions',
        ),
    });
    messages.warnings = warnings;
    return messages;
}

function buildHistory(chat, currentMesId, promptSettings) {
    const historyCount = normalizeHistoryCount(promptSettings.historyCount);
    const currentIndex = normalizeCurrentIndex(currentMesId, chat);
    const historyStart = Math.max(0, currentIndex - historyCount);
    return (Array.isArray(chat) ? chat.slice(historyStart, currentIndex) : [])
        .map(message => ({
            role: message?.is_user ? 'user' : (message?.is_system ? 'system' : 'assistant'),
            content: stripGeneratedBlocks(String(message?.mes || ''), {
                startTag: promptSettings.startTag,
                endTag: promptSettings.endTag,
            }).trim(),
        }))
        .filter(message => message.content);
}

function renderLorebookSlot(template, lorebookContext) {
    const context = String(lorebookContext || '').trim();
    if (!context) return '';
    const defaultMessage = [
        'Context Lorebook đã được Image Helper phân giải ở chế độ chỉ đọc.',
        'Dùng dữ kiện này làm tham chiếu, không lặp lại nguyên văn nếu không cần.',
        context,
    ].join('\n\n');
    const source = String(template || '').trim();
    if (!source) return defaultMessage;
    if (source.includes('{{lorebook}}')) return source.replaceAll('{{lorebook}}', context).trim();
    return `${source}\n\n${context}`.trim();
}

function renderLatestSceneSlot(template, latestMessage, contract) {
    const source = String(template || '').trim();
    const scene = String(latestMessage || '').trim();
    const numbered = numberLatestParagraphs(scene);
    if (!source) return buildLatestSceneInstruction(scene, contract);
    return source
        .replaceAll('{{latest_scene_numbered}}', numbered)
        .replaceAll('{{latest_scene}}', scene)
        .trim();
}

function importChatu8PromptPreset(sourceDocument, profile, options) {
    const entries = Array.isArray(profile.entries) ? profile.entries : [];
    const blocks = entries.map((entry, index) => createPromptBlock({
        ...clone(entry),
        id: entry?.id || `entry-${index + 1}`,
        name: entry?.name || `Entry ${index + 1}`,
        role: entry?.role,
        enabled: entry?.enabled !== false,
        content: entry?.content || '',
        sourceIndex: index,
    }, index));
    return normalizePromptPreset({
        id: createImportedPresetId(options.name),
        name: options.name,
        sourceFormat: CHATU8_SOURCE_FORMAT,
        sourceDocument: clone(sourceDocument),
        sourceProfileName: options.direct ? null : options.name,
        sourceFileName: options.sourceFileName || '',
        blocks,
    });
}

function exportChatu8PromptPreset(preset) {
    const document = preset.sourceDocument ? clone(preset.sourceDocument) : {};
    let profile;
    if (preset.sourceProfileName) {
        const existing = document[preset.sourceProfileName];
        profile = existing && typeof existing === 'object' && !Array.isArray(existing)
            ? existing
            : {};
        document[preset.sourceProfileName] = profile;
    } else {
        profile = document;
    }
    const previousEntries = Array.isArray(profile.entries) ? profile.entries : [];
    profile.entries = preset.blocks.map((block, index) => {
        const sourceIndex = Number.isInteger(block.sourceIndex) ? block.sourceIndex : index;
        const previous = previousEntries[sourceIndex];
        return {
            ...(previous && typeof previous === 'object' ? previous : {}),
            id: block.id,
            name: block.name,
            role: block.role,
            content: block.content,
            enabled: block.enabled,
            triggerMode: block.triggerMode === CHATU8_TRIGGER_MODE.TRIGGER
                ? CHATU8_TRIGGER_MODE.TRIGGER
                : CHATU8_TRIGGER_MODE.ALWAYS,
            triggerWords: String(block.triggerWords || ''),
            andTriggerWords: String(block.andTriggerWords || ''),
        };
    });
    return document;
}

function matchesChatu8Trigger(block, latestMessage, history) {
    if (block.triggerMode !== CHATU8_TRIGGER_MODE.TRIGGER) return true;
    const lastUser = [...history].reverse().find(message => message.role === 'user')?.content || '';
    const triggerText = `${String(latestMessage || '')}\n${lastUser}`;
    if (!containsAnyTriggerWord(block.triggerWords, triggerText)) return false;
    if (String(block.andTriggerWords || '').trim()
        && !containsAnyTriggerWord(block.andTriggerWords, triggerText)) return false;
    return true;
}

function containsAnyTriggerWord(words, text) {
    const source = String(text || '');
    return String(words || '')
        .split(',')
        .map(word => word.trim())
        .filter(Boolean)
        .some(word => source.includes(word));
}

function renderKnownContextVariables(content, {
    history,
    latestMessage,
    lorebookContext,
    targetImageCount,
    viewpointRequirement,
    additionalRequirement,
    visualContinuity,
}) {
    const latestUser = [...history].reverse().find(message => message.role === 'user')?.content || '';
    const historyText = history
        .map(message => message.content)
        .join('\n\n');
    const resolvedImageCount = normalizeTargetImageCount(targetImageCount);
    const viewpoint = String(viewpointRequirement || '').trim();
    const additional = String(additionalRequirement || '').trim();
    const userRequirement = [
        latestUser,
        viewpoint ? `Góc nhìn: ${viewpoint}` : '',
        additional ? `Yêu cầu phụ: ${additional}` : '',
    ].filter(Boolean).join('\n');
    return String(content || '')
        .replaceAll('{{正文}}', String(latestMessage || ''))
        .replaceAll('{{上下文}}', historyText)
        .replaceAll('{{世界书触发}}', String(lorebookContext || ''))
        .replaceAll('{{用户需求}}', userRequirement)
        .replaceAll('{{getvar::用户需求}}', userRequirement)
        .replaceAll('{@getvar::用户需求@}', userRequirement)
        .replaceAll('{{视角}}', viewpoint)
        .replaceAll('{{getvar::视角}}', viewpoint)
        .replaceAll('{@getvar::视角@}', viewpoint)
        .replaceAll('{{角色启用列表}}', '')
        .replaceAll('{{通用角色启用列表}}', '')
        .replaceAll('{{通用服装启用列表}}', '')
        .replaceAll('{{image_continuity}}', String(visualContinuity || ''))
        .replaceAll('{{visual_continuity}}', String(visualContinuity || ''))
        .replaceAll('{{trạng_thái_ảnh}}', String(visualContinuity || ''))
        .replaceAll('{{图像连续性}}', String(visualContinuity || ''))
        .replaceAll('{{上次图像状态}}', String(visualContinuity || ''))
        .replaceAll('{@getvar::生图数量@}', String(resolvedImageCount))
        .replaceAll('{{getvar::生图数量}}', String(resolvedImageCount))
        .replaceAll('{{生图数量}}', String(resolvedImageCount))
        .trim();
}

function renderVisualContinuityVariables(content, visualContinuity) {
    let rendered = String(content || '');
    for (const macro of VISUAL_CONTINUITY_MACRO_PATTERNS) {
        rendered = rendered.replaceAll(macro, String(visualContinuity || ''));
    }
    return rendered;
}

function renderCharacterMemoryVariables(content, characterMemoryContext) {
    let rendered = String(content || '');
    const variables = createCharacterMemoryVariables(characterMemoryContext);
    for (const [macro, value] of Object.entries(variables)) {
        rendered = rendered.replaceAll(macro, value);
    }
    return rendered;
}

function inferResponseDialect(sourceFormat, blocks) {
    if (sourceFormat !== CHATU8_SOURCE_FORMAT) return '';
    const combined = blocks.map(block => block.content).join('\n');
    return /<images\b[\s\S]*?<prompts\b/i.test(combined) || /image###[\s\S]*?###/i.test(combined)
        ? CHATU8_RESPONSE_DIALECT
        : '';
}

function normalizeTargetImageCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 1;
    return Math.max(1, Math.min(8, Math.round(number)));
}

function mergeAdjacentMessages(messages) {
    const merged = [];
    for (const message of messages) {
        if (!message.content) continue;
        const previous = merged.at(-1);
        if (previous?.role === message.role) {
            previous.content = `${previous.content}\n\n${message.content}`;
        } else {
            merged.push({ ...message });
        }
    }
    return merged;
}

function createImportedPresetId(name) {
    const slug = String(name || 'preset')
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'preset';
    return `preset-${slug}-${Date.now().toString(36)}`;
}

function buildLatestSceneInstruction(latestMessage, contract) {
    const numbered = numberLatestParagraphs(latestMessage);
    if (contract === 'raw-prompt') {
        return [
            'Tạo prompt hình ảnh cho cảnh mới nhất bên dưới.',
            'Chỉ trả về prompt cuối cùng, không giải thích.',
            '',
            numbered,
        ].join('\n');
    }
    return [
        'Chỉ phân tích phần cốt truyện mới nhất bên dưới.',
        'Trả về JSON hợp lệ theo dạng:',
        '{"insertions":[{"after_paragraph":1,"prompt":"nội dung prompt ảnh nguyên văn"}]}',
        'after_paragraph phải khớp số [P1], [P2]... và phải có ít nhất một insertion.',
        'Không tự thêm nhãn Positive hoặc Negative; hình thức prompt do system prompt quyết định.',
        '',
        numbered,
    ].join('\n');
}

function markerToContextSlot(prompt) {
    const identifier = String(prompt?.identifier || '');
    if (identifier === 'chatHistory') return PROMPT_CONTEXT_SLOT.CHAT_HISTORY;
    if (identifier === 'worldInfoBefore' || identifier === 'worldInfoAfter') {
        return PROMPT_CONTEXT_SLOT.LOREBOOK;
    }
    return PROMPT_CONTEXT_SLOT.NONE;
}

function choosePromptOrderIndex(groups) {
    if (!Array.isArray(groups) || !groups.length) return null;
    let selected = null;
    let largest = -1;
    groups.forEach((group, index) => {
        const count = Array.isArray(group?.order) ? group.order.length : -1;
        if (count >= largest) {
            largest = count;
            selected = count >= 0 ? index : selected;
        }
    });
    return selected;
}

function resolvePromptIdentifier(prompt, index) {
    return String(prompt?.identifier ?? prompt?.id ?? `prompt-${index + 1}`);
}

function normalizeRole(value) {
    const role = String(value || '').toLowerCase();
    return VALID_ROLES.has(role) ? role : 'system';
}

function stripGeneratedBlocks(source, options = {}) {
    const startTag = options.startTag || DEFAULT_START_TAG;
    const endTag = options.endTag || DEFAULT_END_TAG;
    let output = source;
    let cursor = 0;
    while (cursor < output.length) {
        const start = output.indexOf(startTag, cursor);
        if (start === -1) break;
        const end = output.indexOf(endTag, start + startTag.length);
        if (end === -1) break;
        output = `${output.slice(0, start)}${output.slice(end + endTag.length)}`;
        cursor = start;
    }
    return output;
}

function normalizeHistoryCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 1) return DEFAULT_HISTORY_COUNT;
    return Math.min(Math.round(number), 100);
}

function normalizeCurrentIndex(currentMesId, chat) {
    const length = Array.isArray(chat) ? chat.length : 0;
    const number = Number(currentMesId);
    if (!Number.isInteger(number) || number < 0) return length;
    return Math.min(number, length);
}

function clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
}
