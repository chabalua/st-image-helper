import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildVisualContinuityContext,
    collectVisualContinuityEntries,
} from '../lib/visual-continuity-context.js';

function generation({
    state = 'ready',
    prompt = '',
    snapshotPrompt = '',
    insertionIndex = null,
    bindingId = null,
} = {}) {
    return {
        state,
        prompt,
        insertionIndex,
        bindingId,
        ...(snapshotPrompt ? {
            generationSnapshot: {
                scene: { positivePrompt: snapshotPrompt },
            },
        } : {}),
    };
}

test('visual continuity uses only completed images and prefers the exact ComfyUI snapshot prompt', () => {
    const chat = [{
        mes: 'Previous turn',
        extra: {
            ih46_generations: [
                generation({
                    bindingId: 'ready-old',
                    insertionIndex: 0,
                    prompt: 'compiled fallback old',
                    snapshotPrompt: 'exact visual state old',
                }),
                generation({
                    bindingId: 'failed',
                    insertionIndex: 1,
                    state: 'error',
                    snapshotPrompt: 'must not be remembered',
                }),
                generation({
                    bindingId: 'ready-new',
                    insertionIndex: 2,
                    prompt: 'latest completed visual state',
                }),
                generation({
                    bindingId: 'planned',
                    insertionIndex: 3,
                    state: 'idle',
                    prompt: 'future planned state',
                }),
            ],
        },
    }, { mes: 'Current turn' }];

    const entries = collectVisualContinuityEntries({
        chat,
        currentMesId: 1,
    });
    assert.deepEqual(entries.map(item => item.prompt), [
        'exact visual state old',
        'latest completed visual state',
    ]);

    const context = buildVisualContinuityContext({ chat, currentMesId: 1 });
    assert.match(context, /latest visible state/);
    assert.match(context, /exact visual state old/);
    assert.match(context, /latest completed visual state/);
    assert.doesNotMatch(context, /must not be remembered|future planned state/);
});

test('visual continuity scans beyond the ordinary chat-history window and remains bounded', () => {
    const chat = [{
        mes: 'Old generated turn',
        extra: {
            ih46_generation: generation({
                snapshotPrompt: 'remembered state '.repeat(300),
            }),
        },
    }, ...Array.from({ length: 12 }, (_, index) => ({ mes: `Later message ${index}` }))];

    const entries = collectVisualContinuityEntries({
        chat,
        currentMesId: chat.length,
        maxEntries: 1,
        maxPromptChars: 120,
        maxTotalChars: 120,
    });
    assert.equal(entries.length, 1);
    assert.ok(entries[0].prompt.length <= 120);
    assert.match(entries[0].prompt, /…$/);
});

test('visual continuity keeps only the three newest completed images in chronological order', () => {
    const chat = [{
        mes: 'Generated turn',
        extra: {
            ih46_generations: ['one', 'two', 'three', 'four'].map(prompt => generation({ prompt })),
        },
    }];

    const entries = collectVisualContinuityEntries({
        chat,
        currentMesId: 1,
    });
    assert.deepEqual(entries.map(item => item.prompt), ['two', 'three', 'four']);
});
