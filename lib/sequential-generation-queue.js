/**
 * Image Helper v46 — extension-lifetime sequential block queue.
 *
 * The queue owns ordering and deduplication only. GenerationJobManager remains
 * the authority for each ComfyUI job, cancellation signal, and persisted state.
 */

import { GEN_STATE } from './constants.js';

const TERMINAL_STATES = new Set([
    GEN_STATE.READY,
    GEN_STATE.ERROR,
    GEN_STATE.CANCELLED,
]);

export class SequentialGenerationQueue {
    /**
     * @param {object} options
     * @param {(task: object, signal: AbortSignal) => Promise<unknown>} options.worker
     * @param {(task: object) => void} [options.onStateChange]
     * @param {() => number} [options.getDelayMs]
     * @param {(delayMs: number) => Promise<void>} [options.wait]
     */
    constructor(options = {}) {
        if (typeof options.worker !== 'function') {
            throw new TypeError('Sequential generation queue requires a worker');
        }
        this._worker = options.worker;
        this._onStateChange = options.onStateChange || (() => {});
        this._getDelayMs = options.getDelayMs || (() => 0);
        this._wait = options.wait || defaultWait;
        this._items = new Map();
        this._order = [];
        this._drainPromise = null;
        this._disposed = false;
    }

    /**
     * @param {object} task
     * @returns {object}
     */
    enqueue(task) {
        if (this._disposed) throw new Error('Sequential generation queue is disposed');
        const id = normalizeId(task?.id, 'id');
        if (this._items.has(id)) return snapshot(this._items.get(id));

        const controller = new AbortController();
        const item = {
            ...task,
            id,
            chatId: normalizeId(task.chatId, 'chatId'),
            mesId: normalizeId(task.mesId, 'mesId'),
            blockId: normalizeId(task.blockId, 'blockId'),
            state: GEN_STATE.QUEUED,
            result: null,
            error: null,
            cancelReason: null,
            controller,
        };
        this._items.set(id, item);
        this._order.push(id);
        this._notify(item);
        return snapshot(item);
    }

    /**
     * Drain all queued items in insertion order. Multiple calls share one run.
     * A failed item does not prevent later blocks from running.
     *
     * @returns {Promise<object[]>}
     */
    drain() {
        if (this._disposed) return Promise.resolve([]);
        if (this._drainPromise) return this._drainPromise;

        this._drainPromise = this._run()
            .finally(() => {
                this._drainPromise = null;
            });
        return this._drainPromise;
    }

    /**
     * @param {(task: object) => boolean} predicate
     * @param {string} [reason]
     * @returns {object[]}
     */
    cancelWhere(predicate, reason = 'Cancelled') {
        const cancelled = [];
        for (const item of this._items.values()) {
            if (TERMINAL_STATES.has(item.state) || !predicate(snapshot(item))) continue;
            item.cancelReason = String(reason);
            item.state = GEN_STATE.CANCELLED;
            if (!item.controller.signal.aborted) {
                item.controller.abort(new Error(item.cancelReason));
            }
            this._notify(item);
            cancelled.push(snapshot(item));
        }
        return cancelled;
    }

    /**
     * Remove matching retained tasks after cancelling active work.
     *
     * @param {(task: object) => boolean} predicate
     * @param {string} [reason]
     */
    clearWhere(predicate, reason = 'Queue entry invalidated') {
        this.cancelWhere(predicate, reason);
        const removed = new Set();
        for (const [id, item] of this._items.entries()) {
            if (!predicate(snapshot(item))) continue;
            this._items.delete(id);
            removed.add(id);
        }
        this._order = this._order.filter(id => !removed.has(id));
    }

    snapshot() {
        return this._order
            .map(id => this._items.get(id))
            .filter(Boolean)
            .map(snapshot);
    }

    dispose(reason = 'Extension disposed') {
        if (this._disposed) return;
        this.cancelWhere(() => true, reason);
        this._items.clear();
        this._order = [];
        this._disposed = true;
    }

    async _run() {
        const processed = [];
        while (!this._disposed) {
            const item = this._order
                .map(id => this._items.get(id))
                .find(candidate => candidate?.state === GEN_STATE.QUEUED);
            if (!item) break;

            item.state = GEN_STATE.GENERATING;
            this._notify(item);
            try {
                const result = await this._worker(snapshot(item), item.controller.signal);
                if (item.state !== GEN_STATE.CANCELLED) {
                    item.result = result ?? null;
                    item.state = GEN_STATE.READY;
                    this._notify(item);
                }
            } catch (error) {
                if (item.controller.signal.aborted || item.state === GEN_STATE.CANCELLED) {
                    item.state = GEN_STATE.CANCELLED;
                    item.cancelReason ||= error instanceof Error ? error.message : String(error);
                } else {
                    item.state = GEN_STATE.ERROR;
                    item.error = error instanceof Error ? error.message : String(error);
                }
                this._notify(item);
            }
            processed.push(snapshot(item));

            const hasMore = this._order.some(id => this._items.get(id)?.state === GEN_STATE.QUEUED);
            const delayMs = Math.max(0, Number(this._getDelayMs()) || 0);
            if (hasMore && delayMs > 0 && !this._disposed) {
                await this._wait(delayMs);
            }
        }
        return processed;
    }

    _notify(item) {
        this._onStateChange(snapshot(item));
    }
}

function snapshot(item) {
    const plain = Object.fromEntries(
        Object.entries(item).filter(([key]) => key !== 'controller'),
    );
    return {
        ...plain,
        block: plain.block ? { ...plain.block } : plain.block,
    };
}

function normalizeId(value, name) {
    if (value === undefined || value === null || String(value).trim() === '') {
        throw new TypeError(`Sequential generation task requires ${name}`);
    }
    return String(value);
}

function defaultWait(delayMs) {
    return new Promise(resolve => setTimeout(resolve, delayMs));
}
