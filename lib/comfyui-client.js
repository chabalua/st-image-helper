/**
 * Image Helper v46 — ComfyUI Client
 *
 * Client for communicating with the SillyTavern stable-diffusion server proxy routes
 * (/api/sd/comfy/*) instead of direct browser CORS.
 * Features: Request/error/timeout/cancel handling, normalized returned image assets.
 */

let getRequestHeaders = null;
export const REQUEST_HEADERS_MODULE_PATH = '../../../../../script.js';

export function injectGetRequestHeaders(fn) {
    getRequestHeaders = fn;
}

async function resolveRequestHeaders() {
    if (getRequestHeaders) return getRequestHeaders();
    const script = await import(REQUEST_HEADERS_MODULE_PATH);
    return script.getRequestHeaders();
}

const LOG_TAG = '[ih46:comfy-client]';

/**
 * @typedef {object} ComfyImageResult
 * @property {string} base64 - Base64 encoded image data (without data:image/png;base64, prefix)
 * @property {string} [format]
 * @property {string} [seed]
 */

export class ComfyUIClient {
    /**
     * @param {string} baseUrl - The base URL for the comfy proxy (default: '/api/sd/comfy')
     */
    constructor(baseUrl = '/api/sd/comfy') {
        this.baseUrl = baseUrl;
    }

    /**
     * Internal fetch helper with timeout and abort support.
     * @param {string} endpoint - The endpoint to append to the base URL
     * @param {object} payload - The JSON payload to send
     * @param {AbortSignal} [signal] - Optional AbortSignal for cancellation
     * @param {number} [timeoutMs=60000] - Request timeout in milliseconds
     * @param {boolean} [parseJson=true] - Whether the response body is JSON
     * @returns {Promise<any>}
     */
    async _post(endpoint, payload, signal, timeoutMs = 60000, parseJson = true) {
        const url = `${this.baseUrl}${endpoint}`;

        let timeoutId;
        const abortController = new AbortController();
        const combinedSignal = signal ? this._combineSignals(signal, abortController.signal) : abortController.signal;

        if (timeoutMs > 0) {
            timeoutId = setTimeout(() => abortController.abort(new Error('Request timed out')), timeoutMs);
        }

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: await resolveRequestHeaders(),
                body: JSON.stringify(payload),
                signal: combinedSignal,
            });

            if (!response.ok) {
                let errorText;
                try {
                    errorText = await response.text();
                } catch (e) {
                    errorText = response.statusText;
                }
                throw new Error(`ComfyUI Error (${response.status}): ${errorText}`);
            }

            return parseJson ? await response.json() : await response.text();
        } catch (error) {
            console.error(`${LOG_TAG} Error fetching ${url}:`, error);
            throw error;
        } finally {
            if (timeoutId) {
                clearTimeout(timeoutId);
            }
        }
    }

    /**
     * Consume a newline-delimited JSON response while it is still arriving.
     * @param {string} endpoint
     * @param {object} payload
     * @param {AbortSignal|null} signal
     * @param {number} timeoutMs
     * @param {(event: object) => void} [onEvent]
     * @returns {Promise<object>}
     */
    async _postStream(endpoint, payload, signal, timeoutMs, onEvent) {
        const url = `${this.baseUrl}${endpoint}`;
        let timeoutId;
        const abortController = new AbortController();
        const combinedSignal = signal
            ? this._combineSignals(signal, abortController.signal)
            : abortController.signal;

        if (timeoutMs > 0) {
            timeoutId = setTimeout(() => abortController.abort(new Error('Request timed out')), timeoutMs);
        }

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: await resolveRequestHeaders(),
                body: JSON.stringify(payload),
                signal: combinedSignal,
            });
            if (!response.ok) {
                const errorText = await response.text().catch(() => response.statusText);
                throw new Error(`ComfyUI Error (${response.status}): ${errorText}`);
            }

            // Keep compatibility with simple proxy mocks and non-streaming adapters.
            if (!response.body?.getReader) return response.json();

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            let result = null;
            const consumeLine = (line) => {
                if (!line.trim()) return;
                const event = JSON.parse(line);
                if (event.type === 'error') {
                    throw new Error(event.message || 'ComfyUI generation failed.');
                }
                if (event.type === 'result') result = event;
                else onEvent?.(event);
            };

            while (true) {
                const { value, done } = await reader.read();
                buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() || '';
                for (const line of lines) consumeLine(line);
                if (done) break;
            }
            consumeLine(buffer);
            if (!result) throw new Error('ComfyUI progress stream ended without an image.');
            return result;
        } catch (error) {
            console.error(`${LOG_TAG} Error fetching ${url}:`, error);
            throw error;
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    }

    /**
     * Combine two abort signals.
     */
    _combineSignals(signal1, signal2) {
        const controller = new AbortController();
        const onAbort = () => controller.abort(signal1.reason || signal2.reason);

        if (signal1.aborted) return signal1;
        if (signal2.aborted) return signal2;

        signal1.addEventListener('abort', onAbort, { once: true });
        signal2.addEventListener('abort', onAbort, { once: true });

        return controller.signal;
    }

    /**
     * Ping the ComfyUI server to check connection.
     * @param {string} url - Target comfy server URL
     * @param {string} auth - Basic auth string
     * @returns {Promise<boolean>}
     */
    async ping(url, auth) {
        try {
            await this._post('/ping', { url, auth }, null, 10000, false);
            return true;
        } catch (error) {
            return false;
        }
    }

    /**
     * Get the live ComfyUI inventory and numeric input constraints.
     * @param {string} url
     * @param {string} auth
     * @returns {Promise<{
     *   server: object,
     *   models: any[],
     *   checkpoints: string[],
     *   unets: string[],
     *   clips: string[],
     *   clipTypes: string[],
     *   vaes: string[],
     *   loras: string[],
     *   samplers: string[],
     *   schedulers: string[],
     *   limits: object
     * }>}
     */
    async getCapabilities(url, auth) {
        return this._post('/capabilities', { url, auth }, null, 30000);
    }

    /**
     * Get available models.
     * @param {string} url
     * @param {string} auth
     * @returns {Promise<any[]>}
     */
    async getDiffusionModels(url, auth) {
        return this._post('/models', { url, auth });
    }

    /**
     * Get available vaes.
     * @param {string} url
     * @param {string} auth
     * @returns {Promise<string[]>}
     */
    async getVae(url, auth) {
        return this._post('/vaes', { url, auth });
    }

    /**
     * Get available samplers.
     * @param {string} url
     * @param {string} auth
     * @returns {Promise<string[]>}
     */
    async getSamplers(url, auth) {
        return this._post('/samplers', { url, auth });
    }

    /**
     * Get available schedulers.
     * @param {string} url
     * @param {string} auth
     * @returns {Promise<string[]>}
     */
    async getSchedulers(url, auth) {
        return this._post('/schedulers', { url, auth });
    }

    /**
     * Generate images from a workflow.
     * @param {string} url - ComfyUI Server URL
     * @param {string} auth - ComfyUI Basic Auth
     * @param {object} workflow - The parsed, materialized, and patched ComfyUI workflow JSON object
     * @param {AbortSignal} [signal] - Abort signal for cancelling generation
     * @param {number} [timeoutMs=300000] - Generation timeout (default 5 minutes)
     * @param {(event: object) => void} [onProgress] - Streaming progress callback
     * @returns {Promise<ComfyImageResult[]>}
     */
    async generate(url, auth, workflow, signal = null, timeoutMs = 300000, onProgress = null) {
        const payload = {
            url,
            auth,
            prompt: JSON.stringify({ prompt: workflow }),
        };

        const result = await this._postStream(
            '/generate-stream',
            payload,
            signal,
            timeoutMs,
            onProgress,
        );
        return this._normalizeResponse(result);
    }

    /**
     * Normalize the diverse image responses from the proxy into a standard format.
     * @param {any} result
     * @returns {ComfyImageResult[]}
     */
    _normalizeResponse(result) {
        if (!result || typeof result !== 'object') {
            throw new Error('Invalid response from ComfyUI generation proxy.');
        }

        const images = [];

        // Handle format + data output from proxy { format, data } as requested
        if (typeof result.data === 'string' && typeof result.format === 'string') {
            images.push({
                base64: result.data.replace(/^data:image\/(png|jpeg|webp);base64,/, ''),
                format: result.format,
            });
            return images;
        }

        throw new Error('ComfyUI proxy returned an unrecognized format (no format/data).');
    }
}
