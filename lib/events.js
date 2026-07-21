/**
 * Image Helper v46 — Internal Event Bus
 * Namespaced event system that doesn't leak to SillyTavern's eventSource.
 * Provides clean teardown on dispose.
 */

const _listeners = new Map();
let _disposed = false;

/**
 * Register an event handler.
 * @param {string} event - Namespaced event name
 * @param {Function} handler - Callback function
 * @returns {Function} Unsubscribe function
 */
export function on(event, handler) {
    if (_disposed) {
        console.warn(`[ih46] Event bus disposed, ignoring on("${event}")`);
        return () => {};
    }
    if (!_listeners.has(event)) {
        _listeners.set(event, new Set());
    }
    _listeners.get(event).add(handler);
    return () => off(event, handler);
}

/**
 * Register a one-time event handler.
 * @param {string} event
 * @param {Function} handler
 * @returns {Function} Unsubscribe function
 */
export function once(event, handler) {
    const wrapper = (...args) => {
        off(event, wrapper);
        handler(...args);
    };
    return on(event, wrapper);
}

/**
 * Remove an event handler.
 * @param {string} event
 * @param {Function} handler
 */
export function off(event, handler) {
    const handlers = _listeners.get(event);
    if (handlers) {
        handlers.delete(handler);
        if (handlers.size === 0) {
            _listeners.delete(event);
        }
    }
}

/**
 * Emit an event.
 * @param {string} event
 * @param  {...any} args
 */
export function emit(event, ...args) {
    if (_disposed) return;
    const handlers = _listeners.get(event);
    if (handlers) {
        for (const handler of handlers) {
            try {
                handler(...args);
            } catch (err) {
                console.error(`[ih46] Error in event handler for "${event}":`, err);
            }
        }
    }
}

/**
 * Remove all listeners. Called on extension dispose.
 */
export function disposeAll() {
    _disposed = true;
    _listeners.clear();
}

/**
 * Re-enable the event bus after dispose (for re-init scenarios).
 */
export function reset() {
    _disposed = false;
    _listeners.clear();
}

export default { on, once, off, emit, disposeAll, reset };
