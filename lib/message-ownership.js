/**
 * Image Helper v46 — SillyTavern Message Ownership
 *
 * A mesId is only an array position and can point to a different message after
 * delete/chat operations. Capture chat, swipe, stable message fields, source
 * text, and the original object reference before starting asynchronous work.
 */

import { resolveCurrentChatId } from './generation-events.js';

export class StaleMessageOwnershipError extends Error {
    constructor(reason = 'Generation message ownership is no longer current') {
        super(reason);
        this.name = 'StaleMessageOwnershipError';
        this.code = 'IH46_STALE_MESSAGE_OWNERSHIP';
    }
}

/**
 * @param {object} context
 * @param {string|number} mesId
 * @param {{ sourcePolicy?: 'exact'|'append-only' }} [options]
 * @returns {object}
 */
export function captureMessageOwnership(context, mesId, options = {}) {
    const normalizedMesId = String(mesId);
    const message = context?.chat?.[normalizedMesId];
    if (!message) {
        throw new StaleMessageOwnershipError(`Message ${normalizedMesId} no longer exists`);
    }

    const swipeId = getMessageSwipeId(message);
    const sourcePolicy = options.sourcePolicy === 'append-only' ? 'append-only' : 'exact';
    return {
        chatId: resolveCurrentChatId(context),
        mesId: normalizedMesId,
        swipeId,
        messageKey: getStableMessageKey(message, swipeId),
        sourceText: String(message.mes || ''),
        sourcePolicy,
        messageRef: message,
    };
}

/**
 * Return the serializable portion safe for job metadata and events.
 *
 * @param {object} ownership
 * @returns {object}
 */
export function serializeMessageOwnership(ownership) {
    return {
        chatId: String(ownership.chatId),
        mesId: String(ownership.mesId),
        swipeId: String(ownership.swipeId),
        messageKey: ownership.messageKey || null,
    };
}

/**
 * Check whether a lightweight event or queue task still belongs to the current
 * chat/message/swipe. Unlike generation-job targeting, this deliberately does
 * not require a jobId because queued blocks do not have one yet.
 *
 * @param {object} payload
 * @param {object} context
 * @returns {boolean}
 */
export function targetsCurrentMessageOwnership(payload, context) {
    if (!payload || !context) return false;

    let current;
    try {
        current = captureMessageOwnership(context, payload.mesId);
    } catch {
        return false;
    }
    if (String(current.chatId) !== String(payload.chatId)) return false;
    if (
        payload.swipeId !== undefined
        && payload.swipeId !== null
        && String(current.swipeId) !== String(payload.swipeId)
    ) return false;
    if (
        payload.messageKey
        && String(current.messageKey) !== String(payload.messageKey)
    ) return false;
    return true;
}

/**
 * @param {object} ownership
 * @param {object} context
 * @returns {boolean}
 */
export function isMessageOwnershipCurrent(ownership, context) {
    if (!ownership || !context) return false;

    let chatId;
    try {
        chatId = resolveCurrentChatId(context);
    } catch {
        return false;
    }
    if (chatId !== String(ownership.chatId)) return false;

    const message = context.chat?.[String(ownership.mesId)];
    if (!message) return false;
    if (getMessageSwipeId(message) !== String(ownership.swipeId)) return false;
    const currentSource = String(message.mes || '');
    const capturedSource = String(ownership.sourceText || '');
    if (ownership.sourcePolicy === 'append-only') {
        if (!currentSource.startsWith(capturedSource)) return false;
    } else if (currentSource !== capturedSource) {
        return false;
    }

    if (message === ownership.messageRef) return true;
    if (!ownership.messageKey) return false;
    return getStableMessageKey(message, ownership.swipeId) === ownership.messageKey;
}

/**
 * @param {object} ownership
 * @param {object} context
 * @returns {object}
 */
export function requireOwnedMessage(ownership, context) {
    if (!isMessageOwnershipCurrent(ownership, context)) {
        throw new StaleMessageOwnershipError();
    }
    return context.chat[String(ownership.mesId)];
}

/**
 * @param {object} message
 * @returns {string}
 */
export function getMessageSwipeId(message) {
    const value = Number(message?.swipe_id ?? 0);
    return Number.isInteger(value) && value >= 0 ? String(value) : '0';
}

function getStableMessageKey(message, swipeId) {
    const numericSwipeId = Number(swipeId);
    const swipeInfo = Array.isArray(message?.swipe_info)
        ? message.swipe_info[numericSwipeId]
        : null;
    const stableId = swipeInfo?.send_date
        ?? message?.send_date
        ?? message?.extra?.message_id
        ?? message?.extra?.id;

    if (stableId === undefined || stableId === null || String(stableId) === '') {
        return null;
    }

    const role = message?.is_user ? 'user' : (message?.is_system ? 'system' : 'assistant');
    return `${role}:${String(stableId)}`;
}
