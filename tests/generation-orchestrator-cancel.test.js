import assert from 'node:assert/strict';
import test from 'node:test';

import { GEN_STATE } from '../lib/constants.js';
import { createGenerationOrchestrator } from '../lib/generation-orchestrator.js';

function createHarness(overrides = {}) {
    const message = {
        mes: '[IMG_GEN] prompt [/IMG_GEN]',
        send_date: 'message-1',
        swipe_id: 0,
        extra: overrides.extra || {},
    };
    const cancelled = [];
    const state = {
        context: {
            chat: [message],
            getCurrentChatId: () => 'chat-a',
        },
        comfyClient: null,
        generationService: null,
        jobManager: null,
        blockQueue: {
            cancelWhere(predicate, reason) {
                const tasks = overrides.tasks || [];
                const matches = tasks.filter(predicate).map(task => ({
                    ...task,
                    state: GEN_STATE.CANCELLED,
                    cancelReason: reason,
                }));
                cancelled.push(...matches);
                return matches;
            },
        },
        promptEngine: null,
        mediaRepository: null,
        streamDetector: null,
        activeStream: null,
        streamSequence: 0,
        jobOwnerships: new Map(),
        jobPersistenceChains: new Map(),
    };
    const orchestrator = createGenerationOrchestrator({
        state,
        getSettings: () => ({ automation: {} }),
        queueMessageBlocks: () => ({ queuedCount: 0 }),
        initMediaRepository: () => {},
        initJobManager: () => {},
        initStreamingDetector: () => {},
        GenerationService: null,
    });
    return { orchestrator, cancelled };
}

test('queued-only panel cancellation matches stable binding identity without a jobId', async () => {
    const matchingTask = {
        id: 'chat-a:0:0:block-a',
        chatId: 'chat-a',
        mesId: '0',
        swipeId: '0',
        bindingId: 'block-a',
        blockId: 'block-a',
        state: GEN_STATE.QUEUED,
    };
    const otherTask = {
        ...matchingTask,
        id: 'chat-a:0:0:block-b',
        bindingId: 'block-b',
        blockId: 'block-b',
    };
    const { orchestrator, cancelled } = createHarness({
        tasks: [matchingTask, otherTask],
        extra: {
            ih46_generation: { jobId: 'active-sibling-job' },
            ih46_generations: [{ jobId: 'active-sibling-job', bindingId: 'block-b' }],
        },
    });

    await orchestrator.handleGenerationCancel({
        jobId: 'synthetic-panel-job',
        chatId: 'chat-a',
        mesId: '0',
        swipeId: '0',
        bindingId: 'block-a',
    });

    assert.deepEqual(cancelled.map(task => task.bindingId), ['block-a']);
    assert.equal(cancelled[0].state, GEN_STATE.CANCELLED);
    assert.equal(cancelled[0].cancelReason, 'Cancelled by user');
});

test('queued-only cancellation does not cross swipe ownership', async () => {
    const { orchestrator, cancelled } = createHarness({
        tasks: [{
            id: 'chat-a:0:1:block-a',
            chatId: 'chat-a',
            mesId: '0',
            swipeId: '1',
            bindingId: 'block-a',
            blockId: 'block-a',
            state: GEN_STATE.QUEUED,
        }],
    });

    await orchestrator.handleGenerationCancel({
        jobId: 'synthetic-panel-job',
        chatId: 'chat-a',
        mesId: '0',
        swipeId: '0',
        bindingId: 'block-a',
    });

    assert.deepEqual(cancelled, []);
});
