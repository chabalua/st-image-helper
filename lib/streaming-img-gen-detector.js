/**
 * Debounced detector for complete IMG_GEN blocks in cumulative SillyTavern
 * streaming snapshots.
 *
 * STREAM_TOKEN_RECEIVED carries the complete generated text so far. This
 * detector never enqueues an incomplete block, and once a complete block is
 * pending it does not restart the debounce for every later prose token.
 */

import { parseImgGenBlocks } from './img-gen-parser.js';

const DEFAULT_DEBOUNCE_MS = 350;
const MAX_DEBOUNCE_MS = 5000;

export class StreamingImgGenDetector {
    constructor({
        onBlocksReady,
        getDebounceMs = () => DEFAULT_DEBOUNCE_MS,
        setTimer = (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
        clearTimer = timerId => globalThis.clearTimeout(timerId),
        onError = error => console.error('[ih46] Streaming detector callback failed:', error),
    } = {}) {
        if (typeof onBlocksReady !== 'function') {
            throw new TypeError('Streaming detector requires onBlocksReady');
        }
        this._onBlocksReady = onBlocksReady;
        this._getDebounceMs = getDebounceMs;
        this._setTimer = setTimer;
        this._clearTimer = clearTimer;
        this._onError = onError;
        this._sessions = new Map();
        this._disposed = false;
    }

    /**
     * Ingest a cumulative source snapshot for one generation session.
     *
     * @param {{
     *   sessionId: string,
     *   sourceText: string,
     *   metadata?: object,
     *   startTag?: string,
     *   endTag?: string,
     * }} input
     * @returns {object}
     */
    ingest(input) {
        if (this._disposed) return { accepted: false, reason: 'disposed' };
        const sessionId = normalizeSessionId(input?.sessionId);
        const sourceText = String(input?.sourceText || '');
        const session = this._getOrCreateSession(sessionId);
        session.sourceText = sourceText;
        session.metadata = { ...(input?.metadata || {}) };
        session.startTag = input?.startTag;
        session.endTag = input?.endTag;

        const parsed = parseImgGenBlocks(sourceText, {
            startTag: session.startTag,
            endTag: session.endTag,
        });
        const readyIds = new Set(
            parsed.blocks
                .filter(block => block.valid && block.shouldGenerate)
                .map(block => block.blockId),
        );

        for (const blockId of session.pending) {
            if (!readyIds.has(blockId)) session.pending.delete(blockId);
        }

        let newBlockCount = 0;
        for (const blockId of readyIds) {
            if (session.emitted.has(blockId) || session.pending.has(blockId)) continue;
            session.pending.add(blockId);
            newBlockCount += 1;
        }

        if (session.pending.size === 0) {
            this._cancelTimer(session);
        } else if (session.timer === null) {
            const delayMs = normalizeDebounceMs(this._getDebounceMs());
            session.timer = this._setTimer(() => {
                session.timer = null;
                this._flush(sessionId);
            }, delayMs);
        }

        return {
            accepted: true,
            sessionId,
            newBlockCount,
            pendingCount: session.pending.size,
            completeBlockCount: parsed.blocks.length,
            pendingBlock: parsed.pendingBlock,
            diagnostics: parsed.diagnostics,
        };
    }

    reset(sessionId) {
        const normalized = normalizeSessionId(sessionId);
        const session = this._sessions.get(normalized);
        if (!session) return false;
        this._cancelTimer(session);
        this._sessions.delete(normalized);
        return true;
    }

    resetWhere(predicate) {
        let count = 0;
        for (const [sessionId, session] of this._sessions.entries()) {
            if (!predicate(snapshotSession(session))) continue;
            this._cancelTimer(session);
            this._sessions.delete(sessionId);
            count += 1;
        }
        return count;
    }

    resetAll() {
        for (const session of this._sessions.values()) this._cancelTimer(session);
        const count = this._sessions.size;
        this._sessions.clear();
        return count;
    }

    snapshot() {
        return Array.from(this._sessions.values(), snapshotSession);
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this.resetAll();
    }

    _getOrCreateSession(sessionId) {
        let session = this._sessions.get(sessionId);
        if (session) return session;
        session = {
            sessionId,
            sourceText: '',
            metadata: {},
            startTag: undefined,
            endTag: undefined,
            emitted: new Set(),
            pending: new Set(),
            timer: null,
        };
        this._sessions.set(sessionId, session);
        return session;
    }

    _flush(sessionId) {
        if (this._disposed) return;
        const session = this._sessions.get(sessionId);
        if (!session || session.pending.size === 0) return;

        const parsed = parseImgGenBlocks(session.sourceText, {
            startTag: session.startTag,
            endTag: session.endTag,
        });
        const blocks = parsed.blocks.filter(block => (
            block.valid
            && block.shouldGenerate
            && session.pending.has(block.blockId)
            && !session.emitted.has(block.blockId)
        ));
        session.pending.clear();
        if (blocks.length === 0) return;
        for (const block of blocks) session.emitted.add(block.blockId);

        const payload = {
            sessionId,
            metadata: { ...session.metadata },
            sourceText: session.sourceText,
            blocks,
            pendingBlock: parsed.pendingBlock,
            diagnostics: parsed.diagnostics,
        };
        Promise.resolve(this._onBlocksReady(payload)).catch(this._onError);
    }

    _cancelTimer(session) {
        if (session.timer === null) return;
        this._clearTimer(session.timer);
        session.timer = null;
    }
}

function normalizeSessionId(value) {
    if (value === undefined || value === null || String(value).trim() === '') {
        throw new TypeError('Streaming detector requires sessionId');
    }
    return String(value);
}

function normalizeDebounceMs(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return DEFAULT_DEBOUNCE_MS;
    return Math.min(Math.round(number), MAX_DEBOUNCE_MS);
}

function snapshotSession(session) {
    return {
        sessionId: session.sessionId,
        sourceText: session.sourceText,
        metadata: { ...session.metadata },
        emittedBlockIds: Array.from(session.emitted),
        pendingBlockIds: Array.from(session.pending),
        debouncePending: session.timer !== null,
    };
}
