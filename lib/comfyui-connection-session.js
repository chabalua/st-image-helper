import { ComfyUIClient } from './comfyui-client.js';

export const COMFYUI_CONNECTION_STATUS = Object.freeze({
    UNKNOWN: 'unknown',
    CONNECTING: 'connecting',
    READY: 'ready',
    ERROR: 'error',
});

const EMPTY_STATE = Object.freeze({
    status: COMFYUI_CONNECTION_STATUS.UNKNOWN,
    capabilities: null,
    error: null,
});

/**
 * Normalize either the extension settings object or a runtime connection.
 * @param {object} source
 * @returns {{url: string, auth: string}}
 */
export function getComfyUIConnectionConfig(source = {}) {
    if (typeof source.url === 'string') {
        return {
            url: source.url.replace(/\/+$/, ''),
            auth: String(source.auth || ''),
        };
    }

    const comfyui = source.comfyui || {};
    const protocol = String(comfyui.protocol || 'http').replace(/:$/, '');
    const host = String(comfyui.host || '127.0.0.1');
    const port = String(comfyui.port || '8188');
    return {
        url: `${protocol}://${host}:${port}`,
        auth: String(comfyui.apiKey || ''),
    };
}

export function getActiveWorkflowClassTypes(source = {}) {
    const profile = source.workflows?.[source.activeWorkflowId];
    const workflow = profile?.workflow;
    if (!workflow || typeof workflow !== 'object') return [];
    return [...new Set(
        Object.values(workflow)
            .map(node => String(node?.class_type || '').trim())
            .filter(Boolean),
    )].slice(0, 100);
}

function createFingerprint(config) {
    return `${config.url}\u0000${config.auth}`;
}

function getErrorMessage(error) {
    const detail = String(error?.message || error || '').trim();
    if (!detail || /Không thể kết nối ComfyUI/i.test(detail)) {
        return 'Không thể kết nối ComfyUI. Hãy kiểm tra địa chỉ máy chủ, xác thực rồi thử lại.';
    }
    return `Không thể kết nối ComfyUI: ${detail}`;
}

/**
 * Identify transport/proxy failures without treating workflow validation errors
 * or user cancellation as connection failures.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isLikelyComfyUIConnectionError(error) {
    if (!error || error?.name === 'AbortError') return false;
    const message = String(error?.message || error).toLowerCase();
    return [
        'failed to fetch',
        'fetch failed',
        'networkerror',
        'network error',
        'request timed out',
        'econnrefused',
        'econnreset',
        'enotfound',
        'socket hang up',
        'comfyui error (408)',
        'comfyui error (500)',
        'comfyui error (502)',
        'comfyui error (503)',
        'comfyui error (504)',
    ].some(fragment => message.includes(fragment));
}

export class ComfyUIConnectionSession {
    constructor(client = new ComfyUIClient('/api/sd/comfy')) {
        this.client = client;
        this._state = EMPTY_STATE;
        this._fingerprint = null;
        this._listeners = new Set();
        this._connectPromise = null;
    }

    getSnapshot() {
        return this._state;
    }

    subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        this._listeners.add(listener);
        listener(this._state);
        return () => this._listeners.delete(listener);
    }

    _publish(state) {
        this._state = Object.freeze(state);
        for (const listener of this._listeners) {
            try {
                listener(this._state);
            } catch (error) {
                console.error('[ih46] ComfyUI connection subscriber failed:', error);
            }
        }
    }

    syncSettings(source) {
        const fingerprint = createFingerprint(getComfyUIConnectionConfig(source));
        if (this._fingerprint === null) {
            this._fingerprint = fingerprint;
            return this._state;
        }
        if (fingerprint !== this._fingerprint) {
            this._fingerprint = fingerprint;
            this._connectPromise = null;
            this._publish({ ...EMPTY_STATE });
        }
        return this._state;
    }

    invalidate() {
        this._connectPromise = null;
        this._publish({ ...EMPTY_STATE });
        return this._state;
    }

    connect(source) {
        const config = getComfyUIConnectionConfig(source);
        const fingerprint = createFingerprint(config);
        this.syncSettings(source);

        if (this._connectPromise && fingerprint === this._fingerprint) {
            return this._connectPromise;
        }

        this._fingerprint = fingerprint;
        this._publish({
            status: COMFYUI_CONNECTION_STATUS.CONNECTING,
            capabilities: null,
            error: null,
        });

        const attempt = (async () => {
            try {
                const online = await this.client.ping(config.url, config.auth);
                if (!online) throw new Error('Không thể kết nối ComfyUI');
                const capabilities = await this.client.getCapabilities(
                    config.url,
                    config.auth,
                    getActiveWorkflowClassTypes(source),
                );

                if (this._fingerprint !== fingerprint) return this._state;
                this._publish({
                    status: COMFYUI_CONNECTION_STATUS.READY,
                    capabilities,
                    error: null,
                });
            } catch (error) {
                if (this._fingerprint === fingerprint) {
                    this._publish({
                        status: COMFYUI_CONNECTION_STATUS.ERROR,
                        capabilities: null,
                        error: getErrorMessage(error),
                    });
                }
            } finally {
                if (this._connectPromise === attempt) this._connectPromise = null;
            }
            return this._state;
        })();

        this._connectPromise = attempt;
        return attempt;
    }

    reportConnectionError(error, source) {
        const fingerprint = createFingerprint(getComfyUIConnectionConfig(source));
        if (this._fingerprint !== null && fingerprint !== this._fingerprint) {
            return this._state;
        }
        this._fingerprint = fingerprint;
        this._connectPromise = null;
        this._publish({
            status: COMFYUI_CONNECTION_STATUS.ERROR,
            capabilities: null,
            error: getErrorMessage(error),
        });
        return this._state;
    }
}

let sharedSession = null;

export function getSharedComfyUIConnectionSession() {
    if (!sharedSession) sharedSession = new ComfyUIConnectionSession();
    return sharedSession;
}

export function resetSharedComfyUIConnectionSessionForTests() {
    sharedSession = null;
}
