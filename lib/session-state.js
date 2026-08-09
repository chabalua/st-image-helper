/**
 * SessionState — Centralized state management for Image Helper v46.
 * Replaces 20 scattered `let` variables in index.js.
 */

export class SessionState {
    constructor() {
        this.context = null;
        this.comfyClient = null;
        this.generationService = null;
        this.jobManager = null;
        this.blockQueue = null;
        this.promptEngine = null;
        this.mediaRepository = null;
        this.streamDetector = null;
        this.activeStream = null;
        this.streamSequence = 0;
        this.jobOwnerships = new Map();
        this.jobPersistenceChains = new Map();
        this.independentInsertionRuns = new Map();
        this.manualPromptRuns = new Map();
        this.mediaMigrationRuns = new Map();
        this.galleryStateSaves = new Map();
        this.stEventHandlers = [];  // Track ST event subscriptions for cleanup
        this.messageObserver = null;
        this.disposed = false;
        this.initialized = false;
        this.settingsButton = null;

        // UI imports - lazily loaded
        this.createSettingsUI = null;
        this.setupMessageObserver = null;
        this.cleanupPanels = null;
        this.refreshMessagePanels = null;

        // Service imports - lazily loaded
        this.ComfyUIClient = null;
        this.GenerationService = null;
        this.injectComfyRequestHeaders = null;
    }

    /** Reset all mutable state (for extension reload). */
    reset() {
        this.comfyClient = null;
        this.generationService = null;
        this.jobManager = null;
        this.blockQueue = null;
        this.promptEngine = null;
        this.mediaRepository = null;
        this.streamDetector = null;
        this.activeStream = null;
        this.streamSequence = 0;
        this.jobOwnerships.clear();
        this.jobPersistenceChains.clear();
        this.independentInsertionRuns.clear();
        this.manualPromptRuns.clear();
        this.mediaMigrationRuns.clear();
        this.galleryStateSaves.clear();
        this.stEventHandlers = [];
        this.messageObserver = null;
        this.disposed = false;
        this.initialized = false;
        this.settingsButton = null;
    }

    /** Returns true if the extension has been disposed. */
    isDisposed() {
        return this.disposed;
    }

    /** Mark the extension as disposed and reset state. */
    markDisposed() {
        this.disposed = true;
        this.reset();
    }
}

/** Singleton instance used by all modules. */
export const sessionState = new SessionState();
