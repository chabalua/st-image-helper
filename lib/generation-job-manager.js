/**
 * Image Helper v46 — Generation Job Manager
 *
 * Owns generation state transitions, one active job per chat/message, and the
 * AbortController lifecycle. UI and backend services consume job snapshots;
 * controllers never leave this service.
 */

import { GEN_STATE } from './constants.js';
import { createGenerationEventPayload } from './generation-events.js';

const TERMINAL_STATES = new Set([
    GEN_STATE.READY,
    GEN_STATE.ERROR,
    GEN_STATE.CANCELLED,
]);

const ALLOWED_TRANSITIONS = Object.freeze({
    [GEN_STATE.QUEUED]: new Set([
        GEN_STATE.GENERATING,
        GEN_STATE.ERROR,
        GEN_STATE.CANCELLED,
    ]),
    [GEN_STATE.GENERATING]: new Set([
        GEN_STATE.DOWNLOADING,
        GEN_STATE.READY,
        GEN_STATE.ERROR,
        GEN_STATE.CANCELLED,
    ]),
    [GEN_STATE.DOWNLOADING]: new Set([
        GEN_STATE.READY,
        GEN_STATE.ERROR,
        GEN_STATE.CANCELLED,
    ]),
    [GEN_STATE.READY]: new Set(),
    [GEN_STATE.ERROR]: new Set(),
    [GEN_STATE.CANCELLED]: new Set(),
});

export class GenerationJobConflictError extends Error {
    constructor(activeJob) {
        super(`Message ${activeJob.mesId} already has active job ${activeJob.jobId}`);
        this.name = 'GenerationJobConflictError';
        this.code = 'IH46_JOB_CONFLICT';
        this.activeJob = activeJob;
    }
}

export class GenerationJobTransitionError extends Error {
    constructor(jobId, fromState, toState) {
        super(`Invalid generation job transition for ${jobId}: ${fromState} -> ${toState}`);
        this.name = 'GenerationJobTransitionError';
        this.code = 'IH46_INVALID_JOB_TRANSITION';
    }
}

export class GenerationJobManager {
    /**
     * @param {object} [options]
     * @param {(payload: object) => void} [options.onStateChange]
     * @param {() => AbortController} [options.createAbortController]
     * @param {() => number} [options.now]
     */
    constructor(options = {}) {
        this._jobs = new Map();
        this._activeOwners = new Map();
        this._onStateChange = options.onStateChange || (() => {});
        this._createAbortController = options.createAbortController || (() => new AbortController());
        this._now = options.now || (() => Date.now());
    }

    /**
     * Create a queued job. Only one non-terminal job may own a chat/message.
     *
     * @param {object} identity
     * @param {object} [details]
     * @returns {object}
     */
    create(identity, details = {}) {
        const payload = createGenerationEventPayload(identity);
        if (this._jobs.has(payload.jobId)) {
            throw new TypeError(`Generation job already exists: ${payload.jobId}`);
        }

        const ownerKey = makeOwnerKey(payload.chatId, payload.mesId);
        const activeJobId = this._activeOwners.get(ownerKey);
        const activeJob = activeJobId ? this._jobs.get(activeJobId) : null;
        if (activeJob && !TERMINAL_STATES.has(activeJob.state)) {
            throw new GenerationJobConflictError(toSnapshot(activeJob));
        }

        const timestamp = this._now();
        const controller = this._createAbortController();
        const job = {
            ...payload,
            state: GEN_STATE.QUEUED,
            previousState: null,
            createdAt: timestamp,
            updatedAt: timestamp,
            startedAt: null,
            finishedAt: null,
            error: null,
            cancelReason: null,
            details: { ...details },
            controller,
        };

        this._jobs.set(job.jobId, job);
        this._activeOwners.set(ownerKey, job.jobId);
        this._notify(job);
        return toSnapshot(job);
    }

    /**
     * @param {string} jobId
     * @returns {object|null}
     */
    get(jobId) {
        const job = this._jobs.get(String(jobId));
        return job ? toSnapshot(job) : null;
    }

    /**
     * @param {string|number} chatId
     * @param {string|number} mesId
     * @returns {object|null}
     */
    getActiveForMessage(chatId, mesId) {
        const jobId = this._activeOwners.get(makeOwnerKey(chatId, mesId));
        return jobId ? this.get(jobId) : null;
    }

    /**
     * @param {string} jobId
     * @returns {AbortSignal|null}
     */
    getSignal(jobId) {
        return this._jobs.get(String(jobId))?.controller?.signal || null;
    }

    /**
     * @param {string} jobId
     * @param {string} nextState
     * @param {object} [details]
     * @returns {object}
     */
    transition(jobId, nextState, details = {}) {
        const job = this._requireJob(jobId);
        if (job.state === nextState) return toSnapshot(job);

        const allowed = ALLOWED_TRANSITIONS[job.state];
        if (!allowed?.has(nextState)) {
            throw new GenerationJobTransitionError(job.jobId, job.state, nextState);
        }

        const previousState = job.state;
        const timestamp = this._now();
        job.previousState = previousState;
        job.state = nextState;
        job.updatedAt = timestamp;
        job.details = { ...job.details, ...details };

        if (nextState === GEN_STATE.GENERATING && job.startedAt === null) {
            job.startedAt = timestamp;
        }
        if (nextState === GEN_STATE.ERROR) {
            job.error = normalizeError(details.error);
        }
        if (nextState === GEN_STATE.CANCELLED) {
            job.cancelReason = String(details.reason || 'Cancelled by user');
        }
        if (TERMINAL_STATES.has(nextState)) {
            job.finishedAt = timestamp;
            this._release(job);
        }

        this._notify(job);
        return toSnapshot(job);
    }

    /**
     * @param {string} jobId
     * @param {string} [reason]
     * @returns {object}
     */
    cancel(jobId, reason = 'Cancelled by user') {
        const job = this._requireJob(jobId);
        if (TERMINAL_STATES.has(job.state)) return toSnapshot(job);

        if (job.controller && !job.controller.signal.aborted) {
            job.controller.abort(new Error(reason));
        }
        return this.transition(job.jobId, GEN_STATE.CANCELLED, { reason });
    }

    /**
     * @param {string} jobId
     * @param {object} [details]
     * @returns {object}
     */
    complete(jobId, details = {}) {
        return this.transition(jobId, GEN_STATE.READY, details);
    }

    /**
     * @param {string} jobId
     * @param {unknown} error
     * @returns {object}
     */
    fail(jobId, error) {
        const job = this._requireJob(jobId);
        if (job.state === GEN_STATE.CANCELLED || job.controller?.signal.aborted) {
            return job.state === GEN_STATE.CANCELLED
                ? toSnapshot(job)
                : this.cancel(job.jobId, normalizeError(error));
        }
        if (TERMINAL_STATES.has(job.state)) return toSnapshot(job);
        return this.transition(job.jobId, GEN_STATE.ERROR, { error });
    }

    /**
     * Cancel every active job and release all retained records.
     *
     * @param {string} [reason]
     */
    dispose(reason = 'Extension disposed') {
        for (const jobId of [...this._activeOwners.values()]) {
            this.cancel(jobId, reason);
        }
        this._activeOwners.clear();
        this._jobs.clear();
    }

    _requireJob(jobId) {
        const job = this._jobs.get(String(jobId));
        if (!job) throw new TypeError(`Unknown generation job: ${jobId}`);
        return job;
    }

    _release(job) {
        const ownerKey = makeOwnerKey(job.chatId, job.mesId);
        if (this._activeOwners.get(ownerKey) === job.jobId) {
            this._activeOwners.delete(ownerKey);
        }
        job.controller = null;
    }

    _notify(job) {
        this._onStateChange(toSnapshot(job));
    }
}

function makeOwnerKey(chatId, mesId) {
    return `${String(chatId)}\u0000${String(mesId)}`;
}

function normalizeError(error) {
    if (error instanceof Error) return error.message;
    return String(error || 'Unknown generation error');
}

function toSnapshot(job) {
    return {
        jobId: job.jobId,
        retryOfJobId: job.retryOfJobId ?? null,
        mesId: job.mesId,
        chatId: job.chatId,
        swipeId: job.swipeId ?? null,
        messageKey: job.messageKey ?? null,
        blockId: job.blockId ?? null,
        blockIndex: job.blockIndex ?? null,
        bindingId: job.bindingId ?? job.blockId ?? null,
        afterParagraph: job.afterParagraph ?? null,
        insertionIndex: job.insertionIndex ?? null,
        state: job.state,
        previousState: job.previousState,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        error: job.error,
        cancelReason: job.cancelReason,
        details: { ...job.details },
    };
}
