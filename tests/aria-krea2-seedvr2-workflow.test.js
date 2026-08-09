import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    listPlaceholders,
    materializeParameters,
    parseWorkflow,
    validateWorkflow,
} from '../lib/workflow-service.js';
import { extractWorkflowConfiguration } from '../lib/workflow-configuration.js';

const workflow = parseWorkflow(readFileSync(
    new URL('../workflows/aria-krea2-seedvr2-delivery.json', import.meta.url),
    'utf8',
));

test('Aria Krea 2 delivery workflow preserves the verified model and SeedVR2 contract', () => {
    assert.equal(Object.keys(workflow).length, 16);
    assert.equal(workflow['1'].inputs.unet_name, 'redcraftKREA2RedMix_v10.gguf');
    assert.deepEqual(workflow['2'].inputs, {
        clip_name: 'Qwen-3-VL-4B-Scaled-FP8-v2.safetensors',
        type: 'krea2',
        device: 'default',
    });
    assert.equal(workflow['3'].inputs.vae_name, 'krea2RealVae_v10.safetensors');
    assert.equal(workflow['18'].inputs.lora_name, 'Krea2\\Lu Xueqi_000004000.safetensors');
    assert.equal(workflow['19'].inputs.lora_name, 'Krea2\\realism_engine_krea2_v2.safetensors');
    assert.deepEqual(workflow['6'].inputs, { width: 896, height: 1344, batch_size: 1 });
    assert.equal(workflow['21'].inputs.model, 'seedvr2_ema_3b_fp8_e4m3fn.safetensors');
    assert.equal(workflow['21'].inputs.attention_mode, 'sdpa');
    assert.equal(workflow['21'].inputs.blocks_to_swap, 32);
    assert.equal(workflow['22'].inputs.model, 'ema_vae_fp16.safetensors');
    assert.equal(workflow['22'].inputs.encode_tile_size, 768);
    assert.equal(workflow['22'].inputs.encode_tile_overlap, 128);
    assert.equal(workflow['22'].inputs.decode_tile_size, 768);
    assert.equal(workflow['22'].inputs.decode_tile_overlap, 128);
    assert.equal(workflow['23'].inputs.resolution, 1792);
    assert.equal(workflow['23'].inputs.max_resolution, 2688);
    assert.equal(workflow['23'].inputs.color_correction, 'wavelet');
});

test('Aria Krea 2 delivery workflow exposes only Image Helper prompt and seed placeholders', () => {
    assert.deepEqual(
        listPlaceholders(workflow).map(item => item.placeholder),
        ['%prompt%', '%seed%', '%seed%', '%seed%'],
    );

    const materialized = materializeParameters(workflow, {
        prompt: 'A cinematic portrait',
        seed: 123456,
    });

    assert.deepEqual(materialized.unresolvedPlaceholders, []);
    assert.equal(materialized.workflow['4'].inputs.text, 'A cinematic portrait');
    assert.equal(materialized.workflow['7'].inputs.noise_seed, 123456);
    assert.equal(materialized.workflow['16'].inputs.seed, 123456);
    assert.equal(materialized.workflow['23'].inputs.seed, 123456);
    assert.equal(validateWorkflow(materialized.workflow).valid, true);
});

test('Configuration UI reads the custom GGUF loader and SeedVR2 stage from the workflow', () => {
    const configuration = extractWorkflowConfiguration(workflow, {
        model: 'stale-fallback.safetensors',
    });

    assert.equal(configuration.generation.model, 'redcraftKREA2RedMix_v10.gguf');
    assert.deepEqual(configuration.structure.upscaleModes, ['pixel']);
    assert.equal(configuration.structure.faceDetailerCount, 1);
});
