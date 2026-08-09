/**
 * Insertion Coordinator — Handles independent LLM prompt generation and message insertion.
 *
 * Extracted from index.js (lines 368-650).
 * Uses dependency injection via a `deps` object.
 */

import { GEN_STATE } from './constants.js';
import { IndependentPromptEngine } from './independent-prompt-engine.js';
import {
    CHATU8_RESPONSE_DIALECT,
    CHATU8_SOURCE_FORMAT,
    PROMPT_AUTHORING_MODE,
    createPromptPresetLibrary,
} from './prompt-authoring.js';
import { parseImgGenBlocks } from './img-gen-parser.js';
import { insertImgGenParagraphs } from './paragraph-insertion.js';
import {
    captureMessageOwnership,
    requireOwnedMessage,
} from './message-ownership.js';
import {
    getGenerationBindings,
    getGenerationBindingId,
    removeGenerationBindingsByBlockIds,
    upsertGenerationBinding,
} from './chat-image-bindings.js';
import { removeAllImgGenBlocks } from './prompt-block-mutations.js';
import {
    distributeCollapsedTrailingInsertions,
    findStoryParagraphSpans,
} from './story-paragraphs.js';

/**
 * Create insertion handler functions with injected dependencies.
 *
 * @param {object} deps
 * @param {object} deps.context - SillyTavern context
 * @param {Function} deps.getSettings - getSettings from store
 * @param {Function} deps.updateSettings - updateSettings from store
 * @param {object} deps.promptEngine - IndependentPromptEngine ref (mutable)
 * @param {Map} deps.independentInsertionRuns - dedup map
 * @param {Map} deps.manualPromptRuns - manual prompt runs map
 * @param {Function} deps.queueMessageBlocks - core utility
 * @param {Function} deps.commitOwnedPromptMessage - core utility
 * @param {Function} deps.buildPromptExtra - core utility
 * @param {Function} deps.getImgGenTags - core utility
 * @param {Function} deps.cancelOwnedJobsForBlocks - core utility
 * @param {Function} deps.cleanupRemovedMedia - from panel-coordinator
 * @param {Function} deps.notifyUser - from panel-coordinator
 * @returns {object} handlers
 */
export function createInsertionCoordinator(deps) {
    const {
        context,
        getSettings,
        updateSettings,
        promptEngine,
        independentInsertionRuns,
        manualPromptRuns,
        queueMessageBlocks,
        commitOwnedPromptMessage,
        buildPromptExtra,
        getImgGenTags,
        cancelOwnedJobsForBlocks,
        cleanupRemovedMedia,
        notifyUser,
    } = deps;

    function countStoryParagraphs(source) {
        return findStoryParagraphSpans(source).length;
    }

    function getCurrentSwipeText(message) {
        const swipeId = Number(message?.swipe_id ?? 0);
        if (!Array.isArray(message?.swipes) || !Number.isInteger(swipeId)) {
            return { exists: false, swipeId, value: undefined };
        }
        return {
            exists: swipeId >= 0 && swipeId < message.swipes.length,
            swipeId,
            value: message.swipes[swipeId],
        };
    }

    function setCurrentSwipeText(message, text) {
        const current = getCurrentSwipeText(message);
        if (current.exists) message.swipes[current.swipeId] = text;
    }

    function restoreCurrentSwipeText(message, previous) {
        if (previous?.exists && Array.isArray(message?.swipes)) {
            message.swipes[previous.swipeId] = previous.value;
        }
    }

    function usesChatu8RuntimeDialog(settings) {
        const promptSettings = settings?.promptInjection || {};
        if (promptSettings.authoringMode !== PROMPT_AUTHORING_MODE.PRESET) return false;
        const activePreset = createPromptPresetLibrary(promptSettings).activePreset;
        return activePreset?.sourceFormat === CHATU8_SOURCE_FORMAT
            || activePreset?.responseDialect === CHATU8_RESPONSE_DIALECT;
    }

    function cancelManualPromptRequest(mesId) {
        manualPromptRuns.get(String(mesId))?.controller.abort('User cancelled prompt creation');
    }

    function cancelAllManualPromptRequests(reason) {
        for (const { controller } of manualPromptRuns.values()) {
            controller.abort(reason);
        }
        manualPromptRuns.clear();
    }

    async function processIndependentInsertions(mesId) {
        const settings = getSettings();
        if (
            !settings.automation?.enabled
            || !settings.promptInjection?.enabled
            || !settings.llm?.enabled
        ) {
            return null;
        }

        const ownership = captureMessageOwnership(context, mesId);
        const runKey = [
            ownership.chatId,
            ownership.mesId,
            ownership.swipeId,
            ownership.sourceText,
        ].join('\u0000');
        if (independentInsertionRuns.has(runKey)) {
            return independentInsertionRuns.get(runKey);
        }

        const operation = (async () => {
            const prepared = await compileIndependentInsertions(ownership, settings);
            const result = await applyIndependentInsertions(prepared, prepared.insertions, {
                queue: true,
            });
            console.log(
                `[ih46] Independent LLM inserted and queued ${result.queuedCount}/${result.insertions.length} paragraph image(s) for message ${ownership.mesId}`,
            );
            return result;
        })().finally(() => {
            independentInsertionRuns.delete(runKey);
        });

        independentInsertionRuns.set(runKey, operation);
        return operation;
    }

    async function compileIndependentInsertions(ownership, settings, signal, options = {}) {
        if (!settings.promptInjection?.enabled) {
            throw new Error('Hãy bật Prompt Engine độc lập trước khi tạo prompt ảnh.');
        }
        if (!settings.llm?.enabled) {
            throw new Error('Hãy bật và cấu hình LLM API trước khi tạo prompt ảnh.');
        }
        if (!promptEngine.current) promptEngine.current = new IndependentPromptEngine();
        const sourceText = options.sourceText ?? ownership.sourceText;
        const compilation = await promptEngine.current.compile({
            settings,
            chat: context?.chat || [],
            currentMesId: ownership.mesId,
            fallbackText: sourceText,
            context,
            signal,
            runtimePromptOptions: options.runtimePromptOptions,
        });
        requireOwnedMessage(ownership, context);
        const paragraphCount = countStoryParagraphs(sourceText);
        if (paragraphCount === 0) {
            throw new Error('Phản hồi không có đoạn chính văn để gắn prompt ảnh.');
        }
        const resolvedInsertions = compilation.insertions.map(insertion => ({
            ...insertion,
            afterParagraph: insertion.afterParagraph ?? paragraphCount,
        }));
        const insertions = distributeCollapsedTrailingInsertions(
            resolvedInsertions,
            paragraphCount,
        );
        // Validate paragraph mapping and raw prompt bodies before showing preview.
        insertImgGenParagraphs(sourceText, insertions, getImgGenTags(settings));
        return {
            ownership,
            sourceText,
            settings,
            compilation,
            paragraphCount,
            insertions,
        };
    }

    async function applyIndependentInsertions(prepared, insertions, options = {}) {
        const { ownership, settings, compilation } = prepared;
        const sourceText = prepared.sourceText ?? ownership.sourceText;
        const replaceBlockIds = new Set(
            Array.from(options.replaceBlockIds || [], value => String(value)),
        );
        let currentMessage = requireOwnedMessage(ownership, context);
        if (replaceBlockIds.size > 0) {
            cancelOwnedJobsForBlocks(
                ownership,
                replaceBlockIds,
                'Prompt block replaced by a newly generated prompt',
            );
            currentMessage = requireOwnedMessage(ownership, context);
        }
        const inserted = insertImgGenParagraphs(
            sourceText,
            insertions,
            getImgGenTags(settings),
        );
        const previousBindings = getGenerationBindings(currentMessage);
        const removedBindings = previousBindings.filter(binding => (
            replaceBlockIds.has(String(binding?.blockId))
            || replaceBlockIds.has(String(getGenerationBindingId(binding)))
        ));
        const removedMedia = removedBindings.flatMap(binding => (
            Array.isArray(binding?.media)
                ? binding.media.map(media => ({ ...media }))
                : []
        ));
        let bindings = removeGenerationBindingsByBlockIds(previousBindings, replaceBlockIds);
        const insertionMap = {
            ...(currentMessage.extra?.ih46_insertion_map || {}),
        };
        for (const blockId of replaceBlockIds) delete insertionMap[blockId];
        const parsed = parseImgGenBlocks(inserted.text, getImgGenTags(settings));
        for (const insertion of inserted.insertions) {
            const block = parsed.blocks.find(item => item.blockId === insertion.blockId);
            const binding = {
                bindingId: insertion.blockId,
                blockId: insertion.blockId,
                blockIndex: insertion.blockIndex,
                rawPrompt: insertion.prompt,
                prompt: block?.prompt || insertion.prompt,
                state: GEN_STATE.IDLE,
                afterParagraph: insertion.afterParagraph,
                insertionIndex: insertion.insertionIndex,
            };
            bindings = upsertGenerationBinding(bindings, binding);
            insertionMap[insertion.blockId] = {
                blockId: insertion.blockId,
                blockIndex: insertion.blockIndex,
                afterParagraph: insertion.afterParagraph,
                insertionIndex: insertion.insertionIndex,
                promptSource: compilation.source,
            };
        }
        const nextExtra = buildPromptExtra(currentMessage.extra, bindings, insertionMap);
        await commitOwnedPromptMessage(ownership, inserted.text, nextExtra);
        await cleanupRemovedMedia(removedMedia);

        const queueResult = options.queue
            ? queueMessageBlocks(ownership.mesId, {
                expectedBlockIds: inserted.insertions.map(insertion => insertion.blockId),
            })
            : {
                queuedCount: 0,
                blockCount: parsed.blocks.length,
                pendingBlock: parsed.pendingBlock,
                diagnostics: parsed.diagnostics,
            };
        return {
            ...queueResult,
            insertions: inserted.insertions,
            compilation,
            replacedBlockCount: replaceBlockIds.size,
        };
    }

    async function handleManualPromptRequest(mesId) {
        const settings = getSettings();
        const ownership = captureMessageOwnership(context, mesId);
        const existing = parseImgGenBlocks(ownership.sourceText, getImgGenTags(settings));
        if (existing.pendingBlock) {
            notifyUser('warning', 'IMG_GEN block chưa có thẻ đóng. Hãy sửa block lỗi trước khi tạo lại prompt.');
            return null;
        }
        const replacement = removeAllImgGenBlocks(
            ownership.sourceText,
            getImgGenTags(settings),
        );

        const controller = new AbortController();
        const run = (async () => {
            try {
                let runtimePromptOptions;
                if (usesChatu8RuntimeDialog(settings)) {
                    const { showStChatu8PromptRequestDialog } = await import('../ui/prompt-dialogs.js');
                    runtimePromptOptions = await showStChatu8PromptRequestDialog({
                        targetImageCount: settings.promptInjection?.targetImageCount,
                        viewpointRequirement: settings.promptInjection?.viewpointRequirement,
                        additionalRequirement: settings.promptInjection?.additionalRequirement,
                    });
                    if (!runtimePromptOptions) return null;
                    updateSettings({ promptInjection: runtimePromptOptions });
                }
                const prepared = await compileIndependentInsertions(
                    ownership,
                    settings,
                    controller.signal,
                    { sourceText: replacement.text, runtimePromptOptions },
                );
                const { showPromptInsertionPreview } = await import('../ui/prompt-dialogs.js');
                const insertions = await showPromptInsertionPreview({
                    sourceText: replacement.text,
                    compilation: prepared.compilation,
                    paragraphCount: prepared.paragraphCount,
                    insertions: prepared.insertions,
                });
                if (!insertions) return null;
                const result = await applyIndependentInsertions(prepared, insertions, {
                    queue: false,
                    replaceBlockIds: replacement.blocks.map(block => block.blockId),
                });
                const message = result.replacedBlockCount > 0
                    ? `Đã thay ${result.replacedBlockCount} block cũ bằng ${result.insertions.length} IMG_GEN block mới. Hãy kiểm tra rồi bấm Tạo ảnh.`
                    : `Đã chèn ${result.insertions.length} IMG_GEN block. Hãy kiểm tra rồi bấm Tạo ảnh.`;
                notifyUser('success', message);
                return result;
            } catch (error) {
                if (controller.signal.aborted || error?.name === 'AbortError') {
                    notifyUser('info', 'Đã hủy tạo prompt ảnh.');
                    return null;
                }
                console.error('[ih46] Manual prompt creation failed:', error);
                notifyUser('error', error?.message || 'Không thể tạo prompt ảnh.');
                return null;
            }
        })().finally(() => {
            if (manualPromptRuns.get(String(mesId))?.controller === controller) {
                manualPromptRuns.delete(String(mesId));
            }
        });
        manualPromptRuns.set(String(mesId), { controller, run });
        return run;
    }

    return {
        processIndependentInsertions,
        handleManualPromptRequest,
        cancelManualPromptRequest,
        cancelAllManualPromptRequests,
        getCurrentSwipeText,
        setCurrentSwipeText,
        restoreCurrentSwipeText,
    };
}
