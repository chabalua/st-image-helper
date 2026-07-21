import assert from 'node:assert/strict';
import test from 'node:test';

import { GEN_STATE } from '../lib/constants.js';
import { SequentialGenerationQueue } from '../lib/sequential-generation-queue.js';

function task(blockId, overrides = {}) {
    return {
        id: `chat-a:4:0:${blockId}`,
        chatId: 'chat-a',
        mesId: '4',
        blockId,
        block: { blockId, prompt: `prompt ${blockId}` },
        ...overrides,
    };
}

test('P1-02 drains multiple blocks strictly in insertion order', async () => {
    const calls = [];
    let active = 0;
    let maxActive = 0;
    const queue = new SequentialGenerationQueue({
        worker: async item => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            calls.push(item.blockId);
            await Promise.resolve();
            active -= 1;
            return `${item.blockId}.png`;
        },
    });

    queue.enqueue(task('block-a'));
    queue.enqueue(task('block-b'));
    const result = await queue.drain();

    assert.deepEqual(calls, ['block-a', 'block-b']);
    assert.equal(maxActive, 1);
    assert.deepEqual(result.map(item => item.state), [GEN_STATE.READY, GEN_STATE.READY]);
    assert.deepEqual(result.map(item => item.result), ['block-a.png', 'block-b.png']);
});

test('P1-02 deduplicates the same message block across repeated scans', async () => {
    let calls = 0;
    const queue = new SequentialGenerationQueue({
        worker: async () => {
            calls += 1;
        },
    });

    const first = queue.enqueue(task('block-a'));
    const duplicate = queue.enqueue(task('block-a'));
    await queue.drain();

    assert.equal(first.id, duplicate.id);
    assert.equal(queue.snapshot().length, 1);
    assert.equal(calls, 1);
});

test('P1-02 continues with later blocks after one worker failure', async () => {
    const queue = new SequentialGenerationQueue({
        worker: async item => {
            if (item.blockId === 'block-a') throw new Error('ComfyUI offline');
            return 'ok.png';
        },
    });

    queue.enqueue(task('block-a'));
    queue.enqueue(task('block-b'));
    await queue.drain();
    const snapshot = queue.snapshot();

    assert.equal(snapshot[0].state, GEN_STATE.ERROR);
    assert.equal(snapshot[0].error, 'ComfyUI offline');
    assert.equal(snapshot[1].state, GEN_STATE.READY);
});

test('P1-02 cancellation aborts the active block and clears queued siblings', async () => {
    let release;
    const waiting = new Promise(resolve => {
        release = resolve;
    });
    const queue = new SequentialGenerationQueue({
        worker: async (_item, signal) => {
            await waiting;
            if (signal.aborted) throw signal.reason;
        },
    });

    queue.enqueue(task('block-a'));
    queue.enqueue(task('block-b'));
    const draining = queue.drain();
    await Promise.resolve();
    queue.clearWhere(item => item.mesId === '4', 'Message edited');
    release();
    await draining;

    assert.deepEqual(queue.snapshot(), []);
});

test('P1-02 applies the configured delay only between queued blocks', async () => {
    const waits = [];
    const queue = new SequentialGenerationQueue({
        worker: async () => {},
        getDelayMs: () => 125,
        wait: async delay => {
            waits.push(delay);
        },
    });

    queue.enqueue(task('block-a'));
    queue.enqueue(task('block-b'));
    await queue.drain();

    assert.deepEqual(waits, [125]);
});
