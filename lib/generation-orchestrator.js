/**
 * Generation Orchestrator — Core generation pipeline, streaming, and job lifecycle.
 *
 * Extracted from index.js (~500 lines).
 * Uses dependency injection via a `deps` object.
 */

import { EVENTS, GEN_STATE } from './constants.js';
import * as eventBus from './events.js';
import { generationSettingsToParams } from './workflow-service.js';
import { applyRuntimeGenerationOverrides } from './workflow-configuration.js';
import { composeGenerationPrompts } from './generation-prompt-composer.js';
import { resolveSceneCharacterMemoryContext } from './character-memory-context.js';
import { resolveLorasForScene } from './lora-binding-service.js';
import { createGenerationContextSnapshot } from './generation-context-snapshot.js';
import { deepClone } from './schema.js';
import {
    createGenerationEventPayload,
    createGenerationJobId,
    targetsCurrentGeneration,
} from './generation-events.js';
import { GenerationJobConflictError } from './generation-job-manager.js';
import {
    captureMessageOwnership,
    serializeMessageOwnership,
    StaleMessageOwnershipError,
    targetsCurrentMessageOwnership,
} from './message-ownership.js';
import {
    persistOwnedGeneration,
    removeOwnedGeneration,
} from './chat-persistence.js';
import { parseImgGenBlocks } from './img-gen-parser.js';
import { IndependentPromptEngine } from './independent-prompt-engine.js';
import { getSharedComfyUIConnectionSession } from './comfyui-connection-session.js';
import { getGenerationBindings } from './chat-image-bindings.js';
import { getGenerationImageUrls } from './media-repository.js';

export class GenerationWorkflowSelectionError extends Error {
    constructor(message, code = 'IH46_WORKFLOW_SELECTION_INVALID') {
        super(message);
        this.name = 'GenerationWorkflowSelectionError';
        this.code = code;
    }
}

/**
 * Route persisted bindings back to the panel event matching their real state.
 * A previous implementation emitted GENERATION_COMPLETE for every binding,
 * which turned stored errors and cancellations into "Hoàn tất (0)" on chat
 * reopen. Non-terminal jobs cannot survive a page session, so they become a
 * retryable UI error without mutating the persisted audit record or resuming
 * ComfyUI work automatically.
 *
 * @param {object|null|undefined} generation
 * @returns {{ event: string, payload: object }}
 */
export function getStoredGenerationPanelUpdate(generation = {}, runtimeJob = null) {
    const storedState = runtimeJob?.state || generation?.state || GEN_STATE.IDLE;
    const stateSource = runtimeJob || generation;
    if (storedState === GEN_STATE.READY) {
        return {
            event: EVENTS.GENERATION_COMPLETE,
            payload: { state: GEN_STATE.READY },
        };
    }
    if (storedState === GEN_STATE.ERROR) {
        return {
            event: EVENTS.GENERATION_ERROR,
            payload: {
                state: GEN_STATE.ERROR,
                error: stateSource?.error || 'Không thể tạo ảnh.',
            },
        };
    }
    if (storedState === GEN_STATE.CANCELLED) {
        return {
            event: EVENTS.GENERATION_STATE_CHANGED,
            payload: {
                state: GEN_STATE.CANCELLED,
                cancelReason: stateSource?.cancelReason || 'Đã hủy ở phiên trước.',
            },
        };
    }
    if ([GEN_STATE.QUEUED, GEN_STATE.GENERATING, GEN_STATE.DOWNLOADING].includes(storedState)) {
        return {
            event: EVENTS.GENERATION_ERROR,
            payload: {
                state: GEN_STATE.ERROR,
                interruptedState: storedState,
                error: 'Phiên tạo ảnh trước đã bị gián đoạn. Hãy bấm Thử lại để xác nhận chạy lại.',
            },
        };
    }
    return {
        event: EVENTS.GENERATION_STATE_CHANGED,
        payload: { state: GEN_STATE.IDLE },
    };
}

function requireWorkflowGraph(profile, registryKey) {
    const workflow = profile?.workflow;
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || Object.keys(workflow).length === 0) {
        throw new GenerationWorkflowSelectionError(
            `Workflow "${profile?.name || registryKey}" không có graph API hợp lệ. `
            + 'Hãy mở Cấu hình > ComfyUI và nhập/chọn lại workflow trước khi tạo ảnh.',
            'IH46_WORKFLOW_GRAPH_MISSING',
        );
    }
    return { profile, registryKey };
}

/**
 * Resolve the one workflow a job is allowed to run. The active registry key is
 * authoritative; runtime never substitutes a bundled graph for a broken or
 * missing selection. Per-block overrides remain supported only when they name
 * one unambiguous saved profile.
 * @param {object} settings
 * @param {object} [overrides]
 * @returns {{profile: object, registryKey: string}}
 */
export function resolveGenerationWorkflowProfile(settings, overrides = {}) {
    const workflows = settings?.workflows && typeof settings.workflows === 'object'
        ? settings.workflows
        : {};
    const selector = String(overrides?.workflow || overrides?.profile || '').trim();

    if (!selector) {
        const activeWorkflowId = String(settings?.activeWorkflowId || '').trim();
        const activeProfile = workflows[activeWorkflowId];
        if (!activeWorkflowId || !activeProfile) {
            throw new GenerationWorkflowSelectionError(
                'Không có active workflow hợp lệ. Hãy mở Cấu hình > ComfyUI '
                + 'và chọn hoặc nhập workflow trước khi tạo ảnh. Job chưa được gửi.',
                'IH46_ACTIVE_WORKFLOW_REQUIRED',
            );
        }
        return requireWorkflowGraph(activeProfile, activeWorkflowId);
    }

    if (workflows[selector]) {
        return requireWorkflowGraph(workflows[selector], selector);
    }

    const matches = Object.entries(workflows).filter(([, profile]) => (
        String(profile?.id || '') === selector
        || String(profile?.name || '') === selector
    ));
    if (matches.length === 0) {
        throw new GenerationWorkflowSelectionError(
            `Không tìm thấy workflow override "${selector}". `
            + 'Hãy chọn một workflow đã lưu trong Cấu hình > ComfyUI.',
            'IH46_WORKFLOW_OVERRIDE_UNKNOWN',
        );
    }
    if (matches.length > 1) {
        throw new GenerationWorkflowSelectionError(
            `Workflow override "${selector}" trùng ${matches.length} bản đã lưu. `
            + 'Hãy dùng ID workflow để chọn đúng một bản.',
            'IH46_WORKFLOW_OVERRIDE_AMBIGUOUS',
        );
    }
    return requireWorkflowGraph(matches[0][1], matches[0][0]);
}

/**
 * Create generation orchestrator functions with injected dependencies.
 *
 * @param {object} deps
 * @param {object} deps.state - Mutable state container: { context, comfyClient, generationService, jobManager, blockQueue, promptEngine, mediaRepository, streamDetector, activeStream, streamSequence, jobOwnerships, jobPersistenceChains }
 * @param {Function} deps.getSettings
 * @param {Function} deps.queueMessageBlocks
 * @param {Function} deps.initMediaRepository
 * @param {Function} deps.initJobManager
 * @param {Function} deps.initStreamingDetector
 * @param {object} deps.GenerationService - lazy module ref
 * @returns {object} handlers
 */
export function createGenerationOrchestrator(deps) {
    const {
        state,
        getSettings,
        queueMessageBlocks,
        initMediaRepository,
        initJobManager,
        initStreamingDetector,
        GenerationService,
    } = deps;

    // ── Streaming helpers ──

    function beginStreamingGeneration(type) {
        state.streamSequence += 1;
        state.streamDetector?.resetAll();
        state.activeStream = {
            sequence: state.streamSequence,
            type: String(type || 'normal'),
            continuationPrefix: null,
            sessionId: null,
        };
    }

    function findLatestAssistantMessageId(chat) {
        if (!Array.isArray(chat)) return null;
        for (let index = chat.length - 1; index >= 0; index -= 1) {
            const message = chat[index];
            if (message && !message.is_user && !message.is_system) return String(index);
        }
        return null;
    }

    function ingestStreamingSnapshot(streamText) {
        const settings = getSettings();
        if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;
        if (!state.streamDetector) initStreamingDetector();
        if (!state.activeStream) beginStreamingGeneration('normal');
        if (state.activeStream.type === 'impersonate' || state.activeStream.type === 'quiet') return;

        const mesId = findLatestAssistantMessageId(state.context?.chat);
        if (mesId === null) return;

        let ownership;
        try {
            ownership = captureMessageOwnership(state.context, mesId);
        } catch {
            return;
        }

        const cumulativeText = String(streamText || '');
        let sourceText = cumulativeText;
        if (state.activeStream.type === 'continue') {
            if (state.activeStream.continuationPrefix === null) {
                state.activeStream.continuationPrefix = ownership.sourceText.endsWith(cumulativeText)
                    ? ownership.sourceText.slice(0, -cumulativeText.length)
                    : ownership.sourceText;
            }
            sourceText = `${state.activeStream.continuationPrefix}${cumulativeText}`;
        }

        const sessionId = [
            state.activeStream.sequence,
            ownership.chatId,
            ownership.mesId,
            ownership.swipeId,
        ].join(':');
        state.activeStream.sessionId = sessionId;
        const detected = state.streamDetector.ingest({
            sessionId,
            sourceText,
            metadata: {
                streamSequence: state.activeStream.sequence,
                chatId: ownership.chatId,
                mesId: ownership.mesId,
                swipeId: ownership.swipeId,
            },
            startTag: settings.automation.triggerTag || '[IMG_GEN]',
            endTag: settings.automation.endTag || '[/IMG_GEN]',
        });
        if (detected.newBlockCount > 0) {
            console.debug(
                `[ih46] Streaming detected ${detected.newBlockCount} new complete IMG_GEN block(s)`,
            );
        }
    }

    function resetStreamingGeneration() {
        state.streamDetector?.resetAll();
        state.activeStream = null;
    }

    async function handleStreamingBlocksReady(payload) {
        const settings = getSettings();
        if (!settings.automation?.enabled || !settings.automation?.streamingGeneration) return;

        const expected = payload.metadata || {};
        let ownership;
        try {
            ownership = captureMessageOwnership(state.context, expected.mesId);
        } catch (error) {
            console.debug('[ih46] Streaming block skipped because message ownership expired:', error.message);
            return;
        }
        if (
            String(ownership.chatId) !== String(expected.chatId)
            || String(ownership.swipeId) !== String(expected.swipeId)
            || Number(expected.streamSequence) !== Number(state.activeStream?.sequence)
        ) {
            console.debug('[ih46] Streaming block skipped because generation identity changed');
            return;
        }

        const result = queueMessageBlocks(ownership.mesId, {
            sourcePolicy: 'append-only',
            expectedBlockIds: payload.blocks.map(block => block.blockId),
        });
        if (result.queuedCount > 0) {
            console.log(
                `[ih46] Streaming queued ${result.queuedCount} IMG_GEN block(s) for message ${ownership.mesId}`,
            );
        }
    }

    // ── Job lifecycle helpers ──

    async function persistJobState(jobId, ownership, generation, validStates) {
        const previous = state.jobPersistenceChains.get(jobId) || Promise.resolve();
        const operation = previous
            .catch(() => {})
            .then(async () => {
                const job = state.jobManager?.get(jobId);
                if (!job || !validStates.includes(job.state)) {
                    throw new StaleMessageOwnershipError(
                        `Job ${jobId} changed state before persistence`,
                    );
                }
                const mediaMode = generation.state === GEN_STATE.READY
                    ? 'append'
                    : 'preserve';
                return persistOwnedGeneration(
                    state.context,
                    ownership,
                    generation,
                    { mediaMode },
                );
            });

        state.jobPersistenceChains.set(jobId, operation);
        try {
            return await operation;
        } finally {
            if (state.jobPersistenceChains.get(jobId) === operation) {
                state.jobPersistenceChains.delete(jobId);
            }
        }
    }

    function cancelOwnedJobs(predicate, reason) {
        if (!state.jobManager) return [];

        const cancelledJobIds = [];
        for (const [jobId, ownership] of state.jobOwnerships.entries()) {
            const job = state.jobManager.get(jobId);
            if (!predicate(ownership, job)) continue;
            if (job) state.jobManager.cancel(jobId, reason);
            state.jobOwnerships.delete(jobId);
            cancelledJobIds.push(jobId);
        }
        return cancelledJobIds;
    }

    function cancelOwnedJobsForBlocks(ownership, blockIds, reason) {
        const expectedBlockIds = new Set(
            Array.from(blockIds || [], value => String(value)),
        );
        const ownsTarget = candidate => (
            String(candidate?.chatId) === String(ownership.chatId)
            && String(candidate?.mesId) === String(ownership.mesId)
            && String(candidate?.swipeId) === String(ownership.swipeId)
        );
        const cancelled = cancelOwnedJobs(
            (candidate, job) => (
                ownsTarget(candidate)
                && expectedBlockIds.has(String(job?.blockId))
            ),
            reason,
        );
        state.blockQueue?.clearWhere(task => (
            ownsTarget(task)
            && expectedBlockIds.has(String(task?.blockId))
        ), reason);
        return cancelled;
    }

    function cancelAllOwnedJobs(reason) {
        cancelOwnedJobs(() => true, reason);
        state.blockQueue?.clearWhere(() => true, reason);
    }

    function cancelOwnedJobsForMessage(mesId, reason) {
        const normalizedMesId = String(mesId);
        const cancelled = cancelOwnedJobs(
            ownership => String(ownership.mesId) === normalizedMesId,
            reason,
        );
        state.blockQueue?.clearWhere(
            task => String(task.mesId) === normalizedMesId,
            reason,
        );
        return cancelled;
    }

    function invalidateOwnedJobsForMessage(mesId, reason) {
        const cancelledJobIds = cancelOwnedJobsForMessage(mesId, reason);
        if (cancelledJobIds.length === 0) return;

        void cleanupInvalidatedMessage(mesId, cancelledJobIds).catch((error) => {
            if (!(error instanceof StaleMessageOwnershipError)) {
                console.error('[ih46] Failed to remove invalidated generation metadata:', error);
            }
        });
    }

    async function cleanupInvalidatedMessage(mesId, cancelledJobIds) {
        const ownership = captureMessageOwnership(state.context, mesId);
        const generations = getGenerationBindings(ownership.messageRef)
            .filter(generation => cancelledJobIds.includes(String(generation.jobId)));
        for (const generation of generations) {
            await removeOwnedGeneration(state.context, ownership, generation.jobId);
        }
    }

    function emitStoredGenerationPanels() {
        const chat = state.context?.chat || [];
        for (let mesId = 0; mesId < chat.length; mesId += 1) {
            for (const generation of getGenerationBindings(chat[mesId])) {
                let ownership;
                try {
                    ownership = captureMessageOwnership(state.context, mesId);
                } catch {
                    continue;
                }
                const runtimeJob = generation.jobId
                    ? state.jobManager?.get(generation.jobId)
                    : null;
                const storedUpdate = getStoredGenerationPanelUpdate(generation, runtimeJob);
                eventBus.emit(storedUpdate.event, createGenerationEventPayload({
                    jobId: generation.jobId || createGenerationJobId(),
                    ...serializeMessageOwnership(ownership),
                    images: getGenerationImageUrls(generation),
                    media: generation.media,
                    bindingId: generation.bindingId || generation.blockId || generation.jobId,
                    blockId: generation.blockId,
                    afterParagraph: generation.afterParagraph,
                    insertionIndex: generation.insertionIndex,
                    ...storedUpdate.payload,
                }));
            }
        }
    }

    // ── Generation control ──

    async function handleGenerationCancel(data) {
        const targetBindingId = data.blockId || data.bindingId;
        if (!targetsCurrentMessageOwnership(data, state.context)) {
            console.warn('[ih46] Ignoring stale generation cancel event', data);
            return;
        }

        console.log(`[ih46] Generation cancellation requested for ${data.mesId}`);
        const matchesQueuedTask = task => (
            String(task.chatId) === String(data.chatId)
            && String(task.mesId) === String(data.mesId)
            && (
                data.swipeId === undefined
                || data.swipeId === null
                || String(task.swipeId ?? '0') === String(data.swipeId)
            )
            && (
                !targetBindingId
                || String(task.bindingId || task.blockId) === String(targetBindingId)
            )
        );
        // Queue-only panels intentionally have no real jobId yet. Cancel by the
        // current message/swipe/binding identity before applying job-specific
        // validation, which may legitimately reject the panel's synthetic ID
        // while a sibling block owns ih46_generation.
        const cancelledQueued = state.blockQueue?.cancelWhere(
            matchesQueuedTask,
            'Cancelled by user',
        ) || [];

        if (!targetsCurrentGeneration(data, state.context)) {
            if (cancelledQueued.length === 0) {
                console.warn('[ih46] Ignoring stale generation cancel event', data);
            }
            return;
        }

        const job = state.jobManager?.get(data.jobId);
        const ownership = state.jobOwnerships.get(data.jobId);
        if (!job || !ownership) {
            if (cancelledQueued.length === 0) {
                console.warn(`[ih46] Cancel ignored because job ${data.jobId} is no longer active`);
            }
            return;
        }

        const cancelled = state.jobManager.cancel(data.jobId, 'Cancelled by user');
        try {
            await persistJobState(data.jobId, ownership, {
                ...data,
                state: cancelled.state,
                cancelReason: cancelled.cancelReason,
            }, [GEN_STATE.CANCELLED]);
        } catch (error) {
            if (!(error instanceof StaleMessageOwnershipError)) {
                console.error('[ih46] Failed to persist cancelled generation:', error);
            }
        }
    }

    function pickGenerationOverrides(overrides = {}) {
        const allowed = ['seed', 'width', 'height', 'steps', 'cfg', 'sampler', 'scheduler'];
        return Object.fromEntries(
            allowed
                .filter(key => overrides?.[key] !== undefined)
                .map(key => [key, overrides[key]]),
        );
    }

    async function triggerGeneration(mesId, queuedBlock = null, queueSignal = null, jobOptions = {}) {
        mesId = String(mesId);
        if (queueSignal?.aborted) {
            throw queueSignal.reason || new Error('Queued generation cancelled');
        }
        if (!state.generationService && GenerationService && state.comfyClient) {
            state.generationService = new GenerationService(
                { getSettings },
                state.comfyClient,
                getSharedComfyUIConnectionSession(),
            );
        }

        if (!state.generationService) {
            throw new Error('Image generation service is not available');
        }

        let ownership;
        try {
            ownership = captureMessageOwnership(state.context, mesId, {
                sourcePolicy: jobOptions.sourcePolicy,
            });
        } catch (error) {
            console.warn(`[ih46] Generation skipped for stale message ${mesId}:`, error.message);
            throw error;
        }

        // Resolve the whole job from one detached settings state so Character
        // Memory, scene assets, LoRAs, preflight, and persisted metadata agree.
        const settings = deepClone(getSettings());
        let block = queuedBlock;
        if (block) {
            const current = parseImgGenBlocks(ownership.sourceText, {
                startTag: settings.automation?.triggerTag || '[IMG_GEN]',
                endTag: settings.automation?.endTag || '[/IMG_GEN]',
            }).blocks.find(candidate => candidate.blockId === block.blockId);
            if (!current || !current.shouldGenerate) {
                throw new StaleMessageOwnershipError(
                    `IMG_GEN block ${block.blockId} is no longer eligible for generation`,
                );
            }
            block = current;
        }

        const identity = createGenerationEventPayload({
            jobId: createGenerationJobId(),
            ...serializeMessageOwnership(ownership),
            bindingId: jobOptions.bindingId || block?.blockId,
            afterParagraph: jobOptions.afterParagraph ?? null,
            insertionIndex: jobOptions.insertionIndex ?? null,
            retryOfJobId: jobOptions.retryOfJobId || null,
            ...(block ? {
                blockId: block.blockId,
                blockIndex: block.index,
            } : {}),
        });
        if (!state.jobManager) initJobManager();

        try {
            state.jobManager.create(identity, block ? {
                blockId: block.blockId,
                blockIndex: block.index,
            } : {});
        } catch (err) {
            if (err instanceof GenerationJobConflictError) {
                console.warn(`[ih46] Generation skipped because message ${mesId} already has an active job`);
                throw err;
            }
            console.error('[ih46] Failed to create generation job:', err);
            throw err;
        }
        state.jobOwnerships.set(identity.jobId, ownership);
        const jobSignal = state.jobManager.getSignal(identity.jobId);
        const forwardQueueAbort = () => {
            const job = state.jobManager?.get(identity.jobId);
            if (job && ![GEN_STATE.READY, GEN_STATE.ERROR, GEN_STATE.CANCELLED].includes(job.state)) {
                state.jobManager.cancel(identity.jobId, 'Queued generation cancelled');
            }
        };
        queueSignal?.addEventListener('abort', forwardQueueAbort, { once: true });
        let generationSnapshot = null;

        try {
            // 1. Persist queued metadata before asynchronous prompt/backend work.
            await persistJobState(identity.jobId, ownership, {
                ...identity,
                state: GEN_STATE.QUEUED,
                ...(block ? {
                    blockId: block.blockId,
                    blockIndex: block.index,
                    prompt: block.prompt,
                    rawPrompt: block.content.trim(),
                } : {}),
                bindingId: identity.bindingId || identity.jobId,
                afterParagraph: identity.afterParagraph,
                insertionIndex: identity.insertionIndex,
            }, [GEN_STATE.QUEUED]);

            // 2. Notify panel and enter the active generation state.
            eventBus.emit(EVENTS.GENERATION_START, identity);
            state.jobManager.transition(identity.jobId, GEN_STATE.GENERATING);
            eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
                ...identity,
                percent: 0,
                count: 0,
                totalCount: 1,
                stage: 'preparing',
            }));

            const workflowSelection = resolveGenerationWorkflowProfile(
                settings,
                block?.overrides,
            );
            const workflowProfile = workflowSelection.profile;
            const workflowRaw = applyRuntimeGenerationOverrides(
                workflowProfile.workflow,
                pickGenerationOverrides(block?.overrides),
            );

            const genSettings = {
                ...(settings.generation || {}),
                ...pickGenerationOverrides(block?.overrides),
            };
            const seed = genSettings.seed === -1 ? Math.floor(Math.random() * 4294967295) : (genSettings.seed || 0);
            const loraResolution = await resolveLorasForScene(
                state.context,
                Number(ownership.mesId),
                {
                    settings,
                    text: block?.prompt || ownership.sourceText,
                },
            );
            const characterMemoryContext = resolveSceneCharacterMemoryContext({
                settings,
                context: state.context,
                mesId: Number(ownership.mesId),
                sceneCharacters: loraResolution.characters,
            });

            const promptSettings = settings.promptInjection || {};
            if (!state.promptEngine) state.promptEngine = new IndependentPromptEngine();
            const promptCompilation = block
                ? {
                    source: 'img-gen-block',
                    prompt: block.prompt,
                    insertions: [{
                        afterParagraph: null,
                        prompt: block.prompt,
                        negativePrompt: block.negativePrompt || '',
                        overrides: block.overrides || {},
                    }],
                    warnings: [],
                }
                : await state.promptEngine.compile({
                    settings,
                    chat: state.context?.chat || [],
                    currentMesId: ownership.mesId,
                    fallbackText: ownership.sourceText,
                    context: state.context,
                    signal: jobSignal,
                    sceneCharacters: loraResolution.characters,
                    characterMemoryContext,
                });
            if (promptCompilation.warnings.length > 0) {
                console.warn('[ih46] Independent LLM response warnings:', promptCompilation.warnings);
            }
            const llmPrompt = promptCompilation.prompt;
            const composedPrompts = composeGenerationPrompts({
                prompt: llmPrompt,
                blockNegativePrompt: block?.negativePrompt || '',
                generation: genSettings,
                promptInjection: promptSettings,
                characterMemoryContext,
            });
            generationSnapshot = createGenerationContextSnapshot({
                identity,
                promptCompilation,
                composedPrompts,
                characterMemoryContext,
                loraResolution,
                workflowProfile: {
                    ...workflowProfile,
                    id: workflowSelection.registryKey,
                },
                generation: genSettings,
                seed,
            });
            // Persist the immutable context before preflight/submission so a
            // user-cancelled in-flight job remains auditable after reload.
            await persistJobState(identity.jobId, ownership, {
                ...identity,
                state: GEN_STATE.GENERATING,
                generationSnapshot,
                prompt: llmPrompt,
                promptSource: promptCompilation.source,
                ...(block ? {
                    blockId: block.blockId,
                    blockIndex: block.index,
                    rawPrompt: block.content.trim(),
                } : {}),
                bindingId: identity.bindingId || identity.jobId,
                afterParagraph: identity.afterParagraph,
                insertionIndex: identity.insertionIndex,
            }, [GEN_STATE.GENERATING]);
            const params = generationSettingsToParams({
                ...genSettings,
                negativePrompt: composedPrompts.negative,
            }, composedPrompts.positive, seed);
            const dynamicOverrides = Object.fromEntries(Object.entries(
                workflowProfile?.parameterMap || {},
            ).filter(([, value]) => value !== ''));
            Object.assign(params, dynamicOverrides);

            const request = {
                workflowRaw,
                params,
                context: state.context,
                generationSnapshot,
                connection: {
                    url: `${settings.comfyui.protocol}://${settings.comfyui.host}:${settings.comfyui.port}`,
                    auth: settings.comfyui.apiKey,
                },
                signal: jobSignal,
                onProgress: progress => {
                    const job = state.jobManager?.get(identity.jobId);
                    if (!job || job.state !== GEN_STATE.GENERATING) return;
                    const value = Number(progress?.value);
                    const max = Number(progress?.max);
                    const percent = Number(progress?.percent);
                    eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
                        ...identity,
                        ...progress,
                        percent: Number.isFinite(percent)
                            ? Math.min(100, Math.max(0, Math.round(percent)))
                            : undefined,
                        count: Number.isFinite(value) ? value : undefined,
                        totalCount: Number.isFinite(max) && max > 0 ? max : undefined,
                    }));
                },
            };

            if (jobSignal?.aborted || state.jobManager.get(identity.jobId)?.state === GEN_STATE.CANCELLED) {
                throw jobSignal?.reason || new Error('Generation cancelled');
            }
            const result = await state.generationService.generate(request);
            if (state.jobManager.get(identity.jobId)?.state === GEN_STATE.CANCELLED) {
                throw jobSignal?.reason || new Error('Generation cancelled');
            }
            state.jobManager.transition(identity.jobId, GEN_STATE.DOWNLOADING);
            eventBus.emit(EVENTS.GENERATION_PROGRESS, createGenerationEventPayload({
                ...identity,
                percent: 100,
                count: 1,
                totalCount: 1,
                stage: 'persisting',
            }));

            const transientImages = result.images.map(img => img.format
                ? `data:image/${img.format};base64,${img.base64}`
                : `data:image/png;base64,${img.base64}`);
            if (!state.mediaRepository) initMediaRepository();
            const media = await state.mediaRepository.persistImages(transientImages, {
                folder: 'Image Helper v46',
                signal: jobSignal,
            });
            const images = media.map(item => item.url);

            // 3. Persist results
            await persistJobState(identity.jobId, ownership, {
                ...identity,
                state: GEN_STATE.READY,
                media,
                preflight: result.preflight,
                prompt: llmPrompt,
                promptSource: promptCompilation.source,
                insertionCount: promptCompilation.insertions.length,
                generationSnapshot,
                ...(block ? {
                    blockId: block.blockId,
                    blockIndex: block.index,
                    rawPrompt: block.content.trim(),
                } : {}),
                bindingId: identity.bindingId || identity.jobId,
                afterParagraph: identity.afterParagraph,
                insertionIndex: identity.insertionIndex,
            }, [GEN_STATE.DOWNLOADING]);
            state.jobManager.complete(identity.jobId, {
                imageCount: result.images.length,
            });

            eventBus.emit(EVENTS.GENERATION_COMPLETE, createGenerationEventPayload({
                ...identity,
                images,
                media,
            }));

            console.log('[ih46] Generation complete:', {
                jobId: identity.jobId,
                imageCount: media.length,
                mediaIds: media.map(item => item.id),
            });
            return {
                ...result,
                identity,
                images,
                media,
                generationSnapshot,
            };
        } catch (err) {
            const job = state.jobManager.get(identity.jobId);
            if (job?.state === GEN_STATE.CANCELLED) {
                throw err;
            }

            if (err instanceof StaleMessageOwnershipError) {
                if (job) state.jobManager.cancel(identity.jobId, err.message);
                console.warn(`[ih46] Generation ownership expired for message ${mesId}:`, err.message);
                throw err;
            }

            const failed = state.jobManager.fail(identity.jobId, err);
            console.error('[ih46] Generation failed:', err);
            try {
                await persistJobState(identity.jobId, ownership, {
                    ...identity,
                    state: GEN_STATE.ERROR,
                    error: failed.error,
                    ...(generationSnapshot ? { generationSnapshot } : {}),
                    ...(block ? {
                        blockId: block.blockId,
                        blockIndex: block.index,
                        prompt: block.prompt,
                        rawPrompt: block.content.trim(),
                    } : {}),
                    bindingId: identity.bindingId || identity.jobId,
                    afterParagraph: identity.afterParagraph,
                    insertionIndex: identity.insertionIndex,
                }, [GEN_STATE.ERROR]);
            } catch (persistenceError) {
                if (!(persistenceError instanceof StaleMessageOwnershipError)) {
                    console.error('[ih46] Failed to persist generation error:', persistenceError);
                }
            }

            eventBus.emit(EVENTS.GENERATION_ERROR, createGenerationEventPayload({
                ...identity,
                error: failed.error,
            }));
            throw err;
        } finally {
            queueSignal?.removeEventListener('abort', forwardQueueAbort);
            state.jobOwnerships.delete(identity.jobId);
        }
    }

    // ── Exports ──

    return {
        // Streaming
        beginStreamingGeneration,
        ingestStreamingSnapshot,
        resetStreamingGeneration,
        handleStreamingBlocksReady,
        // Job lifecycle
        cancelOwnedJobsForBlocks,
        cancelAllOwnedJobs,
        invalidateOwnedJobsForMessage,
        emitStoredGenerationPanels,
        // Generation control
        handleGenerationCancel,
        triggerGeneration,
    };
}
