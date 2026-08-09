import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

test('Character Memory remains LLM context and is not appended to the ComfyUI transport prompt', () => {
    const characterMemoryContext = {
        available: true,
        characterKey: 'aria.png',
        displayName: 'Aria',
        revision: 7,
        approved: {
            identity: {
                species: 'human',
            },
            appearance: {
                hair: `long black hair ${'full private profile '.repeat(1000)}`,
                eyes: 'blue eyes',
            },
            promptAnchors: ['beauty mark'],
            negativeAnchors: ['wrong eye color'],
        },
    };

    const standing = composeGenerationPrompts({
        prompt: 'red evening dress, standing beside a window',
        blockNegativePrompt: 'bad hands',
        characterMemoryContext,
    });
    const sitting = composeGenerationPrompts({
        prompt: 'white shirt, sitting on a sofa',
        blockNegativePrompt: 'bad anatomy',
        characterMemoryContext,
    });

    assert.deepEqual(standing, {
        positive: 'red evening dress, standing beside a window',
        negative: 'bad hands',
    });
    assert.deepEqual(sitting, {
        positive: 'white shirt, sitting on a sofa',
        negative: 'bad anatomy',
    });
    assert.doesNotMatch(standing.positive, /character consistency|private profile|beauty mark/i);
    assert.doesNotMatch(standing.negative, /wrong eye color/i);
});

test('compiled Krea 2 prompt remains authoritative when Character Memory overlaps it', () => {
    const result = composeGenerationPrompts({
        prompt: 'Aria portrait, long black hair, blue eyes, gentle smile',
        characterMemoryContext: {
            available: true,
            characterKey: 'aria.png',
            displayName: 'Aria',
            revision: 2,
            approved: {
                identity: {},
                appearance: {
                    hair: 'long black hair',
                    eyes: 'blue eyes',
                },
                promptAnchors: ['beauty mark'],
                negativeAnchors: [],
            },
        },
    });

    assert.deepEqual(result, {
        positive: 'Aria portrait, long black hair, blue eyes, gentle smile',
        negative: '',
    });
    assert.doesNotMatch(result.positive, /beauty mark|character consistency/i);
});

test('transport composer ignores approved, draft, and dynamic Character Memory fields', () => {
    const result = composeGenerationPrompts({
        prompt: 'yellow jacket, arms crossed',
        characterMemoryContext: {
            available: true,
            displayName: 'Aria',
            revision: 1,
            approved: {
                identity: { species: 'human' },
                appearance: { eyes: 'blue eyes' },
                promptAnchors: [],
                negativeAnchors: [],
            },
            draft: {
                appearance: { eyes: 'red eyes' },
            },
            dynamicObservations: [{
                type: 'outfit',
                value: 'red dress',
            }],
        },
    });

    assert.equal(result.positive, 'yellow jacket, arms crossed');
    assert.doesNotMatch(result.positive, /blue eyes|red eyes|red dress/);
});

test('Character Library profile prompts stay out of ComfyUI transport without mutating stored assets', () => {
    const characters = Array.from({ length: 4 }, (_, index) => ({
        characterId: `character-${index + 1}`,
        displayName: `Character ${index + 1}`,
        characterAsset: {
            positivePrompt: `core identity ${index + 1}, ${`private profile ${index + 1}, `.repeat(900)}`,
            negativePrompt: `wrong identity ${index + 1}, ${`private negative ${index + 1}, `.repeat(400)}`,
        },
        outfit: {
            positivePrompt: `outfit ${index + 1}`,
            negativePrompt: `wrong outfit ${index + 1}`,
        },
        pose: {
            positivePrompt: `pose ${index + 1}`,
        },
    }));
    const before = structuredClone(characters);

    const result = composeGenerationPrompts({
        prompt: 'four characters in a courtyard',
        blockNegativePrompt: 'bad hands',
        characterMemoryContext: { characters },
    });

    assert.ok(result.positive.length < 500, `positive prompt was ${result.positive.length} characters`);
    assert.ok(result.negative.length < 300, `negative prompt was ${result.negative.length} characters`);
    assert.doesNotMatch(result.positive, /core identity|private profile/);
    assert.doesNotMatch(result.negative, /wrong identity|private negative/);
    assert.match(result.positive, /outfit 4/);
    assert.match(result.positive, /pose 4/);
    assert.match(result.negative, /wrong outfit 4/);
    assert.deepEqual(characters, before);
});

test('concise Character Library profile prompts also stay out while outfit and pose remain', () => {
    const result = composeGenerationPrompts({
        prompt: 'portrait',
        characterMemoryContext: {
            characters: [{
                displayName: 'Aria',
                characterAsset: {
                    positivePrompt: 'long black hair, blue eyes, beauty mark',
                    negativePrompt: 'wrong eye color',
                },
                outfit: { positivePrompt: 'red evening dress' },
                pose: { positivePrompt: 'standing beside a window' },
            }],
        },
    });

    assert.equal(
        result.positive,
        'portrait, scene character assets: Aria [red evening dress, standing beside a window]',
    );
    assert.equal(result.negative, '');
});

test('a Character Library profile alone cannot trigger transport prompt injection', () => {
    const result = composeGenerationPrompts({
        prompt: 'authoritative compiled scene',
        blockNegativePrompt: 'bad hands',
        characterMemoryContext: {
            characters: [{
                displayName: 'Vân Tuệ',
                characterAsset: {
                    positivePrompt: 'full biography that must stay in the library',
                    negativePrompt: 'private negative profile',
                },
            }],
        },
    });

    assert.deepEqual(result, {
        positive: 'authoritative compiled scene',
        negative: 'bad hands',
    });
});

test('generation runtime supplies Character Memory to the LLM but composer cannot append memory facts', async () => {
    const [orchestratorSource, composerSource] = await Promise.all([
        readFile(
            new URL('../lib/generation-orchestrator.js', import.meta.url),
            'utf8',
        ),
        readFile(
            new URL('../lib/generation-prompt-composer.js', import.meta.url),
            'utf8',
        ),
    ]);

    assert.match(orchestratorSource, /resolveSceneCharacterMemoryContext/);
    assert.match(
        orchestratorSource,
        /const characterMemoryContext = resolveSceneCharacterMemoryContext\(\{/,
    );
    assert.match(
        orchestratorSource,
        /state\.promptEngine\.compile\(\{[\s\S]*characterMemoryContext,/,
    );
    assert.doesNotMatch(composerSource, /approved\.(?:identity|appearance)/);
    assert.doesNotMatch(composerSource, /promptAnchors|negativeAnchors|character consistency/);
    assert.doesNotMatch(composerSource, /characterAsset\?\.(?:positivePrompt|negativePrompt)/);
});
