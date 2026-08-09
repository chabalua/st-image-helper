/**
 * Image Helper v46 — Generation Event Contract
 *
 * Every generation event carries the identity of the job and the SillyTavern
 * chat/message that owns it. This prevents an event from an older chat from
 * acting on a message with the same numeric mesId in the current chat.
 */

/**
 * @typedef {object} GenerationEventPayload
 * @property {string} jobId
 * @property {string} mesId
 * @property {string} chatId
 * @property {string} [swipeId]
 * @property {string|null} [messageKey]
 */

/**
 * Create a unique ID for a generation attempt.
 * @returns {string}
 */
export function createGenerationJobId() {
    if (globalThis.crypto?.randomUUID) {
        return `ih46_${globalThis.crypto.randomUUID()}`;
    }

    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).slice(2, 10);
    return `ih46_${timestamp}_${random}`;
}

/**
 * Read the current chat ID from a SillyTavern context.
 * `context.chatId` is only a snapshot, so prefer getCurrentChatId().
 *
 * @param {object|null|undefined} context
 * @returns {string}
 */
export function resolveCurrentChatId(context) {
    const current = typeof context?.getCurrentChatId === 'function'
        ? context.getCurrentChatId()
        : context?.chatId;

    if (current === undefined || current === null || String(current).trim() === '') {
        throw new TypeError(
            'Chat tạm chưa có ID để lưu ảnh. Hãy mở một chat nhân vật hoặc chat Assistant đã lưu rồi thử lại.',
        );
    }

    return String(current);
}

/**
 * Normalize and validate a generation event payload.
 *
 * @param {object} data
 * @returns {GenerationEventPayload & Record<string, any>}
 */
export function createGenerationEventPayload(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new TypeError('Generation event payload must be an object');
    }

    const jobId = normalizeRequiredId(data.jobId, 'jobId');
    const mesId = normalizeRequiredId(data.mesId, 'mesId');
    const chatId = normalizeRequiredId(data.chatId, 'chatId');

    const payload = {
        ...data,
        jobId,
        mesId,
        chatId,
    };
    if (data.swipeId !== undefined && data.swipeId !== null) {
        payload.swipeId = normalizeRequiredId(data.swipeId, 'swipeId');
    }
    return payload;
}

/**
 * Check whether a payload still owns the current chat/message generation.
 * Legacy metadata without jobId remains retryable during the v45/v46 bridge.
 *
 * @param {GenerationEventPayload} payload
 * @param {object|null|undefined} context
 * @returns {boolean}
 */
export function targetsCurrentGeneration(payload, context) {
    let currentChatId;
    try {
        currentChatId = resolveCurrentChatId(context);
    } catch {
        return false;
    }

    if (String(payload?.chatId) !== currentChatId) return false;

    const message = context?.chat?.[String(payload?.mesId)];
    if (!message) return false;

    if (payload?.swipeId !== undefined && payload?.swipeId !== null) {
        const numericSwipeId = Number(message.swipe_id ?? 0);
        const currentSwipeId = Number.isInteger(numericSwipeId) && numericSwipeId >= 0
            ? String(numericSwipeId)
            : '0';
        if (String(payload.swipeId) !== currentSwipeId) return false;
    }

    const generations = Array.isArray(message.extra?.ih46_generations)
        ? message.extra.ih46_generations
        : [];
    if (generations.some(generation => (
        String(generation?.jobId) === String(payload?.jobId)
    ))) {
        return true;
    }

    const currentJobId = message.extra?.ih46_generation?.jobId;
    return !currentJobId || String(currentJobId) === String(payload?.jobId);
}

function normalizeRequiredId(value, name) {
    if (value === undefined || value === null || String(value).trim() === '') {
        throw new TypeError(`Generation event requires a non-empty ${name}`);
    }
    return String(value);
}
