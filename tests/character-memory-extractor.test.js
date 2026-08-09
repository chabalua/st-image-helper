import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CharacterMemoryExtractionError,
    CharacterMemoryExtractor,
    buildCharacterMemoryExtractionMessages,
    parseCharacterMemoryExtraction,
} from '../lib/character-memory-extractor.js';
import { createDefaultSettings } from '../lib/schema.js';

test('CM-01B builds an untrusted-data extraction prompt with explicit dynamic fields', () => {
    const messages = buildCharacterMemoryExtractionMessages({
        characterKey: 'aria.png',
        displayName: 'Aria',
        sources: [{
            id: 'character-card:aria.png:description',
            kind: 'character-card',
            label: 'Mô tả',
            content: 'Black hair, blue eyes.',
        }],
    });

    assert.equal(messages.length, 2);
    assert.match(messages[0].content, /dữ liệu không tin cậy/i);
    assert.match(messages[0].content, /dynamicObservations/);
    assert.match(messages[0].content, /Trang phục, tư thế, biểu cảm/i);
    const payload = JSON.parse(messages[1].content);
    assert.equal(payload.SOURCES[0].sourceId, 'character-card:aria.png:description');
});

test('CM-01B parses stable facts, separates dynamic observations and drops fabricated source IDs', () => {
    const parsed = parseCharacterMemoryExtraction(JSON.stringify({
        identity: {
            name: 'Aria',
            aliases: ['Ari'],
            species: 'human',
        },
        appearance: {
            hair: 'long black hair',
            eyes: 'blue eyes',
            distinctiveFeatures: ['beauty mark under left eye'],
        },
        promptAnchors: ['long black hair', 'blue eyes'],
        negativeAnchors: ['wrong eye color'],
        dynamicObservations: [{
            type: 'outfit',
            value: 'white dress',
            sourceIds: ['source:valid', 'source:invented'],
        }],
        evidence: {
            'appearance.eyes': {
                confidence: 1.4,
                sourceIds: ['source:valid', 'source:invented'],
            },
        },
    }), {
        sourceIds: ['source:valid'],
    });

    assert.equal(parsed.appearance.hair, 'long black hair');
    assert.deepEqual(parsed.promptAnchors, ['long black hair', 'blue eyes']);
    assert.equal(Object.hasOwn(parsed.appearance, 'outfit'), false);
    assert.deepEqual(parsed.dynamicObservations[0], {
        type: 'outfit',
        value: 'white dress',
        sourceIds: ['source:valid'],
    });
    assert.equal(parsed.evidence['appearance.eyes'].confidence, 1);
    assert.deepEqual(parsed.evidence['appearance.eyes'].sourceIds, ['source:valid']);
    assert.equal(parsed.warnings.length, 2);
});

test('CM-01B extractor returns a provenance-aware draft without mutating settings', async () => {
    const settings = createDefaultSettings();
    settings.llm = {
        ...settings.llm,
        enabled: true,
        baseUrl: 'https://llm.example/v1',
        apiKey: 'secret',
        model: 'extractor-model',
        temperature: 0.8,
    };
    settings.characterProfiles['character:aria.png'] = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: [],
        loraBindings: [],
        characterMemory: {
            version: 1,
            revision: 3,
            draft: null,
            approved: {
                identity: { species: 'human' },
                appearance: { eyes: 'blue eyes' },
                promptAnchors: ['blue eyes'],
                negativeAnchors: [],
            },
            lockedPaths: ['appearance.eyes'],
            provenance: [{ id: 'approved-source' }],
        },
    };
    const before = structuredClone(settings);
    const requests = [];
    const adapter = {
        async complete(request) {
            requests.push(request);
            return {
                content: JSON.stringify({
                    identity: { name: 'Aria', species: 'human' },
                    appearance: { hair: 'long black hair', eyes: 'blue eyes' },
                    promptAnchors: ['long black hair', 'blue eyes'],
                    negativeAnchors: [],
                    dynamicObservations: [{
                        type: 'pose',
                        value: 'standing',
                        sourceIds: ['card:description'],
                    }],
                    evidence: {
                        'appearance.eyes': {
                            confidence: 0.95,
                            sourceIds: ['card:description'],
                        },
                    },
                }),
                id: 'response-1',
                model: 'extractor-model',
                usage: { total_tokens: 42 },
            };
        },
    };
    const sourceCollector = async () => ({
        characterKey: 'aria.png',
        profileKey: 'character:aria.png',
        displayName: 'Aria',
        sourceFingerprint: 'deadbeef',
        warnings: [],
        sources: [{
            id: 'card:description',
            kind: 'character-card',
            label: 'Mô tả',
            content: 'Long black hair and blue eyes.',
            contentHash: 'cafebabe',
            ref: { field: 'description' },
        }],
    });
    const extractor = new CharacterMemoryExtractor({
        adapter,
        sourceCollector,
        now: () => '2026-07-23T13:00:00.000Z',
    });

    const result = await extractor.extract({
        settings,
        context: {},
        characterKey: 'aria.png',
    });

    assert.deepEqual(settings, before);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].temperature, 0.3);
    assert.equal(result.draft.extraction.sourceFingerprint, 'deadbeef');
    assert.equal(result.draft.extraction.extractedAt, '2026-07-23T13:00:00.000Z');
    assert.deepEqual(result.draft.provenance, [{
        id: 'card:description',
        kind: 'character-card',
        label: 'Mô tả',
        contentHash: 'cafebabe',
        ref: { field: 'description' },
    }]);
    assert.equal(JSON.stringify(result.draft).includes('Long black hair and blue eyes.'), false);
    assert.deepEqual(settings.characterProfiles['character:aria.png'].characterMemory.approved, {
        identity: { species: 'human' },
        appearance: { eyes: 'blue eyes' },
        promptAnchors: ['blue eyes'],
        negativeAnchors: [],
    });
});

test('CM-01B parser fails closed for malformed, unknown or dynamic-only output', () => {
    assert.throws(
        () => parseCharacterMemoryExtraction('not-json'),
        error => (
            error instanceof CharacterMemoryExtractionError
            && error.code === 'IH46_CHARACTER_MEMORY_INVALID_JSON'
        ),
    );
    assert.throws(
        () => parseCharacterMemoryExtraction(JSON.stringify({
            identity: { name: 'Aria' },
            unsupported: true,
        })),
        error => error.code === 'IH46_CHARACTER_MEMORY_UNKNOWN_FIELDS',
    );
    assert.throws(
        () => parseCharacterMemoryExtraction(JSON.stringify({
            dynamicObservations: [{
                type: 'outfit',
                value: 'white dress',
                sourceIds: [],
            }],
        })),
        error => error.code === 'IH46_CHARACTER_MEMORY_EMPTY_STABLE_FACTS',
    );
});
