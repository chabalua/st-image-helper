/**
 * Process one SillyTavern MESSAGE_RECEIVED event through injected extension
 * services. Keeping this orchestration outside the DOM entrypoint makes the
 * live-context ordering testable without importing the whole browser runtime.
 *
 * @param {string|number} mesId
 * @param {object} deps
 * @returns {Promise<object>}
 */
export async function processReceivedMessage(mesId, deps) {
    const {
        refreshContext,
        readSettings,
        queueBlocks,
        processInsertions,
        afterQueue = () => {},
        logger = console,
    } = deps;

    // SillyTavern can replace its chat array before emitting this event.
    // Refresh first so appended /sendas and provider messages are resolved from
    // the live collection instead of the snapshot captured during init.
    refreshContext();
    const settings = readSettings();
    if (!settings?.automation?.enabled) {
        return { handled: false, reason: 'automation-disabled' };
    }

    try {
        const result = queueBlocks(mesId);
        afterQueue(mesId, result);

        if (result.diagnostics.length > 0) {
            logger.warn(`[ih46] IMG_GEN diagnostics for message ${mesId}:`, result.diagnostics);
        }
        if (result.pendingBlock) {
            logger.debug(`[ih46] Message ${mesId} ends with an incomplete IMG_GEN block`);
        }
        if (result.queuedCount > 0) {
            logger.log(
                `[ih46] Queued ${result.queuedCount}/${result.blockCount} IMG_GEN block(s) for message ${mesId}`,
            );
        } else if (result.blockCount === 0) {
            await processInsertions(mesId);
        }

        return { handled: true, ...result };
    } catch (error) {
        logger.warn(
            `[ih46] Could not queue IMG_GEN blocks for message ${mesId}:`,
            error?.message || error,
        );
        return { handled: false, reason: 'error', error };
    }
}
