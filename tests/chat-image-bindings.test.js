import assert from 'node:assert/strict';
import test from 'node:test';

import {
    getGenerationBindings,
    removeGenerationBindingById,
    removeGenerationBindingsByBlockIds,
    upsertGenerationBinding,
} from '../lib/chat-image-bindings.js';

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
