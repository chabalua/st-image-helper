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

import { EXT_DISPLAY_NAME, EXT_VERSION, EVENTS } from './lib/constants.js';
import { initStore, getSettings, updateSettings, replaceWorkflowRegistry } from './lib/store.js';
import * as eventBus from './lib/events.js';
import {
    createGenerationEventPayload,
    targetsCurrentGeneration,
} from './lib/generation-events.js';
import { GenerationJobManager } from './lib/generation-job-manager.js';
import {
    captureMessageOwnership,
    requireOwnedMessage,
} from './lib/message-ownership.js';
import { parseImgGenBlocks } from './lib/img-gen-parser.js';
import { SequentialGenerationQueue } from './lib/sequential-generation-queue.js';
import { StreamingImgGenDetector } from './lib/streaming-img-gen-detector.js';
import { getSharedComfyUIConnectionSession } from './lib/comfyui-connection-session.js';
import {
    createMediaRepository,
    migrateCurrentChatMedia as doMigrateCurrentChatMedia,
} from './lib/media-migration-coordinator.js';
import { createPanelCoordinator } from './lib/panel-coordinator.js';
import { createInsertionCoordinator } from './lib/insertion-coordinator.js';
import { createGenerationOrchestrator } from './lib/generation-orchestrator.js';
import { refreshHostContextSnapshot } from './lib/live-host-context.js';
import { hasGenerationBinding } from './lib/chat-image-bindings.js';
import { processReceivedMessage } from './lib/message-received-handler.js';

// UI imports - these will be available after UI agent completes
let createSettingsUI, setupMessageObserver, cleanupPanels, refreshMessagePanels;

// Service imports - available after service agents complete
let ComfyUIClient, GenerationService, injectComfyRequestHeaders;

// State
let _context = null;
let _getContext = null;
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
let _panelCoordinator = null;
let _insertionCoordinator = null;
let _genOrchestrator = null;

/**
 * Pull the current card/chat snapshot from SillyTavern while preserving the
 * object identity already injected into long-lived Image Helper services.
 */
function refreshHostContext() {
    try {
        _context = refreshHostContextSnapshot(_context, _getContext);
    } catch (error) {
        console.warn('[ih46] Could not refresh SillyTavern context:', error?.message || error);
    }
    return _context;
}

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
        _getContext = getContext;
        _context = refreshHostContext();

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

        // Initialize panel coordinator with dependency injection
        _panelCoordinator = createPanelCoordinator({
            context: _context,
            mediaRepository: _mediaRepository,
            galleryStateSaves: _galleryStateSaves,
            commitOwnedPromptMessage,
            buildPromptExtra,
            queueMessageBlocks,
        });

        // Initialize insertion coordinator with dependency injection
        _insertionCoordinator = createInsertionCoordinator({
            context: _context,
            getSettings,
            updateSettings,
            promptEngine: { get current() { return _promptEngine; }, set current(v) { _promptEngine = v; } },
            independentInsertionRuns: _independentInsertionRuns,
            manualPromptRuns: _manualPromptRuns,
            queueMessageBlocks,
            commitOwnedPromptMessage,
            buildPromptExtra,
            getImgGenTags,
            cancelOwnedJobsForBlocks,
            cleanupRemovedMedia,
            notifyUser: _panelCoordinator.notifyUser,
        });

        // Initialize generation orchestrator with state proxy
        _genOrchestrator = createGenerationOrchestrator({
            state: {
                get context() { return _context; },
                get comfyClient() { return _comfyClient; },
                set comfyClient(v) { _comfyClient = v; },
                get generationService() { return _generationService; },
                set generationService(v) { _generationService = v; },
                get jobManager() { return _jobManager; },
                get blockQueue() { return _blockQueue; },
                get promptEngine() { return _promptEngine; },
                set promptEngine(v) { _promptEngine = v; },
                get mediaRepository() { return _mediaRepository; },
                get streamDetector() { return _streamDetector; },
                get activeStream() { return _activeStream; },
                set activeStream(v) { _activeStream = v; },
                get streamSequence() { return _streamSequence; },
                set streamSequence(v) { _streamSequence = v; },
                jobOwnerships: _jobOwnerships,
                jobPersistenceChains: _jobPersistenceChains,
            },
            getSettings,
            queueMessageBlocks,
            initMediaRepository,
            initJobManager,
            initStreamingDetector,
            GenerationService,
        });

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
                getQueueTask: getPanelQueueTask,
                getRuntimeJob: getPanelRuntimeJob,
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
    _mediaRepository = createMediaRepository(_context);
}

async function migrateCurrentChatMedia() {
    return doMigrateCurrentChatMedia(_context, _mediaRepository, _mediaMigrationRuns);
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
            retryOfJobId: task.retryOfJobId,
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

function runGeneration(mesId, options = {}) {
    void triggerGeneration(mesId, null, null, options).catch((error) => {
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
        if (
            options.force !== true
            && hasGenerationBinding(ownership.messageRef, block.blockId)
        ) continue;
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
            retryOfJobId: options.retryOfJobId || null,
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

function getPanelQueueTask({ mesId, bindingId }) {
    if (!_blockQueue) return null;
    let ownership;
    try {
        ownership = captureMessageOwnership(_context, mesId);
    } catch {
        return null;
    }
    const tasks = _blockQueue.snapshot();
    for (let index = tasks.length - 1; index >= 0; index -= 1) {
        const task = tasks[index];
        if (
            String(task.chatId) === String(ownership.chatId)
            && String(task.mesId) === String(ownership.mesId)
            && String(task.swipeId ?? '0') === String(ownership.swipeId ?? '0')
            && String(task.bindingId || task.blockId) === String(bindingId)
        ) {
            return task;
        }
    }
    return null;
}

function getPanelRuntimeJob({ jobId }) {
    if (!jobId || !_jobManager) return null;
    return _jobManager.get(jobId);
}

// Insertion handler delegation — implemented in lib/insertion-coordinator.js
async function processIndependentInsertions(mesId) { return _insertionCoordinator.processIndependentInsertions(mesId); }
async function handleManualPromptRequest(mesId) { return _insertionCoordinator.handleManualPromptRequest(mesId); }
function cancelManualPromptRequest(mesId) { return _insertionCoordinator.cancelManualPromptRequest(mesId); }
function cancelAllManualPromptRequests(reason) { return _insertionCoordinator.cancelAllManualPromptRequests(reason); }
function getCurrentSwipeText(message) { return _insertionCoordinator.getCurrentSwipeText(message); }
function setCurrentSwipeText(message, text) { return _insertionCoordinator.setCurrentSwipeText(message, text); }
function restoreCurrentSwipeText(message, previous) { return _insertionCoordinator.restoreCurrentSwipeText(message, previous); }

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

// Panel handler delegation — implemented in lib/panel-coordinator.js
function getPanelRawPrompt(target) { return _panelCoordinator.getPanelRawPrompt(target); }
async function handlePanelGenerate(target) { return _panelCoordinator.handlePanelGenerate(target); }
async function handlePanelEditPrompt(target) { return _panelCoordinator.handlePanelEditPrompt(target); }
async function handlePanelCopyPrompt(target) { return _panelCoordinator.handlePanelCopyPrompt(target); }
function handlePanelActiveImageChange(target) { return _panelCoordinator.handlePanelActiveImageChange(target); }
async function handlePanelDeleteActiveImage(target) { return _panelCoordinator.handlePanelDeleteActiveImage(target); }
async function handlePanelDeleteAllImages(target) { return _panelCoordinator.handlePanelDeleteAllImages(target); }
async function handlePanelDeleteBlock(target) { return _panelCoordinator.handlePanelDeleteBlock(target); }
async function cleanupRemovedMedia(mediaList) { return _panelCoordinator.cleanupRemovedMedia(mediaList); }

// Generation orchestrator delegation — implemented in lib/generation-orchestrator.js
async function handleStreamingBlocksReady(payload) { return _genOrchestrator.handleStreamingBlocksReady(payload); }
function beginStreamingGeneration(type) { return _genOrchestrator.beginStreamingGeneration(type); }
function ingestStreamingSnapshot(streamText) { return _genOrchestrator.ingestStreamingSnapshot(streamText); }
function resetStreamingGeneration() { return _genOrchestrator.resetStreamingGeneration(); }
function cancelOwnedJobsForBlocks(ownership, blockIds, reason) { return _genOrchestrator.cancelOwnedJobsForBlocks(ownership, blockIds, reason); }
function cancelAllOwnedJobs(reason) { return _genOrchestrator.cancelAllOwnedJobs(reason); }
function invalidateOwnedJobsForMessage(mesId, reason) { return _genOrchestrator.invalidateOwnedJobsForMessage(mesId, reason); }
function emitStoredGenerationPanels() { return _genOrchestrator.emitStoredGenerationPanels(); }

/**
 * Wire SillyTavern event handlers with tracking for cleanup.
 */
function wireSTEvents() {
    if (!_context || !_context.eventSource) return;

    const { eventSource, eventTypes } = _context;

    // Character changed
    const onCharChanged = () => {
        refreshHostContext();
        console.debug('[ih46] Character changed, refreshing state');
        eventBus.emit(EVENTS.CHARACTER_RESOLVED);
    };
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, onCharChanged);
    _stEventHandlers.push([eventTypes.CHARACTER_MESSAGE_RENDERED, onCharChanged]);

    // Chat changed
    const onChatChanged = () => {
        refreshHostContext();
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
    const onMessageReceived = async (mesId) => processReceivedMessage(mesId, {
        refreshContext: refreshHostContext,
        readSettings: getSettings,
        queueBlocks: queueMessageBlocks,
        processInsertions: processIndependentInsertions,
        afterQueue: () => {
            _streamDetector?.resetWhere(session => (
                String(session.metadata?.mesId) === String(mesId)
            ));
            if (_activeStream?.sessionId && !_streamDetector?.snapshot().some(
                session => session.sessionId === _activeStream.sessionId,
            )) {
                _activeStream = null;
            }
        },
    });
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
    _stEventHandlers.push([eventTypes.MESSAGE_RECEIVED, onMessageReceived]);

    const onGenerationStarted = (type) => {
        refreshHostContext();
        const settings = getSettings();
        if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;
        beginStreamingGeneration(type);
    };
    eventSource.on(eventTypes.GENERATION_STARTED, onGenerationStarted);
    _stEventHandlers.push([eventTypes.GENERATION_STARTED, onGenerationStarted]);

    const onStreamTokenReceived = (text) => {
        refreshHostContext();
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
                retryOfJobId: data.jobId,
            });
            if (result.queuedCount === 0) {
                console.warn(`[ih46] Retry skipped because IMG_GEN block ${data.blockId} is unavailable`);
            }
        } else {
            runGeneration(data.mesId, { retryOfJobId: data.jobId });
        }
    });

    eventBus.on(EVENTS.GENERATION_CANCEL, (data) => {
        void handleGenerationCancel(data).catch((error) => {
            console.error('[ih46] Unexpected cancellation error:', error);
        });
    });

    const onMessageSwiped = (mesId) => {
        refreshHostContext();
        resetStreamingGeneration();
        cancelManualPromptRequest(mesId);
        invalidateOwnedJobsForMessage(mesId, 'Message swipe changed');
    };
    eventSource.on(eventTypes.MESSAGE_SWIPED, onMessageSwiped);
    _stEventHandlers.push([eventTypes.MESSAGE_SWIPED, onMessageSwiped]);

    const onMessageUpdated = (mesId) => {
        refreshHostContext();
        cancelManualPromptRequest(mesId);
        _streamDetector?.resetWhere(session => (
            String(session.metadata?.mesId) === String(mesId)
        ));
        invalidateOwnedJobsForMessage(mesId, 'Message content changed');
    };
    eventSource.on(eventTypes.MESSAGE_UPDATED, onMessageUpdated);
    _stEventHandlers.push([eventTypes.MESSAGE_UPDATED, onMessageUpdated]);

    const onSwipeDeleted = (data) => {
        refreshHostContext();
        resetStreamingGeneration();
        invalidateOwnedJobsForMessage(data?.messageId, 'Message swipe deleted');
    };
    eventSource.on(eventTypes.MESSAGE_SWIPE_DELETED, onSwipeDeleted);
    _stEventHandlers.push([eventTypes.MESSAGE_SWIPE_DELETED, onSwipeDeleted]);

    const onMessageDeleted = () => {
        refreshHostContext();
        resetStreamingGeneration();
        cancelAllManualPromptRequests('Message deleted');
        cancelAllOwnedJobs('Message deleted');
    };
    eventSource.on(eventTypes.MESSAGE_DELETED, onMessageDeleted);
    _stEventHandlers.push([eventTypes.MESSAGE_DELETED, onMessageDeleted]);

    console.log('[ih46] SillyTavern events wired');
}

// Generation control delegation — implemented in lib/generation-orchestrator.js
async function handleGenerationCancel(data) { return _genOrchestrator.handleGenerationCancel(data); }
async function triggerGeneration(mesId, queuedBlock, queueSignal, jobOptions) { return _genOrchestrator.triggerGeneration(mesId, queuedBlock, queueSignal, jobOptions); }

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
        const liveContext = refreshHostContext();
        await createSettingsUI(liveContext, { getSettings, updateSettings, replaceWorkflowRegistry });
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
    _getContext = null;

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
