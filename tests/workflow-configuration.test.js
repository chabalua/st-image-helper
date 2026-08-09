import test from 'node:test';
import assert from 'node:assert/strict';

import {
    applyRuntimeGenerationOverrides,
    extractWorkflowConfiguration,
    listWorkflowNodeInputs,
    updateWorkflowConfiguration,
    updateWorkflowLora,
} from '../lib/workflow-configuration.js';

function sampleWorkflow() {
    return {
        1: {
            class_type: 'CheckpointLoaderSimple',
            inputs: { ckpt_name: 'old.safetensors', custom_loader_field: 'keep-me' },
        },
        2: {
            class_type: 'LoraLoader',
            inputs: {
                model: ['1', 0],
                clip: ['1', 1],
                lora_name: 'character-old.safetensors',
                strength_model: 0.8,
                strength_clip: 0.7,
            },
        },
        3: {
            class_type: 'KSampler',
            inputs: {
                model: ['2', 0],
                seed: 12,
                steps: 20,
                cfg: 5,
                sampler_name: 'euler',
                scheduler: 'simple',
                denoise: 0.9,
            },
        },
        4: {
            class_type: 'EmptyLatentImage',
            inputs: { width: 768, height: 1024, batch_size: 1 },
        },
        99: {
            class_type: 'CustomNodeUnknownToBuilder',
            inputs: { mystery: 42, link: ['3', 0] },
        },
    };
}

function structuredWorkflow() {
    const workflow = sampleWorkflow();
    workflow['5'] = {
        class_type: 'ConditioningZeroOut',
        inputs: { conditioning: ['3', 0] },
    };
    workflow['6'] = {
        class_type: 'LatentUpscaleBy',
        inputs: { samples: ['3', 0], scale_by: 1.2 },
    };
    workflow['7'] = {
        class_type: 'KSampler',
        inputs: {
            model: ['2', 0],
            seed: 12,
            steps: 12,
            cfg: 5,
            sampler_name: 'euler',
            scheduler: 'simple',
            denoise: 0.5,
        },
        _meta: { title: 'KSampler 2' },
    };
    workflow['8'] = {
        class_type: 'FaceDetailer',
        inputs: { image: ['7', 0], steps: 3 },
    };
    return workflow;
}

test('reads configuration and LoRA directly from the active workflow', () => {
    const result = extractWorkflowConfiguration(sampleWorkflow(), { steps: 8 });

    assert.equal(result.generation.model, 'old.safetensors');
    assert.equal(result.generation.width, 768);
    assert.equal(result.generation.height, 1024);
    assert.equal(result.generation.steps, 20);
    assert.equal(result.generation.cfg, 5);
    assert.equal(result.loras.length, 1);
    assert.equal(result.loras[0].nodeId, '2');
    assert.equal(result.loras[0].name, 'character-old.safetensors');
});

test('summarizes saved workflow stages for the Configuration page', () => {
    const result = extractWorkflowConfiguration(structuredWorkflow(), {});

    assert.equal(result.structure.negativeMode, 'zero');
    assert.equal(result.structure.samplers.length, 2);
    assert.equal(result.structure.samplers[1].title, 'KSampler 2');
    assert.equal(result.structure.samplers[1].steps, 12);
    assert.deepEqual(result.structure.upscaleModes, ['latent']);
    assert.equal(result.structure.faceDetailerCount, 1);
});

test('updates recognized workflow inputs without losing unknown nodes or fields', () => {
    const source = sampleWorkflow();
    const next = updateWorkflowConfiguration(source, {
        model: 'new.safetensors',
        width: 832,
        steps: 28,
        cfg: 6.5,
        sampler: 'dpmpp_2m',
    });

    assert.equal(next['1'].inputs.ckpt_name, 'new.safetensors');
    assert.equal(next['1'].inputs.custom_loader_field, 'keep-me');
    assert.equal(next['3'].inputs.steps, 28);
    assert.equal(next['4'].inputs.width, 832);
    assert.deepEqual(next['99'], source['99']);
    assert.notEqual(next, source);
});

test('runtime block overrides update literal primary inputs without mutating the active workflow', () => {
    const source = structuredWorkflow();
    source['3'].class_type = 'KSamplerAdvanced';
    source['3'].inputs.noise_seed = ['10', 0];
    delete source['3'].inputs.seed;
    source['10'] = {
        class_type: 'SeedNode',
        inputs: { seed: '%seed%', futureSeedField: { keep: true } },
    };

    const next = applyRuntimeGenerationOverrides(source, {
        width: 512,
        height: 768,
        steps: 4,
        seed: 123459,
        sampler: 'dpmpp_2m',
        scheduler: 'beta',
    });

    assert.equal(next['3'].inputs.steps, 4);
    assert.equal(next['3'].inputs.sampler_name, 'dpmpp_2m');
    assert.equal(next['3'].inputs.scheduler, 'beta');
    assert.deepEqual(next['3'].inputs.noise_seed, ['10', 0]);
    assert.equal(next['10'].inputs.seed, 123459);
    assert.deepEqual(next['10'].inputs.futureSeedField, { keep: true });
    assert.equal(next['4'].inputs.width, 512);
    assert.equal(next['4'].inputs.height, 768);
    assert.equal(next['7'].inputs.steps, 12);
    assert.deepEqual(next['99'], source['99']);
    assert.equal(source['3'].inputs.steps, 20);
    assert.equal(source['10'].inputs.seed, '%seed%');
});

test('runtime seed override never breaks an unknown seed-provider link', () => {
    const source = sampleWorkflow();
    source['3'].inputs.seed = ['77', 0];
    source['77'] = {
        class_type: 'CustomSeedProvider',
        inputs: { opaque: 'keep-me' },
    };

    const next = applyRuntimeGenerationOverrides(source, { seed: 42 });

    assert.deepEqual(next['3'].inputs.seed, ['77', 0]);
    assert.deepEqual(next['77'], source['77']);
});

test('updates an existing LoRA node without opening the node editor', () => {
    const next = updateWorkflowLora(sampleWorkflow(), '2', {
        name: 'character-new.safetensors',
        modelStrength: 0.95,
        clipStrength: 0.6,
    });

    assert.equal(next['2'].inputs.lora_name, 'character-new.safetensors');
    assert.equal(next['2'].inputs.strength_model, 0.95);
    assert.equal(next['2'].inputs.strength_clip, 0.6);
    assert.deepEqual(next['2'].inputs.model, ['1', 0]);
});

test('lists every input and marks links as read-only connections', () => {
    const nodes = listWorkflowNodeInputs(sampleWorkflow());
    const custom = nodes.find(node => node.nodeId === '99');

    assert.ok(custom);
    assert.equal(custom.inputs.find(item => item.name === 'mystery').linked, false);
    assert.equal(custom.inputs.find(item => item.name === 'link').linked, true);
});
