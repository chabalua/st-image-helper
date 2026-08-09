import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildWorkflowFromBuilderState,
    createWorkflowBuilderCatalogOptions,
    getWorkflowBuilderConnectionNotice,
    getWorkflowBuilderModelType,
    inferWorkflowBuilderClipType,
    validateWorkflowBuilderState,
} from '../ui/pages/workflow-builder.js';

test('P2-04D.6D Workflow Builder normalizes live model objects without object coercion', () => {
    const options = createWorkflowBuilderCatalogOptions({
        models: [
            { value: 'anima.safetensors', text: 'Anima' },
            { value: 'krea2.safetensors', label: 'Krea2' },
            'plain.safetensors',
        ],
    }, 'model');

    assert.deepEqual(options, [
        { value: '', label: '-- Chọn model --' },
        { value: 'anima.safetensors', label: 'Anima' },
        { value: 'krea2.safetensors', label: 'Krea2' },
        { value: 'plain.safetensors', label: 'plain.safetensors' },
    ]);
    assert.equal(options.some(option => option.value === '[object Object]'), false);
});

test('P2-04D.6D Workflow Builder removes the offline notice after a ready snapshot', () => {
    assert.match(getWorkflowBuilderConnectionNotice('unknown', null), /Kết nối ComfyUI/);
    assert.equal(getWorkflowBuilderConnectionNotice('ready', { models: [] }), null);
});

const liveCatalog = {
    models: [
        { value: 'anima.safetensors', text: 'UNet: Anima' },
        { value: 'base.safetensors', text: 'Checkpoint: Base' },
    ],
    unets: ['anima.safetensors'],
    checkpoints: ['base.safetensors'],
    clips: ['qwen.safetensors'],
    clipTypes: ['stable_diffusion', 'qwen_image', 'krea2'],
    vaes: ['anima-vae.safetensors'],
    loras: ['detail.safetensors'],
    samplers: ['euler'],
    schedulers: ['simple'],
};

function createState(overrides = {}) {
    return {
        loadModel: {
            enabled: true,
            model: 'anima.safetensors',
            clip: 'qwen.safetensors',
            clipType: 'qwen_image',
            vae: 'anima-vae.safetensors',
            negativeMode: 'encode',
            ...(overrides.loadModel || {}),
        },
        ksampler: { enabled: true, steps: 8, sampler: 'euler', scheduler: 'simple', ...(overrides.ksampler || {}) },
        ksampler2: { enabled: false, steps: 20, sampler: '', scheduler: '', ...(overrides.ksampler2 || {}) },
        loras: overrides.loras || [],
        upscale: { enabled: false, upscaler: 'Latent Upscale', ...(overrides.upscale || {}) },
        faceDetail: { enabled: false, bboxThreshold: 0.5, denoise: 0.18, steps: 3, ...(overrides.faceDetail || {}) },
    };
}

test('P2-04D.6D classifies live model catalogs and infers pipeline CLIP types', () => {
    assert.equal(getWorkflowBuilderModelType(liveCatalog, 'anima.safetensors'), 'unet');
    assert.equal(getWorkflowBuilderModelType(liveCatalog, 'base.safetensors'), 'checkpoint');
    assert.equal(inferWorkflowBuilderClipType('moodyKrea2Mix.safetensors'), 'krea2');
    assert.equal(inferWorkflowBuilderClipType('anima-base.safetensors'), 'qwen_image');
});

test('P2-04D.6D builds a valid separate UNet, CLIP, and VAE path', () => {
    const workflow = buildWorkflowFromBuilderState(createState(), liveCatalog);
    const nodes = Object.values(workflow);

    assert.equal(nodes.filter(node => node.class_type === 'UNETLoader').length, 1);
    assert.equal(nodes.filter(node => node.class_type === 'CheckpointLoaderSimple').length, 0);
    assert.equal(nodes.filter(node => node.class_type === 'CLIPLoader').length, 1);
    assert.equal(nodes.filter(node => node.class_type === 'VAELoader').length, 1);
    assert.equal(nodes.filter(node => node.class_type === 'CLIPTextEncode').length, 2);
    assert.equal(nodes.filter(node => node.class_type === 'ConditioningZeroOut').length, 0);
    assert.equal(nodes.at(-1).class_type, 'SaveImage');
});

test('P2-04D.6D Krea 2 can disable negative prompt with ConditioningZeroOut', () => {
    const state = createState({
        loadModel: {
            model: 'anima.safetensors',
            clipType: 'krea2',
            negativeMode: 'zero',
        },
    });
    const workflow = buildWorkflowFromBuilderState(state, liveCatalog);
    const entries = Object.entries(workflow);
    const positive = entries.find(([, node]) => node.class_type === 'CLIPTextEncode');
    const zeroNegative = entries.find(([, node]) => node.class_type === 'ConditioningZeroOut');
    const sampler = entries.find(([, node]) => node.class_type === 'KSampler');

    assert.equal(entries.filter(([, node]) => node.class_type === 'CLIPTextEncode').length, 1);
    assert.ok(zeroNegative);
    assert.deepEqual(zeroNegative[1].inputs, { conditioning: [positive[0], 0] });
    assert.deepEqual(sampler[1].inputs.negative, [zeroNegative[0], 0]);
});

test('P2-04D.6D builds checkpoint topology without invalid loader inputs', () => {
    const state = createState({ loadModel: { model: 'base.safetensors', clip: '', clipType: '', vae: '' } });
    const workflow = buildWorkflowFromBuilderState(state, liveCatalog);
    const checkpoint = Object.values(workflow).find(node => node.class_type === 'CheckpointLoaderSimple');

    assert.deepEqual(checkpoint.inputs, { ckpt_name: 'base.safetensors' });
    assert.equal(Object.values(workflow).some(node => node.class_type === 'CLIPLoader'), false);
    assert.equal(Object.values(workflow).some(node => node.class_type === 'VAELoader'), false);
});

test('P2-04D.6D emits enabled LoRA, pass 2, upscale, and Face Detailer nodes', () => {
    const state = createState({
        loras: [{ loraName: 'detail.safetensors', strength: 0.8 }],
        ksampler2: { enabled: true },
        upscale: { enabled: true, upscaler: 'Latent Upscale' },
        faceDetail: { enabled: true },
    });
    const workflow = buildWorkflowFromBuilderState(state, liveCatalog);
    const classes = Object.values(workflow).map(node => node.class_type);

    assert.ok(classes.includes('LoraLoaderModelOnly'));
    assert.equal(classes.filter(value => value === 'KSampler').length, 2);
    assert.ok(classes.includes('LatentUpscaleBy'));
    assert.ok(classes.includes('UltralyticsDetectorProvider'));
    assert.ok(classes.includes('FaceDetailer'));
});

test('P2-04D.6D blocks incomplete UNet workflows before save', () => {
    const state = createState({ loadModel: { clip: '', vae: '' } });
    const errors = validateWorkflowBuilderState(state, liveCatalog);

    assert.equal(errors.length, 2);
    assert.throws(() => buildWorkflowFromBuilderState(state, liveCatalog), /cần chọn CLIP/);
});
