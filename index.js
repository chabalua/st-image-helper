/**
 * Image Helper v46 — Main Extension Entrypoint
 * Native SillyTavern third-party extension.
 *
 * Lifecycle:
 * 1. Module loaded by SillyTavern extension system (ESM <script type="module">)
 * 2. jQuery(init) waits for DOM ready
 * 3. init() gets SillyTavern context, initializes store, wires events
 * 4. Event handlers manage character changes, chat switches, generation triggers
 * 5. dispose() cleans up everything on extension disable
 */

import { EXT_DISPLAY_NAME, EXT_VERSION, EVENTS, GEN_STATE } from './lib/constants.js';
import { initStore, getSettings, updateSettings, replaceWorkflowRegistry } from './lib/store.js';
import * as eventBus from './lib/events.js';
import { generationSettingsToParams } from './lib/workflow-service.js';
import { composeGenerationPrompts } from './lib/generation-prompt-composer.js';
import {
    createGenerationEventPayload,
    createGenerationJobId,
    resolveCurrentChatId,
    targetsCurrentGeneration,
} from './lib/generation-events.js';
import {
    GenerationJobConflictError,
    GenerationJobManager,
} from './lib/generation-job-manager.js';
import {
    captureMessageOwnership,
    requireOwnedMessage,
    serializeMessageOwnership,
    StaleMessageOwnershipError,
} from './lib/message-ownership.js';
import {
    persistOwnedGeneration,
    removeOwnedGeneration,
} from './lib/chat-persistence.js';
import { parseImgGenBlocks } from './lib/img-gen-parser.js';
import { SequentialGenerationQueue } from './lib/sequential-generation-queue.js';
import { IndependentPromptEngine } from './lib/independent-prompt-engine.js';
import {
    CHATU8_RESPONSE_DIALECT,
    CHATU8_SOURCE_FORMAT,
    PROMPT_AUTHORING_MODE,
    createPromptPresetLibrary,
} from './lib/prompt-authoring.js';
import { StreamingImgGenDetector } from './lib/streaming-img-gen-detector.js';
import { getSharedComfyUIConnectionSession } from './lib/comfyui-connection-session.js';
import { insertImgGenParagraphs } from './lib/paragraph-insertion.js';
import {
    getGenerationBindingId,
    getGenerationBindings,
    removeGenerationBindingById,
    removeGenerationBindingsByBlockIds,
    upsertGenerationBinding,
} from './lib/chat-image-bindings.js';
import {
    findImgGenBlock,
    removeAllImgGenBlocks,
    removeImgGenBlock,
    replaceImgGenBlockPrompt,
} from './lib/prompt-block-mutations.js';
import {
    applyMessageMediaMigration,
    getGenerationImageUrls,
    MediaRepository,
    prepareMessageMediaMigration,
} from './lib/media-repository.js';
import {
    clearGenerationImages,
    normalizeGalleryIndex,
    removeGenerationImageAt,
    setGenerationActiveImageIndex,
} from './lib/inline-gallery-state.js';

// UI imports - these will be available after UI agent completes
let createSettingsUI, setupMessageObserver, cleanupPanels, refreshMessagePanels;

// Service imports - available after service agents complete
let ComfyUIClient, GenerationService, injectComfyRequestHeaders;

// State
let _context = null;
let _comfyClient = null;
let _generationService = null;
let _jobManager = null;
let _blockQueue = null;
let _promptEngine = null;
let _mediaRepository = null;
let _streamDetector = null;
let _activeStream = null;
let _streamSequence = 0;
const _jobOwnerships = new Map();
const _jobPersistenceChains = new Map();
const _independentInsertionRuns = new Map();
const _manualPromptRuns = new Map();
const _mediaMigrationRuns = new Map();
const _galleryStateSaves = new Map();
let _stEventHandlers = [];  // Track ST event subscriptions for cleanup
let _messageObserver = null;
let _disposed = false;
let _initialized = false;
let _settingsButton = null;

/**
 * Extension initialization.
 * Called when the module is loaded by SillyTavern.
 */
async function init() {
    if (_initialized) return;
    _initialized = true;

    try {
        console.log(`[ih46] Initializing ${EXT_DISPLAY_NAME} v${EXT_VERSION}...`);

        // Get SillyTavern context
        const { getContext } = await import('../../../extensions.js');
        _context = getContext();

        if (!_context) {
            console.error('[ih46] Failed to get SillyTavern context');
            return;
        }

        // Initialize settings store
        initStore(_context);
        const connectionSession = getSharedComfyUIConnectionSession();
        connectionSession.syncSettings(getSettings());
        eventBus.on(EVENTS.SETTINGS_CHANGED, settings => {
            connectionSession.syncSettings(settings);
        });
        console.log('[ih46] Settings store initialized');

        // Dynamically import modules (they may not all exist yet during development)
        await loadModules();

        // Initialize persistent SillyTavern media storage and migrate the
        // currently loaded chat before panels restore legacy data URLs.
        initMediaRepository();
        try {
            await migrateCurrentChatMedia();
        } catch (error) {
            console.warn('[ih46] Media migration skipped:', error.message);
        }

        // Initialize ComfyUI client
        initComfyClient();

        // Initialize generation lifecycle manager
        initJobManager();
        initStreamingDetector();

        // Wire SillyTavern events
        wireSTEvents();

        // Add settings button to extensions menu
        addSettingsButton();

        // Setup inline image panel observer
        if (setupMessageObserver) {
            _messageObserver = setupMessageObserver(_context, {
                onCreatePrompt: handleManualPromptRequest,
                onCancelPrompt: cancelManualPromptRequest,
                onGenerate: handlePanelGenerate,
                onEditPrompt: handlePanelEditPrompt,
                onCopyPrompt: handlePanelCopyPrompt,
                onActiveImageChange: handlePanelActiveImageChange,
                onDeleteActiveImage: handlePanelDeleteActiveImage,
                onDeleteAllImages: handlePanelDeleteAllImages,
                onDeleteBlock: handlePanelDeleteBlock,
                getRawPrompt: getPanelRawPrompt,
                getImgGenTags: () => ({
                    startTag: getSettings().automation?.triggerTag || '[IMG_GEN]',
                    endTag: getSettings().automation?.endTag || '[/IMG_GEN]',
                }),
            });
        }

        console.log(`[ih46] ${EXT_DISPLAY_NAME} v${EXT_VERSION} initialized successfully`);

    } catch (err) {
        console.error('[ih46] Initialization failed:', err);
    }
}

function initMediaRepository() {
    _mediaRepository = new MediaRepository({
        getRequestHeaders: () => (
            typeof _context?.getRequestHeaders === 'function'
                ? _context.getRequestHeaders()
                : { 'Content-Type': 'application/json' }
        ),
    });
}

async function migrateCurrentChatMedia() {
    if (!_context?.chat || typeof _context.saveChat !== 'function') {
        return { changed: false, migratedMessages: 0 };
    }
    if (!_mediaRepository) initMediaRepository();

    let chatId;
    try {
        chatId = resolveCurrentChatId(_context);
    } catch {
        return { changed: false, migratedMessages: 0, reason: 'no-active-chat' };
    }
    if (_mediaMigrationRuns.has(chatId)) return _mediaMigrationRuns.get(chatId);

    const operation = (async () => {
        const prepared = [];
        for (let mesId = 0; mesId < _context.chat.length; mesId += 1) {
            const message = _context.chat[mesId];
            if (getGenerationBindings(message).length === 0) continue;
            const ownership = captureMessageOwnership(_context, mesId);
            const migration = await prepareMessageMediaMigration(
                message,
                _mediaRepository,
                {
                    folder: 'Image Helper v46',
                },
            );
            if (migration.changed) prepared.push({ ownership, migration });
        }
        if (prepared.length === 0) {
            return { changed: false, migratedMessages: 0 };
        }

        for (const item of prepared) requireOwnedMessage(item.ownership, _context);
        const snapshots = prepared.map(({ ownership }) => ({
            message: ownership.messageRef,
            hadGeneration: Object.prototype.hasOwnProperty.call(
                ownership.messageRef.extra,
                'ih46_generation',
            ),
            generation: ownership.messageRef.extra.ih46_generation,
            hadGenerations: Object.prototype.hasOwnProperty.call(
                ownership.messageRef.extra,
                'ih46_generations',
            ),
            generations: ownership.messageRef.extra.ih46_generations,
        }));

        for (const { ownership, migration } of prepared) {
            applyMessageMediaMigration(ownership.messageRef, migration);
        }
        try {
            if (resolveCurrentChatId(_context) !== chatId) {
                throw new StaleMessageOwnershipError('Chat changed during media migration');
            }
            await _context.saveChat();
            for (const item of prepared) requireOwnedMessage(item.ownership, _context);
        } catch (error) {
            for (const snapshot of snapshots) restoreMediaMetadata(snapshot);
            throw error;
        }

        console.log(`[ih46] Migrated media metadata for ${prepared.length} message(s)`);
        return { changed: true, migratedMessages: prepared.length };
    })().finally(() => {
        _mediaMigrationRuns.delete(chatId);
    });

    _mediaMigrationRuns.set(chatId, operation);
    return operation;
}

function restoreMediaMetadata(snapshot) {
    if (snapshot.hadGeneration) {
        snapshot.message.extra.ih46_generation = snapshot.generation;
    } else {
        delete snapshot.message.extra.ih46_generation;
    }
    if (snapshot.hadGenerations) {
        snapshot.message.extra.ih46_generations = snapshot.generations;
    } else {
        delete snapshot.message.extra.ih46_generations;
    }
}

/**
 * Dynamically import optional modules.
 * Gracefully handles missing modules during development.
 */
async function loadModules() {
    // UI modules
    try {
        const uiMod = await import('./ui/app-shell.js');
        createSettingsUI = uiMod.createSettingsUI;
    } catch (e) {
        console.warn('[ih46] UI module not yet available:', e.message);
    }

    try {
        const panelMod = await import('./ui/components/inline-image-panel.js');
        setupMessageObserver = panelMod.setupMessageObserver;
        cleanupPanels = panelMod.cleanupPanels;
        refreshMessagePanels = panelMod.refreshMessagePanels;
    } catch (e) {
        console.warn('[ih46] Inline panel module not yet available:', e.message);
    }

    // ComfyUI client
    try {
        const comfyMod = await import('./lib/comfyui-client.js');
        ComfyUIClient = comfyMod.ComfyUIClient;
        injectComfyRequestHeaders = comfyMod.injectGetRequestHeaders;
    } catch (e) {
        console.warn('[ih46] ComfyUI client module not yet available:', e.message);
    }

    // Generation service
    try {
        const genMod = await import('./lib/generation-service.js');
        GenerationService = genMod.GenerationService;
    } catch (e) {
        console.warn('[ih46] Generation service module not yet available:', e.message);
    }
}

/**
 * Initialize the ComfyUI client from settings.
 */
function initComfyClient() {
    if (!ComfyUIClient) return;

    try {
        if (injectComfyRequestHeaders && typeof _context?.getRequestHeaders === 'function') {
            injectComfyRequestHeaders(() => _context.getRequestHeaders());
        }
        _comfyClient = new ComfyUIClient('/api/sd/comfy');
        console.log('[ih46] ComfyUI client initialized');
    } catch (err) {
        console.error('[ih46] Failed to initialize ComfyUI client:', err);
    }
}

/**
 * Initialize the generation job lifecycle manager.
 */
function initJobManager() {
    _jobManager = new GenerationJobManager({
        onStateChange: (payload) => {
            eventBus.emit(
                EVENTS.GENERATION_STATE_CHANGED,
                createGenerationEventPayload(payload),
            );
        },
    });
    _blockQueue?.dispose('Generation queue reinitialized');
    _blockQueue = new SequentialGenerationQueue({
        worker: (task, signal) => triggerGeneration(task.mesId, task.block, signal, {
            sourcePolicy: task.sourcePolicy,
            bindingId: task.bindingId,
            afterParagraph: task.afterParagraph,
            insertionIndex: task.insertionIndex,
        }),
        onStateChange: payload => {
            eventBus.emit(EVENTS.GENERATION_QUEUE_CHANGED, payload);
        },
        getDelayMs: () => getSettings()?.automation?.queueDelay ?? 1000,
    });
}

function initStreamingDetector() {
    _streamDetector?.dispose();
    _streamDetector = new StreamingImgGenDetector({
        getDebounceMs: () => getSettings()?.automation?.streamingDebounceMs ?? 350,
        onBlocksReady: handleStreamingBlocksReady,
    });
}

function runGeneration(mesId) {
    void triggerGeneration(mesId).catch((error) => {
        console.error(`[ih46] Unhandled generation error for message ${mesId}:`, error);
    });
}

function queueMessageBlocks(mesId, options = {}) {
    if (!_blockQueue) initJobManager();

    const sourcePolicy = options.sourcePolicy === 'append-only' ? 'append-only' : 'exact';
    const ownership = captureMessageOwnership(_context, mesId, { sourcePolicy });
    const settings = getSettings();
    const parsed = parseImgGenBlocks(ownership.sourceText, {
        startTag: settings.automation?.triggerTag || '[IMG_GEN]',
        endTag: settings.automation?.endTag || '[/IMG_GEN]',
    });

    let queuedCount = 0;
    const expectedBlockIds = options.expectedBlockIds
        ? new Set(options.expectedBlockIds.map(String))
        : null;
    const insertionMap = ownership.messageRef.extra?.ih46_insertion_map || {};
    for (const block of parsed.blocks) {
        if (!block.shouldGenerate) continue;
        if (expectedBlockIds && !expectedBlockIds.has(String(block.blockId))) continue;
        const taskId = [
            ownership.chatId,
            ownership.mesId,
            ownership.swipeId,
            block.blockId,
        ].join(':');
        if (options.force === true) {
            _blockQueue.clearWhere(task => task.id === taskId, 'Retrying generation');
        }
        const insertion = insertionMap[block.blockId] || {};
        const before = _blockQueue.snapshot().length;
        _blockQueue.enqueue({
            id: taskId,
            chatId: ownership.chatId,
            mesId: ownership.mesId,
            swipeId: ownership.swipeId,
            messageKey: ownership.messageKey,
            blockId: block.blockId,
            blockIndex: block.index,
            block,
            sourcePolicy,
            bindingId: block.blockId,
            afterParagraph: insertion.afterParagraph ?? null,
            insertionIndex: insertion.insertionIndex ?? null,
        });
        if (_blockQueue.snapshot().length > before) queuedCount += 1;
    }

    if (queuedCount > 0) {
        void _blockQueue.drain().catch(error => {
            console.error('[ih46] Sequential IMG_GEN queue failed:', error);
        });
    }

    return {
        queuedCount,
        blockCount: parsed.blocks.length,
        pendingBlock: parsed.pendingBlock,
        diagnostics: parsed.diagnostics,
    };
}

async function processIndependentInsertions(mesId) {
    const settings = getSettings();
    if (
        !settings.automation?.enabled
        || !settings.promptInjection?.enabled
        || !settings.llm?.enabled
    ) {
        return null;
    }

    const ownership = captureMessageOwnership(_context, mesId);
    const runKey = [
        ownership.chatId,
        ownership.mesId,
        ownership.swipeId,
        ownership.sourceText,
    ].join('\u0000');
    if (_independentInsertionRuns.has(runKey)) {
        return _independentInsertionRuns.get(runKey);
    }

    const operation = (async () => {
        const prepared = await compileIndependentInsertions(ownership, settings);
        const result = await applyIndependentInsertions(prepared, prepared.insertions, {
            queue: true,
        });
        console.log(
            `[ih46] Independent LLM inserted and queued ${result.queuedCount}/${result.insertions.length} paragraph image(s) for message ${ownership.mesId}`,
        );
        return result;
    })().finally(() => {
        _independentInsertionRuns.delete(runKey);
    });

    _independentInsertionRuns.set(runKey, operation);
    return operation;
}

async function compileIndependentInsertions(ownership, settings, signal, options = {}) {
    if (!settings.promptInjection?.enabled) {
        throw new Error('Hãy bật Prompt Engine độc lập trước khi tạo prompt ảnh.');
    }
    if (!settings.llm?.enabled) {
        throw new Error('Hãy bật và cấu hình LLM API trước khi tạo prompt ảnh.');
    }
    if (!_promptEngine) _promptEngine = new IndependentPromptEngine();
    const sourceText = options.sourceText ?? ownership.sourceText;
    const compilation = await _promptEngine.compile({
        settings,
        chat: _context?.chat || [],
        currentMesId: ownership.mesId,
        fallbackText: sourceText,
        context: _context,
        signal,
        runtimePromptOptions: options.runtimePromptOptions,
    });
    requireOwnedMessage(ownership, _context);
    const paragraphCount = countStoryParagraphs(sourceText);
    if (paragraphCount === 0) {
        throw new Error('Phản hồi không có đoạn chính văn để gắn prompt ảnh.');
    }
    const insertions = compilation.insertions.map(insertion => ({
        ...insertion,
        afterParagraph: insertion.afterParagraph ?? paragraphCount,
    }));
    // Validate paragraph mapping and raw prompt bodies before showing preview.
    insertImgGenParagraphs(sourceText, insertions, getImgGenTags(settings));
    return {
        ownership,
        sourceText,
        settings,
        compilation,
        paragraphCount,
        insertions,
    };
}

async function applyIndependentInsertions(prepared, insertions, options = {}) {
    const { ownership, settings, compilation } = prepared;
    const sourceText = prepared.sourceText ?? ownership.sourceText;
    const replaceBlockIds = new Set(
        Array.from(options.replaceBlockIds || [], value => String(value)),
    );
    let currentMessage = requireOwnedMessage(ownership, _context);
    if (replaceBlockIds.size > 0) {
        cancelOwnedJobsForBlocks(
            ownership,
            replaceBlockIds,
            'Prompt block replaced by a newly generated prompt',
        );
        currentMessage = requireOwnedMessage(ownership, _context);
    }
    const inserted = insertImgGenParagraphs(
        sourceText,
        insertions,
        getImgGenTags(settings),
    );
    const previousBindings = getGenerationBindings(currentMessage);
    const removedBindings = previousBindings.filter(binding => (
        replaceBlockIds.has(String(binding?.blockId))
        || replaceBlockIds.has(String(getGenerationBindingId(binding)))
    ));
    const removedMedia = removedBindings.flatMap(binding => (
        Array.isArray(binding?.media)
            ? binding.media.map(media => ({ ...media }))
            : []
    ));
    let bindings = removeGenerationBindingsByBlockIds(previousBindings, replaceBlockIds);
    const insertionMap = {
        ...(currentMessage.extra?.ih46_insertion_map || {}),
    };
    for (const blockId of replaceBlockIds) delete insertionMap[blockId];
    const parsed = parseImgGenBlocks(inserted.text, getImgGenTags(settings));
    for (const insertion of inserted.insertions) {
        const block = parsed.blocks.find(item => item.blockId === insertion.blockId);
        const binding = {
            bindingId: insertion.blockId,
            blockId: insertion.blockId,
            blockIndex: insertion.blockIndex,
            rawPrompt: insertion.prompt,
            prompt: block?.prompt || insertion.prompt,
            state: GEN_STATE.IDLE,
            afterParagraph: insertion.afterParagraph,
            insertionIndex: insertion.insertionIndex,
        };
        bindings = upsertGenerationBinding(bindings, binding);
        insertionMap[insertion.blockId] = {
            blockId: insertion.blockId,
            blockIndex: insertion.blockIndex,
            afterParagraph: insertion.afterParagraph,
            insertionIndex: insertion.insertionIndex,
            promptSource: compilation.source,
        };
    }
    const nextExtra = buildPromptExtra(currentMessage.extra, bindings, insertionMap);
    await commitOwnedPromptMessage(ownership, inserted.text, nextExtra);
    await cleanupRemovedMedia(removedMedia);

    const queueResult = options.queue
        ? queueMessageBlocks(ownership.mesId, {
            expectedBlockIds: inserted.insertions.map(insertion => insertion.blockId),
        })
        : {
            queuedCount: 0,
            blockCount: parsed.blocks.length,
            pendingBlock: parsed.pendingBlock,
            diagnostics: parsed.diagnostics,
        };
    return {
        ...queueResult,
        insertions: inserted.insertions,
        compilation,
        replacedBlockCount: replaceBlockIds.size,
    };
}

async function handleManualPromptRequest(mesId) {
    const settings = getSettings();
    const ownership = captureMessageOwnership(_context, mesId);
    const existing = parseImgGenBlocks(ownership.sourceText, getImgGenTags(settings));
    if (existing.pendingBlock) {
        notifyUser('warning', 'IMG_GEN block chưa có thẻ đóng. Hãy sửa block lỗi trước khi tạo lại prompt.');
        return null;
    }
    const replacement = removeAllImgGenBlocks(
        ownership.sourceText,
        getImgGenTags(settings),
    );

    const controller = new AbortController();
    const run = (async () => {
        try {
            let runtimePromptOptions;
            if (usesChatu8RuntimeDialog(settings)) {
                const { showStChatu8PromptRequestDialog } = await import('./ui/prompt-dialogs.js');
                runtimePromptOptions = await showStChatu8PromptRequestDialog({
                    targetImageCount: settings.promptInjection?.targetImageCount,
                    viewpointRequirement: settings.promptInjection?.viewpointRequirement,
                    additionalRequirement: settings.promptInjection?.additionalRequirement,
                });
                if (!runtimePromptOptions) return null;
                updateSettings({ promptInjection: runtimePromptOptions });
            }
            const prepared = await compileIndependentInsertions(
                ownership,
                settings,
                controller.signal,
                { sourceText: replacement.text, runtimePromptOptions },
            );
            const { showPromptInsertionPreview } = await import('./ui/prompt-dialogs.js');
            const insertions = await showPromptInsertionPreview({
                sourceText: replacement.text,
                compilation: prepared.compilation,
                paragraphCount: prepared.paragraphCount,
                insertions: prepared.insertions,
            });
            if (!insertions) return null;
            const result = await applyIndependentInsertions(prepared, insertions, {
                queue: false,
                replaceBlockIds: replacement.blocks.map(block => block.blockId),
            });
            const message = result.replacedBlockCount > 0
                ? `Đã thay ${result.replacedBlockCount} block cũ bằng ${result.insertions.length} IMG_GEN block mới. Hãy kiểm tra rồi bấm Tạo ảnh.`
                : `Đã chèn ${result.insertions.length} IMG_GEN block. Hãy kiểm tra rồi bấm Tạo ảnh.`;
            notifyUser('success', message);
            return result;
        } catch (error) {
            if (controller.signal.aborted || error?.name === 'AbortError') {
                notifyUser('info', 'Đã hủy tạo prompt ảnh.');
                return null;
            }
            console.error('[ih46] Manual prompt creation failed:', error);
            notifyUser('error', error?.message || 'Không thể tạo prompt ảnh.');
            return null;
        }
    })().finally(() => {
        if (_manualPromptRuns.get(String(mesId))?.controller === controller) {
            _manualPromptRuns.delete(String(mesId));
        }
    });
    _manualPromptRuns.set(String(mesId), { controller, run });
    return run;
}

function usesChatu8RuntimeDialog(settings) {
    const promptSettings = settings?.promptInjection || {};
    if (promptSettings.authoringMode !== PROMPT_AUTHORING_MODE.PRESET) return false;
    const activePreset = createPromptPresetLibrary(promptSettings).activePreset;
    return activePreset?.sourceFormat === CHATU8_SOURCE_FORMAT
        || activePreset?.responseDialect === CHATU8_RESPONSE_DIALECT;
}

function cancelManualPromptRequest(mesId) {
    _manualPromptRuns.get(String(mesId))?.controller.abort('User cancelled prompt creation');
}

function cancelAllManualPromptRequests(reason) {
    for (const { controller } of _manualPromptRuns.values()) {
        controller.abort(reason);
    }
    _manualPromptRuns.clear();
}

function countStoryParagraphs(source) {
    return String(source || '')
        .split(/\r?\n\s*\r?\n+/)
        .map(paragraph => paragraph.trim())
        .filter(Boolean)
        .length;
}

function getCurrentSwipeText(message) {
    const swipeId = Number(message?.swipe_id ?? 0);
    if (!Array.isArray(message?.swipes) || !Number.isInteger(swipeId)) {
        return { exists: false, swipeId, value: undefined };
    }
    return {
        exists: swipeId >= 0 && swipeId < message.swipes.length,
        swipeId,
        value: message.swipes[swipeId],
    };
}

function setCurrentSwipeText(message, text) {
    const current = getCurrentSwipeText(message);
    if (current.exists) message.swipes[current.swipeId] = text;
}

function restoreCurrentSwipeText(message, previous) {
    if (previous?.exists && Array.isArray(message?.swipes)) {
        message.swipes[previous.swipeId] = previous.value;
    }
}

function getImgGenTags(settings = getSettings()) {
    return {
        startTag: settings.automation?.triggerTag || '[IMG_GEN]',
        endTag: settings.automation?.endTag || '[/IMG_GEN]',
    };
}

function buildPromptExtra(previousExtra, bindings, insertionMap) {
    const extra = {
        ...(previousExtra && typeof previousExtra === 'object' ? previousExtra : {}),
    };
    if (bindings.length > 0) {
        extra.ih46_generations = bindings.map(binding => ({ ...binding }));
        extra.ih46_generation = { ...bindings.at(-1) };
    } else {
        delete extra.ih46_generations;
        delete extra.ih46_generation;
    }
    if (insertionMap && Object.keys(insertionMap).length > 0) {
        extra.ih46_insertion_map = { ...insertionMap };
    } else {
        delete extra.ih46_insertion_map;
    }
    return extra;
}

async function commitOwnedPromptMessage(ownership, text, nextExtra) {
    const message = requireOwnedMessage(ownership, _context);
    if (typeof _context?.saveChat !== 'function') {
        throw new Error('SillyTavern saveChat() không khả dụng.');
    }
    const previousText = message.mes;
    const previousSwipeText = getCurrentSwipeText(message);
    const previousExtra = message.extra;
    message.mes = text;
    setCurrentSwipeText(message, text);
    message.extra = nextExtra;
    const nextOwnership = captureMessageOwnership(_context, ownership.mesId);
    try {
        await _context.saveChat();
        requireOwnedMessage(nextOwnership, _context);
    } catch (error) {
        message.mes = previousText;
        restoreCurrentSwipeText(message, previousSwipeText);
        if (previousExtra === undefined) delete message.extra;
        else message.extra = previousExtra;
        throw error;
    }
    // IMG_GEN blocks and image metadata are hidden implementation details.
    // Re-rendering the complete message here destroys DOM mounted by other
    // extensions without re-running their post-render lifecycle.
    _context.updateMessageBlock?.(Number(ownership.mesId), message, { rerenderMessage: false });
    globalThis.setTimeout?.(() => refreshMessagePanels?.(ownership.mesId), 0);
    return message;
}

function getPanelBlock({ mesId, bindingId }) {
    const ownership = captureMessageOwnership(_context, mesId);
    const generation = getGenerationBindings(ownership.messageRef).find(
        item => getGenerationBindingId(item) === String(bindingId),
    );
    const blockId = generation?.blockId || bindingId;
    const block = findImgGenBlock(
        ownership.sourceText,
        blockId,
        getImgGenTags(),
    );
    if (!block) {
        throw new Error('IMG_GEN block không còn tồn tại trong phản hồi.');
    }
    return { ownership, block };
}

function getPanelRawPrompt(target) {
    return getPanelBlock(target).block.content.trim();
}

async function handlePanelGenerate(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        requireOwnedMessage(ownership, _context);
        const result = queueMessageBlocks(ownership.mesId, {
            expectedBlockIds: [block.blockId],
            force: true,
        });
        if (result.queuedCount === 0) {
            throw new Error('Block này không sẵn sàng tạo ảnh hoặc đang được xử lý.');
        }
        notifyUser('info', 'Đã đưa prompt vào hàng đợi ComfyUI.');
        return result;
    } catch (error) {
        console.error('[ih46] Panel generation request failed:', error);
        notifyUser('error', error?.message || 'Không thể tạo ảnh từ block này.');
        return null;
    }
}

async function handlePanelEditPrompt(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        const { showRawPromptEditor } = await import('./ui/prompt-dialogs.js');
        const edited = await showRawPromptEditor(block.content.trim());
        if (edited === null) return null;
        const mutation = replaceImgGenBlockPrompt(
            ownership.sourceText,
            block.blockId,
            edited,
            getImgGenTags(),
        );
        const message = requireOwnedMessage(ownership, _context);
        const existingBindings = getGenerationBindings(message);
        const previousBinding = existingBindings.find(
            item => getGenerationBindingId(item) === block.blockId,
        ) || {};
        const removedMedia = Array.isArray(previousBinding.media)
            ? previousBinding.media.map(media => ({ ...media }))
            : [];
        let bindings = removeGenerationBindingById(existingBindings, block.blockId);
        const nextBinding = {
            ...previousBinding,
            bindingId: mutation.block.blockId,
            blockId: mutation.block.blockId,
            blockIndex: mutation.block.index,
            rawPrompt: mutation.block.content.trim(),
            prompt: mutation.block.prompt,
            state: GEN_STATE.IDLE,
        };
        delete nextBinding.jobId;
        delete nextBinding.images;
        delete nextBinding.media;
        delete nextBinding.error;
        bindings = upsertGenerationBinding(bindings, nextBinding);

        const insertionMap = {
            ...(message.extra?.ih46_insertion_map || {}),
        };
        const insertion = insertionMap[block.blockId];
        delete insertionMap[block.blockId];
        if (insertion) {
            insertionMap[mutation.block.blockId] = {
                ...insertion,
                blockId: mutation.block.blockId,
                blockIndex: mutation.block.index,
            };
        }
        await commitOwnedPromptMessage(
            ownership,
            mutation.text,
            buildPromptExtra(message.extra, bindings, insertionMap),
        );
        await cleanupRemovedMedia(removedMedia);
        notifyUser('success', 'Đã lưu raw prompt. Bấm Tạo ảnh để chạy prompt mới.');
        return mutation;
    } catch (error) {
        console.error('[ih46] Prompt edit failed:', error);
        notifyUser('error', error?.message || 'Không thể sửa prompt.');
        return null;
    }
}

async function handlePanelCopyPrompt(target) {
    try {
        const prompt = getPanelRawPrompt(target);
        await copyText(prompt);
        notifyUser('success', 'Đã sao chép raw prompt.');
        return true;
    } catch (error) {
        notifyUser('error', error?.message || 'Không thể sao chép prompt.');
        return false;
    }
}

function handlePanelActiveImageChange(target) {
    const key = `${String(target.mesId)}\u0000${String(target.bindingId)}`;
    const previous = _galleryStateSaves.get(key) || Promise.resolve();
    const save = previous
        .catch(() => false)
        .then(() => persistPanelActiveImageChange(target));
    _galleryStateSaves.set(key, save);
    const cleanup = () => {
        if (_galleryStateSaves.get(key) === save) _galleryStateSaves.delete(key);
    };
    void save.then(cleanup, cleanup);
    return save;
}

async function persistPanelActiveImageChange(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        const message = requireOwnedMessage(ownership, _context);
        const bindings = getGenerationBindings(message);
        const index = bindings.findIndex(
            item => getGenerationBindingId(item) === block.blockId,
        );
        if (index === -1) return false;
        const binding = bindings[index];
        const imageCount = getGenerationImageUrls(binding).length;
        const activeImageIndex = normalizeGalleryIndex(target.activeImageIndex, imageCount);
        if (binding.activeImageIndex === activeImageIndex) return true;

        bindings[index] = setGenerationActiveImageIndex(binding, activeImageIndex);
        await commitOwnedPromptMessage(
            ownership,
            ownership.sourceText,
            buildPromptExtra(
                message.extra,
                bindings,
                message.extra?.ih46_insertion_map || {},
            ),
        );
        return true;
    } catch (error) {
        console.warn('[ih46] Could not persist gallery position:', error.message || error);
        return false;
    }
}

async function handlePanelDeleteActiveImage(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        const message = requireOwnedMessage(ownership, _context);
        const bindings = getGenerationBindings(message);
        const index = bindings.findIndex(
            item => getGenerationBindingId(item) === block.blockId,
        );
        if (index === -1) throw new Error('Không tìm thấy binding ảnh của block.');
        const binding = bindings[index];
        const imageCount = getGenerationImageUrls(binding).length;
        if (imageCount === 0) {
            notifyUser('info', 'Block này chưa có ảnh để xóa.');
            return false;
        }
        const imageIndex = normalizeGalleryIndex(target.imageIndex, imageCount);
        const { confirmPromptAction } = await import('./ui/prompt-dialogs.js');
        if (!await confirmPromptAction(
            `Xóa ảnh hiện tại (${imageIndex + 1}/${imageCount}) nhưng giữ nguyên prompt block?`,
            'Xóa ảnh hiện tại',
        )) {
            return false;
        }
        const result = removeGenerationImageAt(binding, imageIndex);
        bindings[index] = result.generation;
        await commitOwnedPromptMessage(
            ownership,
            ownership.sourceText,
            buildPromptExtra(
                message.extra,
                bindings,
                message.extra?.ih46_insertion_map || {},
            ),
        );
        await cleanupRemovedMedia(result.removedMedia);
        notifyUser('success', imageCount === 1
            ? 'Đã xóa ảnh cuối cùng; prompt block vẫn được giữ.'
            : 'Đã xóa ảnh hiện tại; các ảnh còn lại vẫn được giữ.');
        return true;
    } catch (error) {
        console.error('[ih46] Active image deletion failed:', error);
        notifyUser('error', error?.message || 'Không thể xóa ảnh hiện tại.');
        return false;
    }
}

async function handlePanelDeleteAllImages(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        const message = requireOwnedMessage(ownership, _context);
        const bindings = getGenerationBindings(message);
        const index = bindings.findIndex(
            item => getGenerationBindingId(item) === block.blockId,
        );
        if (index === -1) throw new Error('Không tìm thấy binding ảnh của block.');
        const binding = bindings[index];
        const imageCount = getGenerationImageUrls(binding).length;
        if (imageCount === 0) {
            notifyUser('info', 'Block này chưa có ảnh để xóa.');
            return false;
        }
        const { confirmPromptAction } = await import('./ui/prompt-dialogs.js');
        if (!await confirmPromptAction(
            `Xóa tất cả ${imageCount} ảnh nhưng giữ nguyên prompt block?`,
            'Xóa tất cả ảnh',
        )) {
            return false;
        }
        const result = clearGenerationImages(binding);
        bindings[index] = result.generation;
        await commitOwnedPromptMessage(
            ownership,
            ownership.sourceText,
            buildPromptExtra(
                message.extra,
                bindings,
                message.extra?.ih46_insertion_map || {},
            ),
        );
        await cleanupRemovedMedia(result.removedMedia);
        notifyUser('success', 'Đã xóa tất cả ảnh; prompt block vẫn được giữ.');
        return true;
    } catch (error) {
        console.error('[ih46] Image gallery deletion failed:', error);
        notifyUser('error', error?.message || 'Không thể xóa tất cả ảnh.');
        return false;
    }
}

async function handlePanelDeleteBlock(target) {
    try {
        const { ownership, block } = getPanelBlock(target);
        const { confirmPromptAction } = await import('./ui/prompt-dialogs.js');
        if (!await confirmPromptAction(
            'Xóa IMG_GEN block và ảnh thuộc block này? Chính văn sẽ được giữ nguyên.',
            'Xóa block',
        )) {
            return false;
        }
        const message = requireOwnedMessage(ownership, _context);
        const bindings = getGenerationBindings(message);
        const binding = bindings.find(
            item => getGenerationBindingId(item) === block.blockId,
        );
        const removedMedia = Array.isArray(binding?.media)
            ? binding.media.map(media => ({ ...media }))
            : [];
        const mutation = removeImgGenBlock(
            ownership.sourceText,
            block.blockId,
            getImgGenTags(),
        );
        const nextBindings = removeGenerationBindingById(bindings, block.blockId);
        const insertionMap = {
            ...(message.extra?.ih46_insertion_map || {}),
        };
        delete insertionMap[block.blockId];
        await commitOwnedPromptMessage(
            ownership,
            mutation.text,
            buildPromptExtra(message.extra, nextBindings, insertionMap),
        );
        await cleanupRemovedMedia(removedMedia);
        notifyUser('success', 'Đã xóa IMG_GEN block và giữ nguyên chính văn.');
        return true;
    } catch (error) {
        console.error('[ih46] Prompt block deletion failed:', error);
        notifyUser('error', error?.message || 'Không thể xóa IMG_GEN block.');
        return false;
    }
}

async function cleanupRemovedMedia(mediaList) {
    if (!_mediaRepository || !Array.isArray(mediaList)) return;
    for (const media of mediaList) {
        try {
            await _mediaRepository.deleteIfUnreferenced(media, _context?.chat || []);
        } catch (error) {
            console.warn('[ih46] Could not delete unreferenced media:', error.message);
        }
    }
}

async function copyText(value) {
    if (globalThis.navigator?.clipboard?.writeText) {
        await globalThis.navigator.clipboard.writeText(value);
        return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand?.('copy');
    textarea.remove();
    if (!copied) throw new Error('Clipboard API không khả dụng.');
}

function notifyUser(type, message) {
    const notifier = globalThis.toastr?.[type];
    if (typeof notifier === 'function') notifier.call(globalThis.toastr, message);
    else console[type === 'error' ? 'error' : 'log'](`[ih46] ${message}`);
}

async function handleStreamingBlocksReady(payload) {
    const settings = getSettings();
    if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;

    const expected = payload.metadata || {};
    let ownership;
    try {
        ownership = captureMessageOwnership(_context, expected.mesId);
    } catch (error) {
        console.debug('[ih46] Streaming block skipped because message ownership expired:', error.message);
        return;
    }
    if (
        String(ownership.chatId) !== String(expected.chatId)
        || String(ownership.swipeId) !== String(expected.swipeId)
        || Number(expected.streamSequence) !== Number(_activeStream?.sequence)
    ) {
        console.debug('[ih46] Streaming block skipped because generation identity changed');
        return;
    }

    const result = queueMessageBlocks(ownership.mesId, {
        sourcePolicy: 'append-only',
        expectedBlockIds: payload.blocks.map(block => block.blockId),
    });
    if (result.queuedCount > 0) {
        console.log(
            `[ih46] Streaming queued ${result.queuedCount} IMG_GEN block(s) for message ${ownership.mesId}`,
        );
    }
}

function beginStreamingGeneration(type) {
    _streamSequence += 1;
    _streamDetector?.resetAll();
    _activeStream = {
        sequence: _streamSequence,
        type: String(type || 'normal'),
        continuationPrefix: null,
        sessionId: null,
    };
}

function ingestStreamingSnapshot(streamText) {
    const settings = getSettings();
    if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;
    if (!_streamDetector) initStreamingDetector();
    if (!_activeStream) beginStreamingGeneration('normal');
    if (_activeStream.type === 'impersonate' || _activeStream.type === 'quiet') return;

    const mesId = findLatestAssistantMessageId(_context?.chat);
    if (mesId === null) return;

    let ownership;
    try {
        ownership = captureMessageOwnership(_context, mesId);
    } catch {
        return;
    }

    const cumulativeText = String(streamText || '');
    let sourceText = cumulativeText;
    if (_activeStream.type === 'continue') {
        if (_activeStream.continuationPrefix === null) {
            _activeStream.continuationPrefix = ownership.sourceText.endsWith(cumulativeText)
                ? ownership.sourceText.slice(0, -cumulativeText.length)
                : ownership.sourceText;
        }
        sourceText = `${_activeStream.continuationPrefix}${cumulativeText}`;
    }

    const sessionId = [
        _activeStream.sequence,
        ownership.chatId,
        ownership.mesId,
        ownership.swipeId,
    ].join(':');
    _activeStream.sessionId = sessionId;
    const detected = _streamDetector.ingest({
        sessionId,
        sourceText,
        metadata: {
            streamSequence: _activeStream.sequence,
            chatId: ownership.chatId,
            mesId: ownership.mesId,
            swipeId: ownership.swipeId,
        },
        startTag: settings.automation.triggerTag || '[IMG_GEN]',
        endTag: settings.automation.endTag || '[/IMG_GEN]',
    });
    if (detected.newBlockCount > 0) {
        console.debug(
            `[ih46] Streaming detected ${detected.newBlockCount} new complete IMG_GEN block(s)`,
        );
    }
}

function resetStreamingGeneration() {
    _streamDetector?.resetAll();
    _activeStream = null;
}

function findLatestAssistantMessageId(chat) {
    if (!Array.isArray(chat)) return null;
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        const message = chat[index];
        if (message && !message.is_user && !message.is_system) return String(index);
    }
    return null;
}

async function persistJobState(jobId, ownership, generation, validStates) {
    const previous = _jobPersistenceChains.get(jobId) || Promise.resolve();
    const operation = previous
        .catch(() => {})
        .then(async () => {
            const job = _jobManager?.get(jobId);
            if (!job || !validStates.includes(job.state)) {
                throw new StaleMessageOwnershipError(
                    `Job ${jobId} changed state before persistence`,
                );
            }
            return persistOwnedGeneration(_context, ownership, generation);
        });

    _jobPersistenceChains.set(jobId, operation);
    try {
        return await operation;
    } finally {
        if (_jobPersistenceChains.get(jobId) === operation) {
            _jobPersistenceChains.delete(jobId);
        }
    }
}

function cancelOwnedJobs(predicate, reason) {
    if (!_jobManager) return [];

    const cancelledJobIds = [];
    for (const [jobId, ownership] of _jobOwnerships.entries()) {
        const job = _jobManager.get(jobId);
        if (!predicate(ownership, job)) continue;
        if (job) _jobManager.cancel(jobId, reason);
        _jobOwnerships.delete(jobId);
        cancelledJobIds.push(jobId);
    }
    return cancelledJobIds;
}

function cancelOwnedJobsForBlocks(ownership, blockIds, reason) {
    const expectedBlockIds = new Set(
        Array.from(blockIds || [], value => String(value)),
    );
    const ownsTarget = candidate => (
        String(candidate?.chatId) === String(ownership.chatId)
        && String(candidate?.mesId) === String(ownership.mesId)
        && String(candidate?.swipeId) === String(ownership.swipeId)
    );
    const cancelled = cancelOwnedJobs(
        (candidate, job) => (
            ownsTarget(candidate)
            && expectedBlockIds.has(String(job?.blockId))
        ),
        reason,
    );
    _blockQueue?.clearWhere(task => (
        ownsTarget(task)
        && expectedBlockIds.has(String(task?.blockId))
    ), reason);
    return cancelled;
}

function cancelAllOwnedJobs(reason) {
    cancelOwnedJobs(() => true, reason);
    _blockQueue?.clearWhere(() => true, reason);
}

function cancelOwnedJobsForMessage(mesId, reason) {
    const normalizedMesId = String(mesId);
    const cancelled = cancelOwnedJobs(
        ownership => String(ownership.mesId) === normalizedMesId,
        reason,
    );
    _blockQueue?.clearWhere(
        task => String(task.mesId) === normalizedMesId,
        reason,
    );
    return cancelled;
}

function invalidateOwnedJobsForMessage(mesId, reason) {
    const cancelledJobIds = cancelOwnedJobsForMessage(mesId, reason);
    if (cancelledJobIds.length === 0) return;

    void cleanupInvalidatedMessage(mesId, cancelledJobIds).catch((error) => {
        if (!(error instanceof StaleMessageOwnershipError)) {
            console.error('[ih46] Failed to remove invalidated generation metadata:', error);
        }
    });
}

async function cleanupInvalidatedMessage(mesId, cancelledJobIds) {
    const ownership = captureMessageOwnership(_context, mesId);
    const generations = getGenerationBindings(ownership.messageRef)
        .filter(generation => cancelledJobIds.includes(String(generation.jobId)));
    for (const generation of generations) {
        await removeOwnedGeneration(_context, ownership, generation.jobId);
    }
}

function emitStoredGenerationPanels() {
    const chat = _context?.chat || [];
    for (let mesId = 0; mesId < chat.length; mesId += 1) {
        for (const generation of getGenerationBindings(chat[mesId])) {
            let ownership;
            try {
                ownership = captureMessageOwnership(_context, mesId);
            } catch {
                continue;
            }
            eventBus.emit(EVENTS.GENERATION_COMPLETE, createGenerationEventPayload({
                jobId: generation.jobId || createGenerationJobId(),
                ...serializeMessageOwnership(ownership),
                images: getGenerationImageUrls(generation),
                media: generation.media,
                state: generation.state,
                bindingId: generation.bindingId || generation.blockId || generation.jobId,
                blockId: generation.blockId,
                afterParagraph: generation.afterParagraph,
                insertionIndex: generation.insertionIndex,
            }));
        }
    }
}

/**
 * Wire SillyTavern event handlers with tracking for cleanup.
 */
function wireSTEvents() {
    if (!_context || !_context.eventSource) return;

    const { eventSource, eventTypes } = _context;

    // Character changed
    const onCharChanged = () => {
        console.debug('[ih46] Character changed, refreshing state');
        eventBus.emit(EVENTS.CHARACTER_RESOLVED);
    };
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, onCharChanged);
    _stEventHandlers.push([eventTypes.CHARACTER_MESSAGE_RENDERED, onCharChanged]);

    // Chat changed
    const onChatChanged = () => {
        cancelAllOwnedJobs('Chat changed');
        cancelAllManualPromptRequests('Chat changed');
        resetStreamingGeneration();
        console.debug('[ih46] Chat changed, refreshing state');
        eventBus.emit(EVENTS.CHARACTER_RESOLVED);

        // Ensure settings button stays in DOM
        if (!document.getElementById('ih46-settings-btn')) {
            addSettingsButton();
        }

        void migrateCurrentChatMedia()
            .catch(error => {
                console.warn('[ih46] Current chat media migration skipped:', error.message);
            })
            .finally(emitStoredGenerationPanels);
    };
    eventSource.on(eventTypes.CHAT_CHANGED, onChatChanged);
    _stEventHandlers.push([eventTypes.CHAT_CHANGED, onChatChanged]);

    // Message received - parse and queue every complete [IMG_GEN] block.
    const onMessageReceived = async (mesId) => {
        const settings = getSettings();
        if (!settings.automation.enabled) return;

        try {
            const result = queueMessageBlocks(mesId);
            _streamDetector?.resetWhere(session => (
                String(session.metadata?.mesId) === String(mesId)
            ));
            if (_activeStream?.sessionId && !_streamDetector?.snapshot().some(
                session => session.sessionId === _activeStream.sessionId,
            )) {
                _activeStream = null;
            }
            if (result.diagnostics.length > 0) {
                console.warn(`[ih46] IMG_GEN diagnostics for message ${mesId}:`, result.diagnostics);
            }
            if (result.pendingBlock) {
                console.debug(`[ih46] Message ${mesId} ends with an incomplete IMG_GEN block`);
            }
            if (result.queuedCount > 0) {
                console.log(`[ih46] Queued ${result.queuedCount}/${result.blockCount} IMG_GEN block(s) for message ${mesId}`);
            } else if (result.blockCount === 0) {
                await processIndependentInsertions(mesId);
            }
        } catch (error) {
            console.warn(`[ih46] Could not queue IMG_GEN blocks for message ${mesId}:`, error.message);
        }
    };
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
    _stEventHandlers.push([eventTypes.MESSAGE_RECEIVED, onMessageReceived]);

    const onGenerationStarted = (type) => {
        const settings = getSettings();
        if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;
        beginStreamingGeneration(type);
    };
    eventSource.on(eventTypes.GENERATION_STARTED, onGenerationStarted);
    _stEventHandlers.push([eventTypes.GENERATION_STARTED, onGenerationStarted]);

    const onStreamTokenReceived = (text) => {
        ingestStreamingSnapshot(text);
    };
    eventSource.on(eventTypes.STREAM_TOKEN_RECEIVED, onStreamTokenReceived);
    _stEventHandlers.push([eventTypes.STREAM_TOKEN_RECEIVED, onStreamTokenReceived]);

    const onGenerationStopped = () => {
        resetStreamingGeneration();
    };
    eventSource.on(eventTypes.GENERATION_STOPPED, onGenerationStopped);
    _stEventHandlers.push([eventTypes.GENERATION_STOPPED, onGenerationStopped]);

    const onGenerationEnded = () => {
        resetStreamingGeneration();
    };
    eventSource.on(eventTypes.GENERATION_ENDED, onGenerationEnded);
    _stEventHandlers.push([eventTypes.GENERATION_ENDED, onGenerationEnded]);

    // Handle extension internal events for retry/cancel
    eventBus.on(EVENTS.GENERATION_RETRY, (data) => {
        if (!targetsCurrentGeneration(data, _context)) {
            console.warn('[ih46] Ignoring stale generation retry event', data);
            return;
        }
        console.log(`[ih46] Retrying generation for message ${data.mesId}`);
        if (data.blockId) {
            const result = queueMessageBlocks(data.mesId, {
                expectedBlockIds: [data.blockId],
                force: true,
            });
            if (result.queuedCount === 0) {
                console.warn(`[ih46] Retry skipped because IMG_GEN block ${data.blockId} is unavailable`);
            }
        } else {
            runGeneration(data.mesId);
        }
    });

    eventBus.on(EVENTS.GENERATION_CANCEL, (data) => {
        void handleGenerationCancel(data).catch((error) => {
            console.error('[ih46] Unexpected cancellation error:', error);
        });
    });

    const onMessageSwiped = (mesId) => {
        resetStreamingGeneration();
        cancelManualPromptRequest(mesId);
        invalidateOwnedJobsForMessage(mesId, 'Message swipe changed');
    };
    eventSource.on(eventTypes.MESSAGE_SWIPED, onMessageSwiped);
    _stEventHandlers.push([eventTypes.MESSAGE_SWIPED, onMessageSwiped]);

    const onMessageUpdated = (mesId) => {
        cancelManualPromptRequest(mesId);
        _streamDetector?.resetWhere(session => (
            String(session.metadata?.mesId) === String(mesId)
        ));
        invalidateOwnedJobsForMessage(mesId, 'Message content changed');
    };
    eventSource.on(eventTypes.MESSAGE_UPDATED, onMessageUpdated);
    _stEventHandlers.push([eventTypes.MESSAGE_UPDATED, onMessageUpdated]);

    const onSwipeDeleted = (data) => {
        resetStreamingGeneration();
        invalidateOwnedJobsForMessage(data?.messageId, 'Message swipe deleted');
    };
    eventSource.on(eventTypes.MESSAGE_SWIPE_DELETED, onSwipeDeleted);
    _stEventHandlers.push([eventTypes.MESSAGE_SWIPE_DELETED, onSwipeDeleted]);

    const onMessageDeleted = () => {
        resetStreamingGeneration();
        cancelAllManualPromptRequests('Message deleted');
        cancelAllOwnedJobs('Message deleted');
    };
    eventSource.on(eventTypes.MESSAGE_DELETED, onMessageDeleted);
    _stEventHandlers.push([eventTypes.MESSAGE_DELETED, onMessageDeleted]);

    console.log('[ih46] SillyTavern events wired');
}

async function handleGenerationCancel(data) {
    if (!targetsCurrentGeneration(data, _context)) {
        console.warn('[ih46] Ignoring stale generation cancel event', data);
        return;
    }
    console.log(`[ih46] Generation cancellation requested for ${data.mesId}`);

    const job = _jobManager?.get(data.jobId);
    const ownership = _jobOwnerships.get(data.jobId);
    if (!job || !ownership) {
        console.warn(`[ih46] Cancel ignored because job ${data.jobId} is no longer active`);
        return;
    }

    const cancelled = _jobManager.cancel(data.jobId, 'Cancelled by user');
    _blockQueue?.cancelWhere(task => (
        String(task.chatId) === String(data.chatId)
        && String(task.mesId) === String(data.mesId)
        && (!data.blockId || String(task.blockId) === String(data.blockId))
    ), 'Cancelled by user');
    try {
        await persistJobState(data.jobId, ownership, {
            ...data,
            state: cancelled.state,
            cancelReason: cancelled.cancelReason,
        }, [GEN_STATE.CANCELLED]);
    } catch (error) {
        if (!(error instanceof StaleMessageOwnershipError)) {
            console.error('[ih46] Failed to persist cancelled generation:', error);
        }
    }
}

/**
 * Trigger image generation for a specific message.
 * @param {string|number} mesId - Message index
 */
async function triggerGeneration(mesId, queuedBlock = null, queueSignal = null, jobOptions = {}) {
    mesId = String(mesId);
    if (queueSignal?.aborted) {
        throw queueSignal.reason || new Error('Queued generation cancelled');
    }
    if (!_generationService && GenerationService && _comfyClient) {
        // GenerationService expects a store with getSettings/updateSettings.
        // We pass the imported store module object directly, or an object with getSettings.
        _generationService = new GenerationService(
            { getSettings },
            _comfyClient,
            getSharedComfyUIConnectionSession(),
        );
    }

    if (!_generationService) {
        throw new Error('Image generation service is not available');
    }

    let ownership;
    try {
        ownership = captureMessageOwnership(_context, mesId, {
            sourcePolicy: jobOptions.sourcePolicy,
        });
    } catch (error) {
        console.warn(`[ih46] Generation skipped for stale message ${mesId}:`, error.message);
        throw error;
    }

    const settings = getSettings();
    let block = queuedBlock;
    if (block) {
        const current = parseImgGenBlocks(ownership.sourceText, {
            startTag: settings.automation?.triggerTag || '[IMG_GEN]',
            endTag: settings.automation?.endTag || '[/IMG_GEN]',
        }).blocks.find(candidate => candidate.blockId === block.blockId);
        if (!current || !current.shouldGenerate) {
            throw new StaleMessageOwnershipError(
                `IMG_GEN block ${block.blockId} is no longer eligible for generation`,
            );
        }
        block = current;
    }

    const identity = createGenerationEventPayload({
        jobId: createGenerationJobId(),
        ...serializeMessageOwnership(ownership),
        bindingId: jobOptions.bindingId || block?.blockId,
        afterParagraph: jobOptions.afterParagraph ?? null,
        insertionIndex: jobOptions.insertionIndex ?? null,
        ...(block ? {
            blockId: block.blockId,
            blockIndex: block.index,
        } : {}),
    });
    if (!_jobManager) initJobManager();

    try {
        _jobManager.create(identity, block ? {
            blockId: block.blockId,
            blockIndex: block.index,
        } : {});
    } catch (err) {
        if (err instanceof GenerationJobConflictError) {
            console.warn(`[ih46] Generation skipped because message ${mesId} already has an active job`);
            throw err;
        }
        console.error('[ih46] Failed to create generation job:', err);
        throw err;
    }
    _jobOwnerships.set(identity.jobId, ownership);
    const jobSignal = _jobManager.getSignal(identity.jobId);
    const forwardQueueAbort = () => {
        const job = _jobManager?.get(identity.jobId);
        if (job && ![GEN_STATE.READY, GEN_STATE.ERROR, GEN_STATE.CANCELLED].includes(job.state)) {
            _jobManager.cancel(identity.jobId, 'Queued generation cancelled');
        }
    };
    queueSignal?.addEventListener('abort', forwardQueueAbort, { once: true });

    try {
        // 1. Persist queued metadata before asynchronous prompt/backend work.
        await persistJobState(identity.jobId, ownership, {
            ...identity,
            state: GEN_STATE.QUEUED,
            ...(block ? {
                blockId: block.blockId,
                blockIndex: block.index,
                prompt: block.prompt,
                rawPrompt: block.content.trim(),
            } : {}),
            bindingId: identity.bindingId || identity.jobId,
            afterParagraph: identity.afterParagraph,
            insertionIndex: identity.insertionIndex,
        }, [GEN_STATE.QUEUED]);

        // 2. Notify panel and enter the active generation state.
        eventBus.emit(EVENTS.GENERATION_START, identity);
        _jobManager.transition(identity.jobId, GEN_STATE.GENERATING);
        eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
            ...identity,
            percent: 0,
            count: 0,
            totalCount: 1,
            stage: 'preparing',
        }));

        // If no workflow is set, try to use the bundled minimal workflow as fallback
        const workflowProfile = resolveWorkflowProfile(settings, block?.overrides);
        let workflowRaw = workflowProfile
            ? workflowProfile.workflow
            : null;

        if (!workflowRaw) {
            try {
                const fallbackRes = await fetch('/scripts/extensions/third-party/image-helper-v46/workflows/anima-local-minimal.json');
                workflowRaw = await fallbackRes.json();
            } catch (e) {
                console.warn('[ih46] Failed to load fallback workflow:', e);
                workflowRaw = {};
            }
        }

        const genSettings = {
            ...(settings.generation || {}),
            ...pickGenerationOverrides(block?.overrides),
        };
        const seed = genSettings.seed === -1 ? Math.floor(Math.random() * 4294967295) : (genSettings.seed || 0);

        const promptSettings = settings.promptInjection || {};
        if (!_promptEngine) _promptEngine = new IndependentPromptEngine();
        const promptCompilation = block
            ? {
                source: 'img-gen-block',
                prompt: block.prompt,
                insertions: [{
                    afterParagraph: null,
                    prompt: block.prompt,
                    negativePrompt: block.negativePrompt || '',
                    overrides: block.overrides || {},
                }],
                warnings: [],
            }
            : await _promptEngine.compile({
                settings,
                chat: _context?.chat || [],
                currentMesId: ownership.mesId,
                fallbackText: ownership.sourceText,
                context: _context,
                signal: jobSignal,
            });
        if (promptCompilation.warnings.length > 0) {
            console.warn('[ih46] Independent LLM response warnings:', promptCompilation.warnings);
        }
        const llmPrompt = promptCompilation.prompt;
        const composedPrompts = composeGenerationPrompts({
            prompt: llmPrompt,
            blockNegativePrompt: block?.negativePrompt || '',
            generation: genSettings,
            promptInjection: promptSettings,
        });
        const params = generationSettingsToParams({
            ...genSettings,
            negativePrompt: composedPrompts.negative,
        }, composedPrompts.positive, seed);
        const dynamicOverrides = Object.fromEntries(Object.entries(
            workflowProfile?.parameterMap || {},
        ).filter(([, value]) => value !== ''));
        Object.assign(params, dynamicOverrides);

        const request = {
            workflowRaw,
            params,
            context: _context,
            connection: {
                url: `${settings.comfyui.protocol}://${settings.comfyui.host}:${settings.comfyui.port}`,
                auth: settings.comfyui.apiKey,
            },
            signal: jobSignal,
            onProgress: progress => {
                const job = _jobManager?.get(identity.jobId);
                if (!job || job.state !== GEN_STATE.GENERATING) return;
                const value = Number(progress?.value);
                const max = Number(progress?.max);
                const percent = Number(progress?.percent);
                eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
                    ...identity,
                    ...progress,
                    percent: Number.isFinite(percent)
                        ? Math.min(100, Math.max(0, Math.round(percent)))
                        : undefined,
                    count: Number.isFinite(value) ? value : undefined,
                    totalCount: Number.isFinite(max) && max > 0 ? max : undefined,
                }));
            },
        };

        if (jobSignal?.aborted || _jobManager.get(identity.jobId)?.state === GEN_STATE.CANCELLED) {
            throw jobSignal?.reason || new Error('Generation cancelled');
        }
        const result = await _generationService.generate(request);
        if (_jobManager.get(identity.jobId)?.state === GEN_STATE.CANCELLED) {
            throw jobSignal?.reason || new Error('Generation cancelled');
        }
        _jobManager.transition(identity.jobId, GEN_STATE.DOWNLOADING);
        eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
            ...identity,
            percent: 100,
            count: 1,
            totalCount: 1,
            stage: 'persisting',
        }));

        const transientImages = result.images.map(img => img.format
            ? `data:image/${img.format};base64,${img.base64}`
            : `data:image/png;base64,${img.base64}`);
        if (!_mediaRepository) initMediaRepository();
        const media = await _mediaRepository.persistImages(transientImages, {
            folder: 'Image Helper v46',
            signal: jobSignal,
        });
        const images = media.map(item => item.url);

        // 3. Persist results
        await persistJobState(identity.jobId, ownership, {
            ...identity,
            state: GEN_STATE.READY,
            // Persist only stable SillyTavern media refs, never raw base64.
            media,
            preflight: result.preflight,
            prompt: llmPrompt,
            promptSource: promptCompilation.source,
            insertionCount: promptCompilation.insertions.length,
            ...(block ? {
                blockId: block.blockId,
                blockIndex: block.index,
                rawPrompt: block.content.trim(),
            } : {}),
            bindingId: identity.bindingId || identity.jobId,
            afterParagraph: identity.afterParagraph,
            insertionIndex: identity.insertionIndex,
        }, [GEN_STATE.DOWNLOADING]);
        _jobManager.complete(identity.jobId, {
            imageCount: result.images.length,
        });

        eventBus.emit(EVENTS.GENERATION_COMPLETE, createGenerationEventPayload({
            ...identity,
            images,
            media,
        }));

        console.log('[ih46] Generation complete:', {
            jobId: identity.jobId,
            imageCount: media.length,
            mediaIds: media.map(item => item.id),
        });
        return {
            ...result,
            identity,
            images,
            media,
        };
    } catch (err) {
        const job = _jobManager.get(identity.jobId);
        if (job?.state === GEN_STATE.CANCELLED) {
            throw err;
        }

        if (err instanceof StaleMessageOwnershipError) {
            if (job) _jobManager.cancel(identity.jobId, err.message);
            console.warn(`[ih46] Generation ownership expired for message ${mesId}:`, err.message);
            throw err;
        }

        const failed = _jobManager.fail(identity.jobId, err);
        console.error('[ih46] Generation failed:', err);
        try {
            await persistJobState(identity.jobId, ownership, {
                ...identity,
                state: GEN_STATE.ERROR,
                error: failed.error,
                ...(block ? {
                    blockId: block.blockId,
                    blockIndex: block.index,
                    prompt: block.prompt,
                    rawPrompt: block.content.trim(),
                } : {}),
                bindingId: identity.bindingId || identity.jobId,
                afterParagraph: identity.afterParagraph,
                insertionIndex: identity.insertionIndex,
            }, [GEN_STATE.ERROR]);
        } catch (persistenceError) {
            if (!(persistenceError instanceof StaleMessageOwnershipError)) {
                console.error('[ih46] Failed to persist generation error:', persistenceError);
            }
        }

        eventBus.emit(EVENTS.GENERATION_ERROR, createGenerationEventPayload({
            ...identity,
            error: failed.error,
        }));
        throw err;
    } finally {
        queueSignal?.removeEventListener('abort', forwardQueueAbort);
        _jobOwnerships.delete(identity.jobId);
    }
}

function resolveWorkflowProfile(settings, overrides = {}) {
    const selector = overrides?.workflow || overrides?.profile;
    if (!selector) return settings.workflows?.[settings.activeWorkflowId] || null;
    if (settings.workflows?.[selector]) return settings.workflows[selector];
    const matched = Object.values(settings.workflows || {}).find(profile => (
        profile?.id === selector || profile?.name === selector
    ));
    if (!matched) {
        throw new Error(`Unknown IMG_GEN workflow/profile override: ${selector}`);
    }
    return matched;
}

function pickGenerationOverrides(overrides = {}) {
    const allowed = ['seed', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler'];
    return Object.fromEntries(
        allowed
            .filter(key => overrides?.[key] !== undefined)
            .map(key => [key, overrides[key]]),
    );
}

/**
 * Add the settings button to SillyTavern's extensions menu.
 */
function addSettingsButton() {
    if (!_context) return;

    try {
        // Create the wand menu button for opening settings
        const menuItem = document.createElement('div');
        menuItem.id = 'ih46-settings-btn';
        menuItem.classList.add('list-group-item', 'flex-container', 'flexGap5');
        menuItem.setAttribute('data-ih46', '');
        menuItem.tabIndex = 0;
        menuItem.setAttribute('role', 'button');
        menuItem.setAttribute('aria-label', `${EXT_DISPLAY_NAME} - Mở cài đặt`);

        const iconEl = document.createElement('i');
        iconEl.className = 'fa-solid fa-image fa-fw';
        menuItem.appendChild(iconEl);

        const labelEl = document.createElement('span');
        labelEl.textContent = EXT_DISPLAY_NAME;
        menuItem.appendChild(labelEl);

        menuItem.addEventListener('click', openSettings);
        menuItem.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openSettings();
            }
        });

        // Add to extensions menu
        const extensionsMenu = document.getElementById('extensionsMenu');
        if (extensionsMenu) {
            extensionsMenu.appendChild(menuItem);
            _settingsButton = menuItem;
            console.log('[ih46] Settings button added to extensions menu');
        } else {
            console.warn('[ih46] Extensions menu not found, settings button not added');
        }
    } catch (err) {
        console.error('[ih46] Failed to add settings button:', err);
    }
}

/**
 * Open the settings workspace.
 */
async function openSettings() {
    if (!createSettingsUI) {
        // Fallback: try to load module again
        try {
            const uiMod = await import('./ui/app-shell.js');
            createSettingsUI = uiMod.createSettingsUI;
        } catch (e) {
            console.error('[ih46] Settings UI not available');
            alert('Trợ lý tạo ảnh v46: Giao diện cài đặt chưa sẵn sàng.');
            return;
        }
    }

    try {
        await createSettingsUI(_context, { getSettings, updateSettings, replaceWorkflowRegistry });
    } catch (err) {
        console.error('[ih46] Failed to open settings:', err);
    }
}

/**
 * Clean up all resources.
 * Called when extension is disabled or page unloads.
 */
function dispose() {
    if (_disposed) return;
    _disposed = true;

    console.log('[ih46] Disposing...');

    // Remove ST event handlers
    if (_context && _context.eventSource) {
        for (const [eventType, handler] of _stEventHandlers) {
            _context.eventSource.removeListener(eventType, handler);
        }
    }
    _stEventHandlers = [];

    // Cleanup inline panels
    if (cleanupPanels) {
        cleanupPanels();
    }

    // Disconnect message observer
    if (_messageObserver && _messageObserver.disconnect) {
        _messageObserver.disconnect();
    }

    // Dispose generation service
    if (_generationService && _generationService.dispose) {
        _generationService.dispose();
    }

    // Dispose ComfyUI client
    if (_comfyClient && _comfyClient.dispose) {
        _comfyClient.dispose();
    }

    // Remove settings button
    if (_settingsButton && _settingsButton.parentNode) {
        _settingsButton.remove();
    }

    // Cancel running generations and release controllers
    if (_jobManager) {
        _jobManager.dispose('Extension disposed');
        _jobManager = null;
    }
    if (_blockQueue) {
        _blockQueue.dispose('Extension disposed');
        _blockQueue = null;
    }
    if (_streamDetector) {
        _streamDetector.dispose();
        _streamDetector = null;
    }
    _activeStream = null;
    _promptEngine = null;
    _mediaRepository?.clearCache();
    _mediaRepository = null;
    _independentInsertionRuns.clear();
    cancelAllManualPromptRequests('Extension disposed');
    _mediaMigrationRuns.clear();
    _jobOwnerships.clear();
    _jobPersistenceChains.clear();
    _galleryStateSaves.clear();

    // Dispose event bus
    eventBus.disposeAll();

    console.log('[ih46] Disposed successfully');
}

// Register cleanup on page unload
window.addEventListener('beforeunload', dispose);

// Initialize when jQuery is ready (SillyTavern convention)
if (typeof jQuery !== 'undefined') {
    jQuery(async () => {
        await init();
    });
} else {
    // Fallback for non-jQuery environments
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
}
