import assert from 'node:assert/strict';
import test from 'node:test';

import {
    ChatPersistenceError,
    persistOwnedGeneration,
    removeOwnedGeneration,
} from '../lib/chat-persistence.js';
import {
    captureMessageOwnership,
    StaleMessageOwnershipError,
} from '../lib/message-ownership.js';

function makeContext(saveChat) {
    return {
        chat: [{
            mes: 'prompt',
            send_date: 'message-1',
            swipe_id: 0,
            extra: {
                existing: true,
                ih46_generation: { state: 'idle' },
            },
        }],
        getCurrentChatId: () => 'chat-a',
        saveChat,
    };
}

test('owned persistence awaits saveChat before resolving', async () => {
    const order = [];
    const context = makeContext(async () => {
        order.push('save-start');
        await Promise.resolve();
        order.push('save-end');
    });
    const ownership = captureMessageOwnership(context, 0);

    await persistOwnedGeneration(context, ownership, { state: 'queued' });
    order.push('resolved');

    assert.deepStrictEqual(order, ['save-start', 'save-end', 'resolved']);
    assert.deepStrictEqual(context.chat[0].extra.ih46_generation, { state: 'queued' });
});

test('P1-05 persists sibling paragraph generations without overwriting them', async () => {
    const context = makeContext(async () => {});
    delete context.chat[0].extra.ih46_generation;
    const ownership = captureMessageOwnership(context, 0);

    await persistOwnedGeneration(context, ownership, {
        jobId: 'job-a',
        bindingId: 'block-a',
        blockId: 'block-a',
        afterParagraph: 1,
        state: 'ready',
        images: ['a.png'],
    });
    await persistOwnedGeneration(context, ownership, {
        jobId: 'job-b',
        bindingId: 'block-b',
        blockId: 'block-b',
        afterParagraph: 2,
        state: 'queued',
        images: [],
    });

    assert.deepStrictEqual(
        context.chat[0].extra.ih46_generations.map(item => item.bindingId),
        ['block-a', 'block-b'],
    );
    assert.deepStrictEqual(context.chat[0].extra.ih46_generations[0].images, ['a.png']);
    assert.equal(context.chat[0].extra.ih46_generation.jobId, 'job-b');
});

test('P2-04D.7B retry persistence keeps old media until success then appends the result', async () => {
    const context = makeContext(async () => {});
    context.chat[0].extra.ih46_generation = {
        bindingId: 'block-a',
        jobId: 'job-old',
        state: 'ready',
        media: [{ id: 'old', url: 'old.png' }],
        activeImageIndex: 0,
        unknown: { keep: true },
    };
    context.chat[0].extra.ih46_generations = [{
        ...context.chat[0].extra.ih46_generation,
    }];
    const ownership = captureMessageOwnership(context, 0);

    await persistOwnedGeneration(context, ownership, {
        bindingId: 'block-a',
        jobId: 'job-new',
        state: 'queued',
    }, { mediaMode: 'preserve' });

    assert.deepEqual(
        context.chat[0].extra.ih46_generations[0].media.map(item => item.id),
        ['old'],
    );
    assert.deepEqual(context.chat[0].extra.ih46_generations[0].unknown, { keep: true });

    await persistOwnedGeneration(context, ownership, {
        bindingId: 'block-a',
        jobId: 'job-new',
        state: 'ready',
        media: [{ id: 'new', url: 'new.png' }],
    }, { mediaMode: 'append' });

    const binding = context.chat[0].extra.ih46_generations[0];
    assert.deepEqual(binding.media.map(item => item.id), ['old', 'new']);
    assert.equal(binding.activeImageIndex, 1);
    assert.deepEqual(binding.unknown, { keep: true });
    assert.deepEqual(
        context.chat[0].extra.ih46_generation.media.map(item => item.id),
        ['old', 'new'],
    );
});

test('save failure rolls generation metadata back without losing other fields', async () => {
    const context = makeContext(async () => {
        throw new Error('disk unavailable');
    });
    const ownership = captureMessageOwnership(context, 0);

    await assert.rejects(
        persistOwnedGeneration(context, ownership, { state: 'ready' }),
        ChatPersistenceError,
    );
    assert.deepStrictEqual(context.chat[0].extra, {
        existing: true,
        ih46_generation: { state: 'idle' },
    });
});

test('ownership changing during save rejects and rolls metadata back', async () => {
    let context;
    context = makeContext(async () => {
        context.chat[0].swipe_id = 1;
        context.chat[0].mes = 'different swipe';
    });
    const ownership = captureMessageOwnership(context, 0);

    await assert.rejects(
        persistOwnedGeneration(context, ownership, { state: 'ready' }),
        StaleMessageOwnershipError,
    );
    assert.deepStrictEqual(context.chat[0].extra.ih46_generation, { state: 'idle' });
});

test('stale ownership is rejected before mutating or saving', async () => {
    let saveCalls = 0;
    const context = makeContext(async () => saveCalls++);
    const ownership = captureMessageOwnership(context, 0);
    context.getCurrentChatId = () => 'chat-b';

    await assert.rejects(
        persistOwnedGeneration(context, ownership, { state: 'ready' }),
        StaleMessageOwnershipError,
    );
    assert.equal(saveCalls, 0);
    assert.deepStrictEqual(context.chat[0].extra.ih46_generation, { state: 'idle' });
});

test('owned removal awaits save and only removes the expected job metadata', async () => {
    let saveCalls = 0;
    const context = makeContext(async () => saveCalls++);
    context.chat[0].extra.ih46_generation = { jobId: 'job-1', state: 'queued' };
    const ownership = captureMessageOwnership(context, 0);

    assert.equal(await removeOwnedGeneration(context, ownership, 'job-other'), false);
    assert.equal(saveCalls, 0);
    assert.equal(await removeOwnedGeneration(context, ownership, 'job-1'), true);
    assert.equal(saveCalls, 1);
    assert.equal('ih46_generation' in context.chat[0].extra, false);
    assert.equal(context.chat[0].extra.existing, true);
});

test('owned removal rolls metadata back when save fails', async () => {
    const context = makeContext(async () => {
        throw new Error('save failed');
    });
    context.chat[0].extra.ih46_generation = { jobId: 'job-1', state: 'queued' };
    const ownership = captureMessageOwnership(context, 0);

    await assert.rejects(
        removeOwnedGeneration(context, ownership, 'job-1'),
        ChatPersistenceError,
    );
    assert.deepStrictEqual(
        context.chat[0].extra.ih46_generation,
        { jobId: 'job-1', state: 'queued' },
    );
});
