import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createGenerationContextSnapshot } from '../lib/generation-context-snapshot.js';
import { GenerationService } from '../lib/generation-service.js';
import { createDefaultSettings } from '../lib/schema.js';

function createSnapshot(overrides = {}) {
    return createGenerationContextSnapshot({
        capturedAt: '2026-07-23T15:00:00.000Z',
        identity: {
            jobId: 'job-1',
            retryOfJobId: 'job-previous',
            blockId: 'block-1',
            blockIndex: 0,
            insertionIndex: 0,
        },
        promptCompilation: {
            source: 'independent-llm',
            prompt: 'red dress, standing',
        },
        composedPrompts: {
            positive: 'red dress, standing, character consistency: Aria, blue eyes',
            negative: 'bad hands, wrong eye color',
        },
        characterMemoryContext: {
            available: true,
            characterKey: 'aria.png',
            profileKey: 'character:aria.png',
            displayName: 'Aria',
            version: 1,
            revision: 7,
            lockedPaths: ['appearance.eyes'],
            approved: {
                identity: { species: 'human' },
                appearance: { eyes: 'blue eyes' },
                promptAnchors: ['beauty mark'],
                negativeAnchors: ['wrong eye color'],
            },
            draft: {
                appearance: { eyes: 'red eyes' },
            },
        },
        loraResolution: {
            characterKey: 'aria.png',
            loras: [{
                id: 'aria-lora',
                name: 'aria.safetensors',
                role: 'character',
                modelStrength: 0.8,
                clipStrength: 0.7,
                priority: 10,
                target: { strategy: 'auto' },
                source: 'Nhân vật: Aria',
            }],
            warnings: [],
        },
        workflowProfile: {
            id: 'krea2',
            name: 'Krea 2',
            workflow: {
                2: { class_type: 'CLIPLoader', inputs: { type: 'krea2' } },
                1: { class_type: 'UNETLoader', inputs: { unet_name: 'krea.safetensors' } },
            },
        },
        generation: {
            width: 768,
            height: 1024,
            steps: 20,
            cfg: 4,
            sampler: 'euler',
            scheduler: 'simple',
            denoise: 1,
            apiKey: 'must-not-persist',
        },
        seed: 1234,
        ...overrides,
    });
}

test('CM-01G captures the exact approved memory, scene, LoRAs and workflow without secrets', () => {
    const snapshot = createSnapshot();

    assert.equal(snapshot.version, 3);
    assert.equal(snapshot.capturedAt, '2026-07-23T15:00:00.000Z');
    assert.equal(snapshot.jobId, 'job-1');
    assert.equal(snapshot.retryOfJobId, 'job-previous');
    assert.equal(snapshot.characterMemory.revision, 7);
    assert.equal(snapshot.characterMemory.approved.appearance.eyes, 'blue eyes');
    assert.equal(snapshot.scene.sourcePrompt, 'red dress, standing');
    assert.match(snapshot.scene.positivePrompt, /character consistency/);
    assert.equal(snapshot.loras[0].role, 'character');
    assert.equal(snapshot.workflow.id, 'krea2');
    assert.equal(snapshot.workflow.name, 'Krea 2');
    assert.equal(snapshot.workflow.nodeCount, 2);
    assert.match(snapshot.workflow.fingerprint, /^fnv1a32:[0-9a-f]{8}$/);
    assert.equal(snapshot.generation.seed, 1234);
    assert.equal(snapshot.generation.batchSize, 1);
    assert.equal(JSON.stringify(snapshot).includes('must-not-persist'), false);
    assert.equal(JSON.stringify(snapshot).includes('"draft"'), false);
});

test('CM-01G workflow fingerprint is deterministic across key order and changes with the graph', () => {
    const first = createSnapshot();
    const reordered = createSnapshot({
        workflowProfile: {
            id: 'krea2',
            name: 'Krea 2',
            workflow: {
                1: { inputs: { unet_name: 'krea.safetensors' }, class_type: 'UNETLoader' },
                2: { inputs: { type: 'krea2' }, class_type: 'CLIPLoader' },
            },
        },
    });
    const changed = createSnapshot({
        workflowProfile: {
            id: 'krea2',
            name: 'Krea 2',
            workflow: {
                1: { class_type: 'UNETLoader', inputs: { unet_name: 'other.safetensors' } },
                2: { class_type: 'CLIPLoader', inputs: { type: 'krea2' } },
            },
        },
    });

    assert.equal(first.workflow.fingerprint, reordered.workflow.fingerprint);
    assert.notEqual(first.workflow.fingerprint, changed.workflow.fingerprint);
});

test('CM-01G snapshot is deeply immutable and detached from live inputs', () => {
    const context = {
        available: true,
        characterKey: 'aria.png',
        profileKey: 'character:aria.png',
        displayName: 'Aria',
        version: 1,
        revision: 2,
        lockedPaths: [],
        approved: {
            identity: {},
            appearance: { hair: 'black hair' },
            promptAnchors: [],
            negativeAnchors: [],
        },
    };
    const snapshot = createSnapshot({ characterMemoryContext: context });

    context.approved.appearance.hair = 'silver hair';

    assert.equal(snapshot.characterMemory.approved.appearance.hair, 'black hair');
    assert.throws(() => {
        snapshot.characterMemory.approved.appearance.hair = 'red hair';
    }, TypeError);
});

test('CM-01G each image keeps its own dynamic scene while sharing a stable memory revision', () => {
    const first = createSnapshot({
        identity: { jobId: 'job-1', insertionIndex: 0 },
        promptCompilation: { source: 'independent-llm', prompt: 'red dress, standing' },
        composedPrompts: {
            positive: 'red dress, standing, character consistency: Aria, blue eyes',
            negative: '',
        },
    });
    const second = createSnapshot({
        identity: { jobId: 'job-2', insertionIndex: 1 },
        promptCompilation: { source: 'independent-llm', prompt: 'white shirt, sitting' },
        composedPrompts: {
            positive: 'white shirt, sitting, character consistency: Aria, blue eyes',
            negative: '',
        },
    });

    assert.equal(first.characterMemory.revision, second.characterMemory.revision);
    assert.match(first.scene.sourcePrompt, /red dress, standing/);
    assert.match(second.scene.sourcePrompt, /white shirt, sitting/);
    assert.doesNotMatch(first.scene.sourcePrompt, /white shirt|sitting/);
    assert.doesNotMatch(second.scene.sourcePrompt, /red dress|standing/);
});

test('CM-01G runtime passes the same snapshot to preflight and persisted metadata', async () => {
    const [orchestrator, service] = await Promise.all([
        readFile(new URL('../lib/generation-orchestrator.js', import.meta.url), 'utf8'),
        readFile(new URL('../lib/generation-service.js', import.meta.url), 'utf8'),
    ]);

    assert.match(orchestrator, /createGenerationContextSnapshot/);
    assert.match(orchestrator, /generationSnapshot/);
    assert.match(service, /generationSnapshot/);
    assert.match(service, /generationSnapshot\?\.loras/);
});

test('CM-01G preflight consumes snapshotted LoRAs instead of re-resolving live state', async () => {
    const settings = createDefaultSettings();
    const workflow = settings.workflows[settings.activeWorkflowId].workflow;
    const service = new GenerationService({ getSettings: () => settings }, {
        generate: async () => [],
    });
    const generationSnapshot = {
        loras: [{
            id: 'snapshot-character',
            name: 'aria.safetensors',
            role: 'character',
            modelStrength: 0.8,
            clipStrength: 0.7,
            priority: 10,
            source: 'snapshot',
            target: { strategy: 'auto', slot: null, nodeId: null },
        }],
    };
    const result = await service.preflight(workflow, {
        model: 'anima.safetensors',
        clip: 'clip.safetensors',
        vae: 'vae.safetensors',
        prompt: 'portrait',
        negative: 'bad hands',
        width: 512,
        height: 704,
        batch_size: 1,
        seed: 1,
        steps: 8,
        cfg: 2,
        sampler: 'euler',
        scheduler: 'simple',
        denoise: 1,
        weight_dtype: 'default',
    }, {}, generationSnapshot);

    assert.equal(result.valid, true);
    assert.equal(result.loras[0].id, 'snapshot-character');
    assert.equal(result.loras[0].role, 'character');
    assert.equal(result.appliedLoras.length, 1);
});
