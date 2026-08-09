import assert from 'node:assert/strict';
import test from 'node:test';

import { GEN_STATE } from '../lib/constants.js';
import {
    GenerationJobConflictError,
    GenerationJobManager,
    GenerationJobTransitionError,
} from '../lib/generation-job-manager.js';

function identity(jobId, mesId = '4', chatId = 'chat-a') {
    return { jobId, mesId, chatId };
}

test('job manager creates a queued job and emits normalized state', () => {
    const states = [];
    const manager = new GenerationJobManager({
        now: () => 100,
        onStateChange: payload => states.push(payload),
    });

    const job = manager.create(identity('job-1', 4));

    assert.equal(job.state, GEN_STATE.QUEUED);
    assert.equal(job.mesId, '4');
    assert.equal(job.chatId, 'chat-a');
    assert.equal(states.length, 1);
    assert.equal(states[0].jobId, 'job-1');
    assert.ok(manager.getSignal('job-1') instanceof AbortSignal);
});

test('job manager preserves optional IMG_GEN block identity in state events', () => {
    const states = [];
    const manager = new GenerationJobManager({
        onStateChange: payload => states.push(payload),
    });

    const job = manager.create({
        ...identity('job-block'),
        blockId: 'img_abc_0',
        blockIndex: 2,
    });

    assert.equal(job.blockId, 'img_abc_0');
    assert.equal(job.blockIndex, 2);
    assert.equal(states[0].blockId, 'img_abc_0');
});

test('job manager preserves retry lineage without reusing the previous job identity', () => {
    const manager = new GenerationJobManager();
    const job = manager.create({
        ...identity('job-retry'),
        retryOfJobId: 'job-failed',
    });

    assert.equal(job.jobId, 'job-retry');
    assert.equal(job.retryOfJobId, 'job-failed');
    assert.equal(manager.get('job-retry').retryOfJobId, 'job-failed');
});

test('P1-05 job events preserve paragraph binding identity', () => {
    const events = [];
    const manager = new GenerationJobManager({
        onStateChange: event => events.push(event),
    });

    manager.create({
        jobId: 'job-paragraph',
        chatId: 'chat-a',
        mesId: '7',
        blockId: 'block-a',
        bindingId: 'block-a',
        afterParagraph: 2,
        insertionIndex: 1,
    });

    assert.equal(events[0].bindingId, 'block-a');
    assert.equal(events[0].afterParagraph, 2);
    assert.equal(events[0].insertionIndex, 1);
});

test('job manager rejects a second active job for the same chat message', () => {
    const manager = new GenerationJobManager();
    manager.create(identity('job-1'));

    assert.throws(
        () => manager.create(identity('job-2')),
        GenerationJobConflictError,
    );

    manager.transition('job-1', GEN_STATE.GENERATING);
    manager.complete('job-1');
    assert.equal(manager.create(identity('job-2')).state, GEN_STATE.QUEUED);
});

test('cancel aborts the signal, releases the owner, and stays cancelled', () => {
    const manager = new GenerationJobManager();
    manager.create(identity('job-1'));
    const signal = manager.getSignal('job-1');

    const cancelled = manager.cancel('job-1', 'User cancelled');

    assert.equal(signal.aborted, true);
    assert.equal(cancelled.state, GEN_STATE.CANCELLED);
    assert.equal(cancelled.cancelReason, 'User cancelled');
    assert.equal(cancelled.finishedAt !== null, true);
    assert.equal(manager.getSignal('job-1'), null);
    assert.equal(manager.fail('job-1', new Error('late abort')).state, GEN_STATE.CANCELLED);
    assert.equal(manager.create(identity('job-2')).state, GEN_STATE.QUEUED);
});

test('invalid state transitions fail closed', () => {
    const manager = new GenerationJobManager();
    manager.create(identity('job-1'));

    assert.throws(
        () => manager.complete('job-1'),
        GenerationJobTransitionError,
    );

    manager.transition('job-1', GEN_STATE.GENERATING);
    assert.equal(manager.complete('job-1').state, GEN_STATE.READY);
});

test('failure releases controller and records a safe error message', () => {
    const manager = new GenerationJobManager();
    manager.create(identity('job-1'));
    manager.transition('job-1', GEN_STATE.GENERATING);

    const failed = manager.fail('job-1', new Error('ComfyUI offline'));

    assert.equal(failed.state, GEN_STATE.ERROR);
    assert.equal(failed.error, 'ComfyUI offline');
    assert.equal(manager.getSignal('job-1'), null);
    assert.equal(manager.getActiveForMessage('chat-a', '4'), null);
});

test('dispose cancels all active signals and clears retained jobs', () => {
    const manager = new GenerationJobManager();
    manager.create(identity('job-1', '1'));
    manager.create(identity('job-2', '2'));
    const firstSignal = manager.getSignal('job-1');
    const secondSignal = manager.getSignal('job-2');

    manager.dispose();

    assert.equal(firstSignal.aborted, true);
    assert.equal(secondSignal.aborted, true);
    assert.equal(manager.get('job-1'), null);
    assert.equal(manager.get('job-2'), null);
});
