import assert from 'node:assert/strict';
import test from 'node:test';

import { GenerationService } from '../lib/generation-service.js';
import { validateWorkflow } from '../lib/workflow-service.js';

function nodeDefinition(required = {}, optional = {}) {
    return { input: { required, optional } };
}

function kreaWorkflow(clipType = 'krea2') {
    return {
        1: {
            class_type: 'UNETLoader',
            inputs: { unet_name: 'moodyKrea2Mix_v40.safetensors' },
        },
        2: {
            class_type: 'CLIPLoader',
            inputs: {
                clip_name: 'Qwen-3-VL-4B-Scaled-FP8-v2.safetensors',
                type: clipType,
                device: 'default',
                vendor_field_to_preserve: 'kept',
            },
        },
    };
}

const kreaDefinitions = {
    UNETLoader: nodeDefinition({
        unet_name: [['moodyKrea2Mix_v40.safetensors'], {}],
    }),
    CLIPLoader: nodeDefinition({
        clip_name: [['Qwen-3-VL-4B-Scaled-FP8-v2.safetensors'], {}],
        type: [['krea2'], {}],
        device: [['default', 'cpu'], {}],
    }),
};

test('live workflow validation checks required inputs and live enum values without rejecting unknown fields', () => {
    const workflow = kreaWorkflow();
    const result = validateWorkflow(workflow, kreaDefinitions);

    assert.equal(result.valid, true);
    assert.equal(workflow[2].inputs.vendor_field_to_preserve, 'kept');

    delete workflow[1].inputs.unet_name;
    workflow[2].inputs.type = 'stable_diffusion';
    const invalid = validateWorkflow(workflow, kreaDefinitions);
    assert.equal(invalid.valid, false);
    assert.match(invalid.errors.join('\n'), /required input "unet_name" is missing/);
    assert.match(invalid.errors.join('\n'), /value "stable_diffusion" is not available/);
});

test('enhanced compatibility gate validates the exact patched classes before generate', async () => {
    const calls = [];
    const patchedWorkflow = {
        ...kreaWorkflow(),
        3: {
            class_type: 'LoraLoaderModelOnly',
            inputs: {
                model: [1, 0],
                lora_name: 'Krea2\\character.safetensors',
                strength_model: 0.8,
            },
        },
    };
    const client = {
        async getCapabilities(url, auth, classTypes) {
            calls.push({ method: 'capabilities', classTypes });
            return {
                transport: { mode: 'enhanced' },
                nodeDefinitions: {
                    ...kreaDefinitions,
                    LoraLoaderModelOnly: nodeDefinition({
                        model: ['MODEL', {}],
                        lora_name: [['Krea2\\character.safetensors'], {}],
                        strength_model: ['FLOAT', { min: -2, max: 2 }],
                    }),
                },
            };
        },
        async generate() {
            calls.push({ method: 'generate' });
            return [{ base64: 'ZmFrZQ==', format: 'png' }];
        },
    };
    const service = new GenerationService({}, client);
    service.preflight = async () => ({ valid: true, warnings: [], patchedWorkflow });

    const result = await service.generate({
        workflowRaw: {},
        params: {},
        context: {},
        connection: { url: 'http://127.0.0.1:8188', auth: '' },
    });

    assert.deepEqual(calls.map(call => call.method), ['capabilities', 'generate']);
    assert.deepEqual(calls[0].classTypes, ['UNETLoader', 'CLIPLoader', 'LoraLoaderModelOnly']);
    assert.equal(result.preflight.liveCompatibility.verified, true);
});

test('Krea 2 CLIP mismatch is blocked before the generation endpoint is called', async () => {
    let generateCalls = 0;
    const client = {
        async getCapabilities() {
            return {
                transport: { mode: 'enhanced' },
                nodeDefinitions: kreaDefinitions,
            };
        },
        async generate() {
            generateCalls += 1;
            return [];
        },
    };
    const service = new GenerationService({}, client);
    service.preflight = async () => ({
        valid: true,
        warnings: [],
        patchedWorkflow: kreaWorkflow('stable_diffusion'),
    });

    await assert.rejects(
        () => service.generate({
            workflowRaw: {},
            params: {},
            context: {},
            connection: { url: 'http://127.0.0.1:8188', auth: '' },
        }),
        error => error?.code === 'COMFYUI_WORKFLOW_INCOMPATIBLE'
            && /Job chưa được gửi/.test(error.message)
            && /stable_diffusion/.test(error.message),
    );
    assert.equal(generateCalls, 0);
});

test('missing patched LoRA asset is blocked before submit', async () => {
    let generateCalls = 0;
    const patchedWorkflow = {
        1: { class_type: 'UNETLoader', inputs: { unet_name: 'anima.safetensors' } },
        2: {
            class_type: 'LoraLoaderModelOnly',
            inputs: {
                model: [1, 0],
                lora_name: 'missing.safetensors',
                strength_model: 1,
            },
        },
    };
    const client = {
        async getCapabilities() {
            return {
                transport: { mode: 'enhanced' },
                nodeDefinitions: {
                    UNETLoader: nodeDefinition({ unet_name: [['anima.safetensors'], {}] }),
                    LoraLoaderModelOnly: nodeDefinition({
                        model: ['MODEL', {}],
                        lora_name: [['installed.safetensors'], {}],
                        strength_model: ['FLOAT', { min: -2, max: 2 }],
                    }),
                },
            };
        },
        async generate() {
            generateCalls += 1;
            return [];
        },
    };
    const service = new GenerationService({}, client);
    service.preflight = async () => ({ valid: true, patchedWorkflow });

    await assert.rejects(
        () => service.generate({
            workflowRaw: {}, params: {}, context: {},
            connection: { url: 'http://127.0.0.1:8188', auth: '' },
        }),
        /missing\.safetensors/,
    );
    assert.equal(generateCalls, 0);
});

test('stock ComfyUI transport remains usable and reports reduced assurance', async () => {
    let generateCalls = 0;
    const client = {
        async getCapabilities() {
            return { transport: { mode: 'stock' }, nodeDefinitions: {} };
        },
        async generate() {
            generateCalls += 1;
            return [{ base64: 'ZmFrZQ==', format: 'png' }];
        },
    };
    const service = new GenerationService({}, client);
    service.preflight = async () => ({ valid: true, warnings: [], patchedWorkflow: kreaWorkflow() });

    const result = await service.generate({
        workflowRaw: {}, params: {}, context: {},
        connection: { url: 'http://127.0.0.1:8188', auth: '' },
    });

    assert.equal(generateCalls, 1);
    assert.equal(result.preflight.liveCompatibility.verified, false);
    assert.equal(result.preflight.liveCompatibility.mode, 'stock');
    assert.match(result.preflight.warnings.join('\n'), /proxy ComfyUI chuẩn/);
});
