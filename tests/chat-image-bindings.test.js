import assert from 'node:assert/strict';
import test from 'node:test';

import {
    getGenerationBindings,
    hasGenerationBinding,
    mergeGenerationBinding,
    removeGenerationBindingById,
    removeGenerationBindingsByBlockIds,
    upsertGenerationBinding,
} from '../lib/chat-image-bindings.js';

test('automation can detect a persisted block across canonical and legacy identities', () => {
    const message = {
        extra: {
            ih46_generations: [
                { bindingId: 'block-a', state: 'ready' },
                { blockId: 'block-b', state: 'cancelled' },
                { jobId: 'legacy-job', state: 'error' },
            ],
        },
    };

    assert.equal(hasGenerationBinding(message, 'block-a'), true);
    assert.equal(hasGenerationBinding(message, 'block-b'), true);
    assert.equal(hasGenerationBinding(message, 'legacy-job'), true);
    assert.equal(hasGenerationBinding(message, 'block-new'), false);
    assert.equal(hasGenerationBinding(message, ''), false);
});

test('P1-05 upgrades legacy generation metadata into a binding collection', () => {
    const message = {
        extra: {
            ih46_generation: {
                jobId: 'legacy-job',
                blockId: 'legacy-block',
                images: ['legacy.png'],
            },
        },
    };

    assert.deepEqual(getGenerationBindings(message), [{
        jobId: 'legacy-job',
        blockId: 'legacy-block',
        images: ['legacy.png'],
    }]);
});

test('P2-04D.5c removes every old block binding and keeps unrelated metadata', () => {
    const existing = [
        { bindingId: 'old-a', blockId: 'old-a', media: [{ id: 'a' }] },
        { bindingId: 'legacy-binding', blockId: 'old-b', media: [{ id: 'b' }] },
        { bindingId: 'keep', blockId: 'keep', custom: { untouched: true } },
    ];

    assert.deepEqual(
        removeGenerationBindingsByBlockIds(existing, ['old-a', 'old-b']),
        [{ bindingId: 'keep', blockId: 'keep', custom: { untouched: true } }],
    );
});

test('P1-05 upserts one binding without replacing sibling paragraph images', () => {
    const existing = [
        { bindingId: 'block-a', afterParagraph: 1, state: 'ready', images: ['a.png'] },
        { bindingId: 'block-b', afterParagraph: 2, state: 'queued', images: [] },
    ];
    const updated = upsertGenerationBinding(existing, {
        bindingId: 'block-b',
        afterParagraph: 2,
        state: 'ready',
        images: ['b.png'],
    });

    assert.deepEqual(updated, [
        { bindingId: 'block-a', afterParagraph: 1, state: 'ready', images: ['a.png'] },
        { bindingId: 'block-b', afterParagraph: 2, state: 'ready', images: ['b.png'] },
    ]);
    assert.notEqual(updated, existing);
});

test('P2-04B removes only the expected prompt block binding', () => {
    const existing = [
        { bindingId: 'block-a', blockId: 'block-a' },
        { bindingId: 'block-b', blockId: 'block-b' },
    ];

    assert.deepEqual(removeGenerationBindingById(existing, 'block-a'), [
        { bindingId: 'block-b', blockId: 'block-b' },
    ]);
});

test('P2-04D.7B preserves the current gallery during retry lifecycle updates', () => {
    const previous = {
        bindingId: 'block-a',
        jobId: 'job-old',
        state: 'ready',
        activeImageIndex: 1,
        media: [
            { id: 'a', url: 'a.png' },
            { id: 'b', url: 'b.png' },
        ],
        unknown: { keep: true },
    };

    const queued = mergeGenerationBinding(previous, {
        bindingId: 'block-a',
        jobId: 'job-new',
        state: 'queued',
    }, 'preserve');

    assert.equal(queued.jobId, 'job-new');
    assert.equal(queued.state, 'queued');
    assert.equal(queued.activeImageIndex, 1);
    assert.deepEqual(queued.media.map(item => item.id), ['a', 'b']);
    assert.deepEqual(queued.unknown, { keep: true });
    assert.notEqual(queued.media, previous.media);
});

test('P2-04D.7B appends successful retry media, dedupes it, and selects the newest image', () => {
    const result = mergeGenerationBinding({
        bindingId: 'block-a',
        media: [
            { id: 'a', url: 'a.png' },
            { id: 'b', url: 'b.png' },
        ],
        images: ['stale-legacy.png'],
        activeImageIndex: 0,
        unknown: 'keep',
    }, {
        bindingId: 'block-a',
        jobId: 'job-new',
        state: 'ready',
        media: [
            { id: 'b', url: 'b.png' },
            { id: 'c', url: 'c.png' },
        ],
    }, 'append');

    assert.deepEqual(result.media.map(item => item.id), ['a', 'b', 'c']);
    assert.equal(result.activeImageIndex, 2);
    assert.equal(result.unknown, 'keep');
    assert.equal('images' in result, false);
});
