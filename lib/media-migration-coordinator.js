/**
 * Media Migration Coordinator — Handles migration of media metadata from
 * legacy data URLs to persistent SillyTavern media storage.
 *
 * Extracted from index.js (lines 186-279).
 */

import {
    applyMessageMediaMigration,
    MediaRepository,
    prepareMessageMediaMigration,
} from './media-repository.js';
import { resolveCurrentChatId } from './generation-events.js';
import { getGenerationBindings } from './chat-image-bindings.js';
import {
    captureMessageOwnership,
    requireOwnedMessage,
    StaleMessageOwnershipError,
} from './message-ownership.js';

/**
 * Initialize the media repository for persistent image storage.
 * @param {object} context - SillyTavern extension context
 * @returns {MediaRepository}
 */
export function createMediaRepository(context) {
    return new MediaRepository({
        getRequestHeaders: () => (
            typeof context?.getRequestHeaders === 'function'
                ? context.getRequestHeaders()
                : { 'Content-Type': 'application/json' }
        ),
    });
}

/**
 * Migrate legacy data-URL media references in the current chat to
 * persistent SillyTavern media storage.
 *
 * @param {object} context - SillyTavern extension context
 * @param {MediaRepository} mediaRepository - Media repository instance
 * @param {Map} mediaMigrationRuns - Dedup map keyed by chatId
 * @returns {Promise<{changed: boolean, migratedMessages: number, reason?: string}>}
 */
export async function migrateCurrentChatMedia(context, mediaRepository, mediaMigrationRuns) {
    if (!context?.chat || typeof context.saveChat !== 'function') {
        return { changed: false, migratedMessages: 0 };
    }
    if (!mediaRepository) {
        mediaRepository = createMediaRepository(context);
    }

    let chatId;
    try {
        chatId = resolveCurrentChatId(context);
    } catch {
        return { changed: false, migratedMessages: 0, reason: 'no-active-chat' };
    }
    if (mediaMigrationRuns.has(chatId)) return mediaMigrationRuns.get(chatId);

    const operation = (async () => {
        const prepared = [];
        for (let mesId = 0; mesId < context.chat.length; mesId += 1) {
            const message = context.chat[mesId];
            if (getGenerationBindings(message).length === 0) continue;
            const ownership = captureMessageOwnership(context, mesId);
            const migration = await prepareMessageMediaMigration(
                message,
                mediaRepository,
                {
                    folder: 'Image Helper v46',
                },
            );
            if (migration.changed) prepared.push({ ownership, migration });
        }
        if (prepared.length === 0) {
            return { changed: false, migratedMessages: 0 };
        }

        for (const item of prepared) requireOwnedMessage(item.ownership, context);
        const snapshots = prepared.map(({ ownership }) => ({
            message: ownership.messageRef,
            hadGeneration: Object.prototype.hasOwnProperty.call(
                ownership.messageRef.extra,
                'ih46_generation',
            ),
            generation: ownership.messageRef.extra.ih46_generation,
            hadGenerations: Object.prototype.hasOwnProperty.call(
                ownership.messageRef.extra,
                'ih46_generations',
            ),
            generations: ownership.messageRef.extra.ih46_generations,
        }));

        for (const { ownership, migration } of prepared) {
            applyMessageMediaMigration(ownership.messageRef, migration);
        }
        try {
            if (resolveCurrentChatId(context) !== chatId) {
                throw new StaleMessageOwnershipError('Chat changed during media migration');
            }
            await context.saveChat();
            for (const item of prepared) requireOwnedMessage(item.ownership, context);
        } catch (error) {
            for (const snapshot of snapshots) restoreMediaMetadata(snapshot);
            throw error;
        }

        console.log(`[ih46] Migrated media metadata for ${prepared.length} message(s)`);
        return { changed: true, migratedMessages: prepared.length };
    })().finally(() => {
        mediaMigrationRuns.delete(chatId);
    });

    mediaMigrationRuns.set(chatId, operation);
    return operation;
}

/**
 * Restore media metadata from a snapshot on rollback.
 * @param {{message: object, hadGeneration: boolean, generation: object, hadGenerations: boolean, generations: Array}} snapshot
 */
export function restoreMediaMetadata(snapshot) {
    if (snapshot.hadGeneration) {
        snapshot.message.extra.ih46_generation = snapshot.generation;
    } else {
        delete snapshot.message.extra.ih46_generation;
    }
    if (snapshot.hadGenerations) {
        snapshot.message.extra.ih46_generations = snapshot.generations;
    } else {
        delete snapshot.message.extra.ih46_generations;
    }
}
