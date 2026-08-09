import assert from 'node:assert/strict';
import test from 'node:test';

import { EVENTS, GEN_STATE } from '../lib/constants.js';
import * as eventBus from '../lib/events.js';
import {
    createGenerationOrchestrator,
    getStoredGenerationPanelUpdate,
} from '../lib/generation-orchestrator.js';
import { resolveStoredGenerationForSession } from '../ui/components/inline-image-panel.js';

test('stored panel routing preserves terminal state and fails interrupted sessions safe', () => {
    assert.deepEqual(
        getStoredGenerationPanelUpdate({ state: GEN_STATE.READY }),
        {
            event: EVENTS.GENERATION_COMPLETE,
            payload: { state: GEN_STATE.READY },
        },
    );
    assert.equal(
        getStoredGenerationPanelUpdate({ state: GEN_STATE.ERROR, error: 'offline' }).event,
        EVENTS.GENERATION_ERROR,
    );
    assert.equal(
        getStoredGenerationPanelUpdate({ state: GEN_STATE.CANCELLED }).event,
        EVENTS.GENERATION_STATE_CHANGED,
    );

    const interrupted = getStoredGenerationPanelUpdate({ state: GEN_STATE.GENERATING });
    assert.equal(interrupted.event, EVENTS.GENERATION_ERROR);
    assert.equal(interrupted.payload.state, GEN_STATE.ERROR);
    assert.equal(interrupted.payload.interruptedState, GEN_STATE.GENERATING);
    assert.match(interrupted.payload.error, /Thử lại/);

    const cancelledRuntime = getStoredGenerationPanelUpdate(
        { state: GEN_STATE.GENERATING },
        { state: GEN_STATE.CANCELLED, cancelReason: 'Chat changed' },
    );
    assert.equal(cancelledRuntime.event, EVENTS.GENERATION_STATE_CHANGED);
    assert.equal(cancelledRuntime.payload.state, GEN_STATE.CANCELLED);
    assert.equal(cancelledRuntime.payload.cancelReason, 'Chat changed');
});

test('panel session state uses live job state and rejects orphaned spinners', () => {
    const stored = {
        jobId: 'job-1',
        bindingId: 'block-a',
        state: GEN_STATE.GENERATING,
        unknownFutureField: { keep: true },
    };

    const active = resolveStoredGenerationForSession(stored, {
        runtimeJob: { jobId: 'job-1', state: GEN_STATE.GENERATING },
    });
    assert.equal(active.state, GEN_STATE.GENERATING);
    assert.deepEqual(active.unknownFutureField, { keep: true });

    const cancelled = resolveStoredGenerationForSession(stored, {
        runtimeJob: { jobId: 'job-1', state: GEN_STATE.CANCELLED, cancelReason: 'Chat changed' },
    });
    assert.equal(cancelled.state, GEN_STATE.CANCELLED);
    assert.equal(cancelled.cancelReason, 'Chat changed');

    const interrupted = resolveStoredGenerationForSession(stored);
    assert.equal(interrupted.state, GEN_STATE.ERROR);
    assert.equal(interrupted.interruptedState, GEN_STATE.GENERATING);
    assert.match(interrupted.error, /Thử lại/);
});

test('chat reopen emits complete only for ready bindings', () => {
    const message = {
        mes: 'Saved generation states',
        send_date: 'message-1',
        swipe_id: 0,
        extra: {
            ih46_generations: [
                { jobId: 'job-ready', bindingId: 'ready', state: GEN_STATE.READY },
                { jobId: 'job-error', bindingId: 'error', state: GEN_STATE.ERROR, error: 'offline' },
                { jobId: 'job-cancelled', bindingId: 'cancelled', state: GEN_STATE.CANCELLED },
                { jobId: 'job-interrupted', bindingId: 'interrupted', state: GEN_STATE.GENERATING },
            ],
        },
    };
    const state = {
        context: {
            chat: [message],
            getCurrentChatId: () => 'chat-a',
        },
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
    const emitted = [];
    const unsubscribers = [
        EVENTS.GENERATION_COMPLETE,
        EVENTS.GENERATION_ERROR,
        EVENTS.GENERATION_STATE_CHANGED,
    ].map(event => eventBus.on(event, payload => emitted.push({ event, payload })));

    try {
        orchestrator.emitStoredGenerationPanels();
    } finally {
        for (const unsubscribe of unsubscribers) unsubscribe();
    }

    assert.deepEqual(
        emitted.map(item => [item.event, item.payload.jobId, item.payload.state]),
        [
            [EVENTS.GENERATION_COMPLETE, 'job-ready', GEN_STATE.READY],
            [EVENTS.GENERATION_ERROR, 'job-error', GEN_STATE.ERROR],
            [EVENTS.GENERATION_STATE_CHANGED, 'job-cancelled', GEN_STATE.CANCELLED],
            [EVENTS.GENERATION_ERROR, 'job-interrupted', GEN_STATE.ERROR],
        ],
    );
});
