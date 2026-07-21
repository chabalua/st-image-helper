const DEFAULT_TIMEOUT = 120000;
const MAX_TIMEOUT = 120000;
const ERROR_BODY_LIMIT = 240;

export class IndependentLlmApiError extends Error {
    constructor(message, code, options = {}) {
        super(message, options.cause ? { cause: options.cause } : undefined);
        this.name = 'IndependentLlmApiError';
        this.code = code;
        this.status = options.status ?? null;
    }
}

export class OpenAICompatibleLlmAdapter {
    constructor({ fetchImpl = globalThis.fetch } = {}) {
        if (typeof fetchImpl !== 'function') {
            throw new TypeError('OpenAI-compatible adapter requires fetch');
        }
        // Native window.fetch requires Window as its receiver in some browsers.
        this.fetchImpl = fetchImpl.bind(globalThis);
    }

    /**
     * Discover models exposed by an OpenAI-compatible provider.
     * @param {object} request
     * @returns {Promise<Array<{id: string, ownedBy: string|null}>>}
     */
    async listModels(request) {
        const endpoint = resolveModelsEndpoint(request?.baseUrl);
        const controller = new AbortController();
        const externalSignal = request?.signal;
        let timedOut = false;
        const forwardAbort = () => controller.abort(externalSignal?.reason);
        if (externalSignal?.aborted) {
            forwardAbort();
        } else {
            externalSignal?.addEventListener('abort', forwardAbort, { once: true });
        }

        const timeout = normalizeTimeout(request?.timeout);
        const timeoutId = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeout);

        try {
            let response;
            try {
                response = await this.fetchImpl(endpoint, {
                    method: 'GET',
                    headers: {
                        ...(request?.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
                    },
                    signal: controller.signal,
                });
            } catch (error) {
                throw mapRequestError(error, {
                    timedOut,
                    timeout,
                    externalSignal,
                    controller,
                });
            }

            if (!response.ok) {
                const errorText = await safeReadText(response);
                throw new IndependentLlmApiError(
                    `API LLM ${response.status}: ${truncate(errorText || response.statusText)}`,
                    'IH46_LLM_MODELS_HTTP_ERROR',
                    { status: response.status },
                );
            }

            let data;
            try {
                data = await response.json();
            } catch (error) {
                throw new IndependentLlmApiError(
                    'Danh sách model của API LLM không phải JSON',
                    'IH46_LLM_INVALID_MODELS_RESPONSE',
                    { cause: error },
                );
            }

            const models = extractCompatibleModels(data);
            if (models.length === 0) {
                throw new IndependentLlmApiError(
                    'API LLM không trả về model nào',
                    'IH46_LLM_EMPTY_MODELS',
                );
            }
            return models;
        } finally {
            clearTimeout(timeoutId);
            externalSignal?.removeEventListener('abort', forwardAbort);
        }
    }

    /**
     * @param {object} request
     * @returns {Promise<{ content: string, id: string|null, model: string|null, usage: object|null }>}
     */
    async complete(request) {
        const endpoint = resolveChatCompletionsEndpoint(request?.baseUrl);
        const model = String(request?.model || '').trim();
        const messages = Array.isArray(request?.messages) ? request.messages : [];
        if (!model) {
            throw new IndependentLlmApiError(
                'API LLM chưa có model',
                'IH46_LLM_MISSING_MODEL',
            );
        }
        if (messages.length === 0) {
            throw new IndependentLlmApiError(
                'API LLM chưa có messages',
                'IH46_LLM_MISSING_MESSAGES',
            );
        }

        const controller = new AbortController();
        const externalSignal = request.signal;
        let timedOut = false;
        const forwardAbort = () => controller.abort(externalSignal?.reason);
        if (externalSignal?.aborted) {
            forwardAbort();
        } else {
            externalSignal?.addEventListener('abort', forwardAbort, { once: true });
        }

        const timeout = normalizeTimeout(request.timeout);
        const timeoutId = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, timeout);

        const body = {
            model,
            messages,
            max_tokens: normalizePositiveInteger(request.maxTokens, 4096),
            temperature: normalizeNumber(request.temperature, 0.7),
            top_p: normalizeNumber(request.topP, 1),
        };

        try {
            let response;
            try {
                response = await this.fetchImpl(endpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(request.apiKey ? { Authorization: `Bearer ${request.apiKey}` } : {}),
                    },
                    body: JSON.stringify(body),
                    signal: controller.signal,
                });
            } catch (error) {
                throw mapRequestError(error, {
                    timedOut,
                    timeout,
                    externalSignal,
                    controller,
                });
            }

            if (!response.ok) {
                const errorText = await safeReadText(response);
                throw new IndependentLlmApiError(
                    `API LLM ${response.status}: ${truncate(errorText || response.statusText)}`,
                    'IH46_LLM_HTTP_ERROR',
                    { status: response.status },
                );
            }

            let data;
            try {
                data = await response.json();
            } catch (error) {
                if (timedOut || externalSignal?.aborted || controller.signal.aborted) {
                    throw mapRequestError(error, {
                        timedOut,
                        timeout,
                        externalSignal,
                        controller,
                    });
                }
                throw new IndependentLlmApiError(
                    'API LLM trả về dữ liệu không phải JSON',
                    'IH46_LLM_INVALID_API_RESPONSE',
                    { cause: error },
                );
            }

            const content = extractCompatibleContent(data);
            if (!content) {
                throw new IndependentLlmApiError(
                    'Nội dung phản hồi API LLM rỗng hoặc không tương thích',
                    'IH46_LLM_EMPTY_API_RESPONSE',
                );
            }

            return {
                content,
                id: typeof data.id === 'string' ? data.id : null,
                model: typeof data.model === 'string' ? data.model : null,
                usage: data.usage && typeof data.usage === 'object' ? data.usage : null,
            };
        } finally {
            clearTimeout(timeoutId);
            externalSignal?.removeEventListener('abort', forwardAbort);
        }
    }
}

export function resolveChatCompletionsEndpoint(baseUrl) {
    const normalized = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!normalized) {
        throw new IndependentLlmApiError(
            'API LLM chưa có Base URL',
            'IH46_LLM_MISSING_BASE_URL',
        );
    }

    let url;
    try {
        url = new URL(normalized);
        if (!/^https?:$/.test(url.protocol)) throw new Error('Unsupported protocol');
    } catch (error) {
        throw new IndependentLlmApiError(
            'Base URL của API LLM không hợp lệ',
            'IH46_LLM_INVALID_BASE_URL',
            { cause: error },
        );
    }

    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    if (!/\/chat\/completions$/i.test(url.pathname)) {
        url.pathname = `${url.pathname}/chat/completions`;
    }
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
}

export function resolveModelsEndpoint(baseUrl) {
    const normalized = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!normalized) {
        throw new IndependentLlmApiError(
            'API LLM chưa có Base URL',
            'IH46_LLM_MISSING_BASE_URL',
        );
    }

    let url;
    try {
        url = new URL(normalized);
        if (!/^https?:$/.test(url.protocol)) throw new Error('Unsupported protocol');
    } catch (error) {
        throw new IndependentLlmApiError(
            'Base URL của API LLM không hợp lệ',
            'IH46_LLM_INVALID_BASE_URL',
            { cause: error },
        );
    }

    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(url.pathname)) {
        url.pathname = url.pathname.replace(/\/chat\/completions$/i, '/models');
    } else if (!/\/models$/i.test(url.pathname)) {
        url.pathname = `${url.pathname}/models`;
    }
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
}

export function extractCompatibleModels(data) {
    const items = Array.isArray(data)
        ? data
        : (Array.isArray(data?.data) ? data.data : (Array.isArray(data?.models) ? data.models : []));
    const seen = new Set();
    const models = [];
    for (const item of items) {
        const id = typeof item === 'string'
            ? item.trim()
            : String(item?.id || item?.name || item?.value || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({
            id,
            ownedBy: typeof item?.owned_by === 'string'
                ? item.owned_by
                : (typeof item?.ownedBy === 'string' ? item.ownedBy : null),
        });
    }
    return models;
}

export function extractCompatibleContent(data) {
    const candidates = [
        data?.choices?.[0]?.message?.content,
        data?.choices?.[0]?.message?.reasoning_content,
        data?.choices?.[0]?.text,
        data?.content,
        data?.output,
        data?.response,
        data?.result,
    ];

    for (const candidate of candidates) {
        const content = normalizeContent(candidate);
        if (content) return content;
    }
    return '';
}

function normalizeContent(value) {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) {
        return value
            .map(part => (
                typeof part === 'string'
                    ? part
                    : (typeof part?.text === 'string' ? part.text : '')
            ))
            .filter(Boolean)
            .join('\n')
            .trim();
    }
    if (value && typeof value === 'object') return JSON.stringify(value);
    return '';
}

function mapRequestError(error, context) {
    if (context.timedOut) {
        return new IndependentLlmApiError(
            `API LLM quá thời gian chờ ${context.timeout} ms`,
            'IH46_LLM_TIMEOUT',
            { cause: error },
        );
    }
    if (context.externalSignal?.aborted || context.controller.signal.aborted) {
        return new IndependentLlmApiError(
            'Yêu cầu API LLM đã bị hủy',
            'IH46_LLM_CANCELLED',
            { cause: error },
        );
    }
    return new IndependentLlmApiError(
        `Không thể kết nối API LLM: ${error.message}`,
        'IH46_LLM_NETWORK_ERROR',
        { cause: error },
    );
}

function normalizeTimeout(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return DEFAULT_TIMEOUT;
    return Math.min(Math.round(number), MAX_TIMEOUT);
}

function normalizePositiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return fallback;
    return Math.round(number);
}

function normalizeNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

async function safeReadText(response) {
    try {
        return await response.text();
    } catch {
        return '';
    }
}

function truncate(value) {
    const text = String(value || '');
    return text.length > ERROR_BODY_LIMIT
        ? `${text.slice(0, ERROR_BODY_LIMIT)}…`
        : text;
}
