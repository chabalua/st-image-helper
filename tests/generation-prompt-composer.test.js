import assert from 'node:assert/strict';
import test from 'node:test';

import { composeGenerationPrompts } from '../lib/generation-prompt-composer.js';

test('transport prompt additions are appended once after the compiled prompt', () => {
    const result = composeGenerationPrompts({
        prompt: 'main scene prompt',
        blockNegativePrompt: 'bad hands',
        generation: {
            negativePrompt: 'saved negative fallback',
            positivePromptAddition: 'masterpiece, best quality',
            negativePromptAddition: 'blurry, watermark',
        },
        promptInjection: {
            globalPrefix: 'legacy positive prefix',
            globalSuffix: 'legacy positive suffix',
            negativePrefix: 'legacy negative prefix',
        },
    });

    assert.equal(
        result.positive,
        'legacy positive prefix, main scene prompt, legacy positive suffix, masterpiece, best quality',
    );
    assert.equal(
        result.negative,
        'legacy negative prefix, bad hands, blurry, watermark',
    );
    assert.equal(result.positive.match(/masterpiece/g)?.length, 1);
    assert.equal(result.negative.match(/blurry/g)?.length, 1);
});

test('saved negative prompt is used when the IMG_GEN block has no negative prompt', () => {
    const result = composeGenerationPrompts({
        prompt: '  portrait  ',
        generation: {
            negativePrompt: '  bad anatomy  ',
            positivePromptAddition: '   ',
            negativePromptAddition: ' low quality ',
        },
        promptInjection: {},
    });

    assert.deepEqual(result, {
        positive: 'portrait',
        negative: 'bad anatomy, low quality',
    });
});

test('composer does not mutate its source settings', () => {
    const generation = {
        negativePrompt: 'bad anatomy',
        positivePromptAddition: 'best quality',
        negativePromptAddition: 'watermark',
    };
    const before = structuredClone(generation);

    composeGenerationPrompts({ prompt: 'portrait', generation });

    assert.deepEqual(generation, before);
});
