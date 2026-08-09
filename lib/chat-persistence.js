/**
 * Image Helper v46 — Ownership-aware chat persistence.
 */

import {
    isMessageOwnershipCurrent,
    requireOwnedMessage,
    StaleMessageOwnershipError,
} from './message-ownership.js';
import {
    getGenerationBindings,
    getGenerationBindingId,
    mergeGenerationBinding,
    removeGenerationBinding,
    upsertGenerationBinding,
} from './chat-image-bindings.js';

export class ChatPersistenceError extends Error {
    constructor(message, cause) {
        super(message, cause ? { cause } : undefined);
        this.name = 'ChatPersistenceError';
        this.code = 'IH46_CHAT_PERSISTENCE_FAILED';
    }
}

/**
 * Replace ih46 generation metadata only while its captured message/swipe is
 * still current, await SillyTavern persistence, and roll back on failure.
 *
 * @param {object} context
 * @param {object} ownership
 * @param {object} generation
 * @param {object} [options]
 * @param {'replace'|'preserve'|'append'} [options.mediaMode]
 * @returns {Promise<object>}
 */
export async function persistOwnedGeneration(context, ownership, generation, options = {}) {
    const message = requireOwnedMessage(ownership, context);
    if (typeof context?.saveChat !== 'function') {
        throw new ChatPersistenceError('SillyTavern saveChat() is unavailable');
    }

    const hadExtra = Boolean(message.extra && typeof message.extra === 'object');
    if (!hadExtra) message.extra = {};
    const extra = message.extra;
    const hadGeneration = Object.prototype.hasOwnProperty.call(extra, 'ih46_generation');
    const previousGeneration = extra.ih46_generation;
    const hadGenerations = Object.prototype.hasOwnProperty.call(extra, 'ih46_generations');
    const previousGenerations = extra.ih46_generations;
    const incomingBinding = normalizeGenerationBinding(generation);
    const existingBindings = getGenerationBindings(message).map(binding => (
        incomingBinding.bindingId === 'legacy-single'
        && !binding.bindingId
        && !binding.blockId
        && !binding.jobId
            ? { ...binding, bindingId: 'legacy-single' }
            : binding
    ));
    const previousBinding = existingBindings.find(binding => (
        getGenerationBindingId(binding) === incomingBinding.bindingId
    ));
    const mediaMode = options.mediaMode || 'replace';
    const nextBinding = mergeGenerationBinding(
        previousBinding,
        incomingBinding,
        mediaMode,
    );
    const nextGeneration = mediaMode === 'replace'
        ? { ...generation }
        : { ...nextBinding };
    const nextGenerations = upsertGenerationBinding(
        existingBindings,
        nextBinding,
    );

    extra.ih46_generation = nextGeneration;
    extra.ih46_generations = nextGenerations;

    try {
        await context.saveChat();
        if (!isMessageOwnershipCurrent(ownership, context)) {
            throw new StaleMessageOwnershipError(
                'Message or swipe changed while generation metadata was saving',
            );
        }
        return message;
    } catch (error) {
        rollbackGenerationMetadata({
            message,
            extra,
            nextGeneration,
            previousGeneration,
            hadGeneration,
            nextGenerations,
            previousGenerations,
            hadGenerations,
            hadExtra,
        });

        if (error instanceof StaleMessageOwnershipError) throw error;
        throw new ChatPersistenceError('Không thể lưu trạng thái tạo ảnh vào SillyTavern', error);
    }
}

/**
 * Remove stale generation metadata from a still-current message/swipe.
 *
 * @param {object} context
 * @param {object} ownership
 * @param {string} expectedJobId
 * @returns {Promise<boolean>}
 */
export async function removeOwnedGeneration(context, ownership, expectedJobId) {
    const message = requireOwnedMessage(ownership, context);
    if (typeof context?.saveChat !== 'function') {
        throw new ChatPersistenceError('SillyTavern saveChat() is unavailable');
    }

    const extra = message.extra;
    const previousGeneration = extra?.ih46_generation;
    const previousGenerations = getGenerationBindings(message);
    const matchingGeneration = previousGenerations.find(
        generation => String(generation.jobId) === String(expectedJobId),
    );
    if (!matchingGeneration) {
        return false;
    }

    const nextGenerations = removeGenerationBinding(previousGenerations, expectedJobId);
    extra.ih46_generations = nextGenerations;
    if (String(previousGeneration?.jobId) === String(expectedJobId)) {
        if (nextGenerations.length > 0) {
            extra.ih46_generation = { ...nextGenerations.at(-1) };
        } else {
            delete extra.ih46_generation;
        }
    }
    try {
        await context.saveChat();
        if (!isMessageOwnershipCurrent(ownership, context)) {
            throw new StaleMessageOwnershipError(
                'Message or swipe changed while generation metadata was being removed',
            );
        }
        return true;
    } catch (error) {
        extra.ih46_generations = previousGenerations;
        if (previousGeneration && !Object.prototype.hasOwnProperty.call(extra, 'ih46_generation')) {
            extra.ih46_generation = previousGeneration;
        }
        if (error instanceof StaleMessageOwnershipError) throw error;
        throw new ChatPersistenceError('Không thể xóa trạng thái tạo ảnh cũ', error);
    }
}

function rollbackGenerationMetadata(options) {
    const {
        message,
        extra,
        nextGeneration,
        previousGeneration,
        hadGeneration,
        nextGenerations,
        previousGenerations,
        hadGenerations,
        hadExtra,
    } = options;

    if (
        message.extra !== extra
        || extra.ih46_generation !== nextGeneration
        || extra.ih46_generations !== nextGenerations
    ) return;

    if (hadGeneration) {
        extra.ih46_generation = previousGeneration;
    } else {
        delete extra.ih46_generation;
    }

    if (hadGenerations) {
        extra.ih46_generations = previousGenerations;
    } else {
        delete extra.ih46_generations;
    }
    if (!hadExtra && Object.keys(extra).length === 0) {
        delete message.extra;
    }
}

function normalizeGenerationBinding(generation) {
    const next = { ...generation };
    if (!next.bindingId) {
        next.bindingId = next.blockId || next.jobId || 'legacy-single';
    }
    return next;
}
