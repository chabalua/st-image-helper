/* global process */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

import {
    createDefaultSettings,
    normalizeGenerationSettings,
    normalizeWorkflowRegistry,
} from '../lib/schema.js';
import { materializeParameters, generationSettingsToParams } from '../lib/workflow-service.js';
import { summarizePreflight } from '../lib/preflight-summary.js';
import * as eventBus from '../lib/events.js';
import { EVENTS } from '../lib/constants.js';
import {
    createGenerationEventPayload,
    createGenerationJobId,
    resolveCurrentChatId,
    targetsCurrentGeneration,
} from '../lib/generation-events.js';
import assert from 'node:assert';

// Dynamic import to allow file creation before static resolution
const {
    ComfyUIClient,
    REQUEST_HEADERS_MODULE_PATH,
    injectGetRequestHeaders,
} = await import('../lib/comfyui-client.js');
const { GenerationService } = await import('../lib/generation-service.js');

// 1. Dependency injection for Node tests
injectGetRequestHeaders(() => ({
    'Content-Type': 'application/json',
    'X-Test-Inject': 'true',
}));

// Mock fetch for endpoints
const originalFetch = globalThis.fetch;
let fetchCalls = [];

globalThis.fetch = async (url, options) => {
    fetchCalls.push({ url, options });
    const payload = JSON.parse(options.body);

    // Validate payload contains {url, auth} for all endpoints
    assert.ok(payload.url === 'http://fake', 'Payload must contain url');
    assert.ok(payload.auth === 'fake_auth', 'Payload must contain auth');

    return {
        ok: true,
        json: async () => {
            if (url.includes('/ping')) {
                throw new Error('The real SillyTavern ping route returns text, not JSON');
            }
            if (url.includes('/generate')) {
                // Must return {format, data}
                return { format: 'png', data: 'mockbase64data' };
            }
            if (url.includes('/capabilities')) {
                return {
                    server: { comfyuiVersion: '0.27.1', devices: [{ name: 'Mock GPU' }] },
                    models: [{ value: 'model1', text: 'Model 1' }],
                    clips: ['clip1'],
                    vaes: ['vae1'],
                    loras: ['lora1'],
                    samplers: ['sampler1'],
                    schedulers: ['scheduler1'],
                    limits: {
                        steps: { default: 20, min: 1, max: 10000, step: 1 },
                        cfg: { default: 8, min: 0, max: 100, step: 0.1 },
                    },
                };
            }
            if (url.includes('/models')) {
                return [{ value: 'model1', text: 'Model 1' }, { value: 'model2', text: 'Model 2' }];
            }
            if (url.includes('/vaes')) {
                return ['vae1', 'vae2'];
            }
            if (url.includes('/samplers') || url.includes('/schedulers')) {
                return ['s1', 's2'];
            }
            return {};
        },
        text: async () => 'OK',
        status: 200,
    };
};

async function runRegressionTests() {
    console.log('Running v46 Regression Tests...');
    let passed = 0;
    let failed = 0;

    const runAssert = (msg, fn) => {
        try {
            fn();
            console.log(`✅ PASS: ${msg}`);
            passed++;
        } catch (e) {
            console.error(`❌ FAIL: ${msg}`);
            console.error(e);
            failed++;
        }
    };

    const runAsyncAssert = async (msg, fn) => {
        try {
            await fn();
            console.log(`✅ PASS: ${msg}`);
            passed++;
        } catch (e) {
            console.error(`❌ FAIL: ${msg}`);
            console.error(e);
            failed++;
        }
    };

    const client = new ComfyUIClient('/api/sd/comfy');

    // 1. Genuine endpoint/body/normalization tests
    runAssert('ComfyUIClient fallback resolves to SillyTavern public/script.js', () => {
        const resolved = path.resolve(__dirname, '../lib', REQUEST_HEADERS_MODULE_PATH);
        const expected = path.resolve(__dirname, '../../../../../script.js');
        assert.strictEqual(resolved, expected);
    });

    await runAsyncAssert('ComfyUIClient ping endpoint and headers', async () => {
        fetchCalls = [];
        const isOnline = await client.ping('http://fake', 'fake_auth');
        assert.strictEqual(isOnline, true);
        assert.strictEqual(fetchCalls[0].url, '/api/sd/comfy/ping');
        assert.strictEqual(fetchCalls[0].options.headers['X-Test-Inject'], 'true');
    });

    await runAsyncAssert('ComfyUIClient models endpoint returns object array', async () => {
        fetchCalls = [];
        const models = await client.getDiffusionModels('http://fake', 'fake_auth');
        assert.strictEqual(models.length, 2);
        assert.strictEqual(models[0].value, 'model1');
        assert.strictEqual(fetchCalls[0].url, '/api/sd/comfy/models');
    });

    await runAsyncAssert('ComfyUIClient capabilities include live assets and numeric limits', async () => {
        fetchCalls = [];
        const capabilities = await client.getCapabilities('http://fake', 'fake_auth');
        assert.strictEqual(capabilities.server.comfyuiVersion, '0.27.1');
        assert.strictEqual(capabilities.clips[0], 'clip1');
        assert.strictEqual(capabilities.loras[0], 'lora1');
        assert.strictEqual(capabilities.limits.steps.max, 10000);
        assert.strictEqual(capabilities.limits.cfg.step, 0.1);
        assert.strictEqual(fetchCalls[0].url, '/api/sd/comfy/capabilities');
    });

    await runAsyncAssert('ComfyUIClient vaes, samplers, schedulers return strings', async () => {
        const vaes = await client.getVae('http://fake', 'fake_auth');
        assert.strictEqual(vaes[0], 'vae1');
        const samplers = await client.getSamplers('http://fake', 'fake_auth');
        assert.strictEqual(samplers[0], 's1');
        const schedulers = await client.getSchedulers('http://fake', 'fake_auth');
        assert.strictEqual(schedulers[0], 's1');
    });

    await runAsyncAssert('ComfyUIClient generate returns normalized image result', async () => {
        fetchCalls = [];
        const workflow = { dummy: 'workflow' };
        const result = await client.generate('http://fake', 'fake_auth', workflow);
        assert.strictEqual(result.length, 1);
        assert.strictEqual(result[0].format, 'png');
        assert.strictEqual(result[0].base64, 'mockbase64data');

        const payload = JSON.parse(fetchCalls[0].options.body);
        assert.strictEqual(payload.prompt, JSON.stringify({ prompt: workflow }));
    });

    // 2. Preset materialization
    runAssert('Workflow Service preset materialization', () => {
        const workflow = {
            '1': { inputs: { cfg: '%cfg%', scale: '%scale%', seed: '%seed%' }, class_type: 'KSampler' },
        };
        const params = { cfg: 7.5, scale: 7.5, seed: 12345 };
        const result = materializeParameters(workflow, params);
        assert.strictEqual(result.workflow['1'].inputs.cfg, 7.5);
        assert.strictEqual(result.workflow['1'].inputs.scale, 7.5);
        assert.strictEqual(result.workflow['1'].inputs.seed, 12345);
    });

    // 3. Active fresh preset defaults
    runAssert('Active fresh preset defaults', () => {
        const settings = createDefaultSettings();
        assert.strictEqual(settings.generation.model, 'anima-base-v1.0.safetensors');
        assert.strictEqual(settings.generation.vae, 'qwen_image_vae.safetensors');
        assert.strictEqual(settings.generation.clip, 'qwen_3_06b_base.safetensors');
        assert.strictEqual(settings.generation.width, 512);
        assert.strictEqual(settings.generation.height, 704);
        assert.strictEqual(settings.generation.cfg, 2.0);
        assert.strictEqual(settings.generation.denoise, 1.0);
        assert.strictEqual(settings.generation.steps, 8);
        assert.strictEqual(settings.generation.batchSize, 1);
        assert.strictEqual(settings.generation.positivePromptAddition, '');
        assert.strictEqual(settings.generation.negativePromptAddition, '');

        const activeWf = settings.workflows[settings.activeWorkflowId];
        assert.ok(activeWf, 'Active workflow ID should point to a valid workflow profile');
        assert.strictEqual(activeWf.id, settings.activeWorkflowId, 'Workflow map key and profile id must agree');
        assert.strictEqual(activeWf.workflow['7'].class_type, 'KSampler');
        assert.strictEqual(activeWf.workflow['7'].inputs.seed, '%seed%');
    });

    runAssert('Persisted profile-id active workflow is repaired without replacing custom workflow', () => {
        const customWorkflow = { '42': { class_type: 'SaveImage', inputs: { images: ['41', 0] } } };
        const settings = {
            activeWorkflowId: 'profile-id',
            workflows: {
                'map-key': { id: 'profile-id', name: 'Custom', workflow: customWorkflow },
            },
        };
        normalizeWorkflowRegistry(settings);
        assert.strictEqual(settings.activeWorkflowId, 'map-key');
        assert.strictEqual(settings.workflows['map-key'].workflow, customWorkflow);
    });

    runAssert('UI preflight uses canonical typed placeholder names', () => {
        const params = generationSettingsToParams({
            negativePrompt: 'bad anatomy', width: 512, height: 704, steps: 8,
            cfg: 2, seed: 123, sampler: 'euler', scheduler: 'simple', batchSize: 1,
            model: 'model.safetensors', vae: 'vae.safetensors', clip: 'clip.safetensors', denoise: 1,
        }, 'portrait');
        assert.strictEqual(params.prompt, 'portrait');
        assert.strictEqual(params.negative, 'bad anatomy');
        assert.strictEqual(params.batch_size, 1);
    });

    runAssert('UI preflight materializes v45 workflow placeholder aliases', () => {
        const params = generationSettingsToParams({
            negativePrompt: 'bad anatomy',
            cfg: 2.5,
            sampler: 'dpmpp_2m',
            model: 'legacy-model.safetensors',
        }, 'portrait');
        const legacyWorkflow = {
            '1': {
                class_type: 'CheckpointLoaderSimple',
                inputs: { ckpt_name: '%MODEL_NAME%' },
            },
            '2': {
                class_type: 'CLIPTextEncode',
                inputs: { text: '%negative_prompt%' },
            },
            '3': {
                class_type: 'KSampler',
                inputs: {
                    cfg: '%cfg_scale%',
                    sampler_name: '%sampler_name%',
                },
            },
        };

        const { workflow, unresolvedPlaceholders } = materializeParameters(legacyWorkflow, params);
        assert.deepStrictEqual(unresolvedPlaceholders, []);
        assert.strictEqual(workflow['1'].inputs.ckpt_name, 'legacy-model.safetensors');
        assert.strictEqual(workflow['2'].inputs.text, 'bad anatomy');
        assert.strictEqual(workflow['3'].inputs.cfg, 2.5);
        assert.strictEqual(workflow['3'].inputs.sampler_name, 'dpmpp_2m');
    });

    runAssert('Legacy batch settings and workflow params are forced to one image', () => {
        const settings = createDefaultSettings();
        settings.generation.batchSize = 8;
        normalizeGenerationSettings(settings);
        assert.strictEqual(settings.generation.batchSize, 1);

        const params = generationSettingsToParams({ batchSize: 8 }, 'portrait');
        assert.strictEqual(params.batch_size, 1);
    });

    await runAsyncAssert('Generation preflight rejects a batch override above one', async () => {
        const service = new GenerationService({});
        const workflow = {
            '1': {
                class_type: 'EmptyLatentImage',
                inputs: { width: 512, height: 704, batch_size: '%batch_size%' },
            },
        };
        const result = await service.preflight(workflow, { batch_size: 8 }, {});
        assert.strictEqual(result.valid, true);
        assert.strictEqual(result.patchedWorkflow['1'].inputs.batch_size, 1);
    });

    runAssert('Combined preflight fails closed on workflow or connection errors', () => {
        const summary = summarizePreflight(
            {
                ready: true,
                blockers: [],
                warnings: [],
                displayName: 'Aria',
                selectedWorkflow: 'Anima',
                patchStrategy: 'auto-insert',
                resolvedLoras: [],
                affectedNodes: [],
            },
            { valid: false, error: 'Unresolved placeholders: %model%', warnings: [] },
            { ready: false, error: 'Không thể kết nối ComfyUI' },
        );
        assert.strictEqual(summary.ready, false);
        assert.ok(summary.blockers.includes('Unresolved placeholders: %model%'));
        assert.ok(summary.blockers.includes('Không thể kết nối ComfyUI'));
    });

    runAssert('Bundled fallback is the verified 9-node standard Anima API workflow', () => {
        const file = path.resolve(__dirname, '../workflows/anima-local-minimal.json');
        const workflow = JSON.parse(fs.readFileSync(file, 'utf-8'));
        assert.strictEqual(Object.keys(workflow).length, 9);
        assert.strictEqual(workflow['2'].class_type, 'CLIPLoader');
        assert.strictEqual(workflow['3'].class_type, 'CLIPTextEncode');
        assert.strictEqual(workflow['7'].class_type, 'KSampler');
        assert.strictEqual(workflow['7'].inputs.steps, '%steps%');
    });

    runAssert('Generation retry and cancel are distinct namespaced events', () => {
        assert.strictEqual(EVENTS.GENERATION_RETRY, 'ih46:generation-retry');
        assert.strictEqual(EVENTS.GENERATION_CANCEL, 'ih46:generation-cancel');
        assert.notStrictEqual(EVENTS.GENERATION_RETRY, EVENTS.GENERATION_CANCEL);

        eventBus.reset();
        let retries = 0;
        let cancels = 0;
        eventBus.on(EVENTS.GENERATION_RETRY, () => retries++);
        eventBus.on(EVENTS.GENERATION_CANCEL, () => cancels++);

        const payload = createGenerationEventPayload({
            jobId: createGenerationJobId(),
            mesId: 7,
            chatId: 'chat-a',
        });

        eventBus.emit(EVENTS.GENERATION_RETRY, payload);
        assert.strictEqual(retries, 1);
        assert.strictEqual(cancels, 0);

        eventBus.emit(EVENTS.GENERATION_CANCEL, payload);
        assert.strictEqual(retries, 1);
        assert.strictEqual(cancels, 1);
        eventBus.reset();
    });

    runAssert('Generation event payload normalizes identity and rejects missing IDs', () => {
        const payload = createGenerationEventPayload({
            jobId: 'job-1',
            mesId: 0,
            chatId: 42,
            progress: 0.5,
        });

        assert.deepStrictEqual(payload, {
            jobId: 'job-1',
            mesId: '0',
            chatId: '42',
            progress: 0.5,
        });
        assert.throws(
            () => createGenerationEventPayload({ jobId: 'job-1', mesId: 0 }),
            /chatId/,
        );
    });

    runAssert('Stale chat or job payload cannot target the current generation', () => {
        const context = {
            chatId: 'stale-snapshot',
            getCurrentChatId: () => 'chat-current',
            chat: [{
                swipe_id: 0,
                extra: {
                    ih46_generation: {
                        jobId: 'job-current',
                    },
                },
            }],
        };

        assert.strictEqual(resolveCurrentChatId(context), 'chat-current');
        assert.strictEqual(targetsCurrentGeneration({
            jobId: 'job-current',
            mesId: '0',
            chatId: 'chat-current',
            swipeId: '0',
        }, context), true);
        assert.strictEqual(targetsCurrentGeneration({
            jobId: 'job-stale',
            mesId: '0',
            chatId: 'chat-current',
            swipeId: '0',
        }, context), false);
        assert.strictEqual(targetsCurrentGeneration({
            jobId: 'job-current',
            mesId: '0',
            chatId: 'chat-old',
            swipeId: '0',
        }, context), false);

        context.chat[0].swipe_id = 1;
        assert.strictEqual(targetsCurrentGeneration({
            jobId: 'job-current',
            mesId: '0',
            chatId: 'chat-current',
            swipeId: '0',
        }, context), false);
    });

    console.log(`\nRegression Test Summary: ${passed} passed, ${failed} failed.`);
    globalThis.fetch = originalFetch;

    if (failed > 0) {
        process.exit(1);
    }
}

runRegressionTests().catch((e) => {
    console.error(e);
    process.exit(1);
});
