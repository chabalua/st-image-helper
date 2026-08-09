import assert from 'node:assert/strict';
import test from 'node:test';

import { ComfyUIClient, injectGetRequestHeaders } from '../lib/comfyui-client.js';
import { getComfyUITransportNotice } from '../ui/pages/comfyui.js';

injectGetRequestHeaders(() => ({ 'Content-Type': 'application/json' }));

function mockResponse(status, body, statusText = '') {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText,
        body: null,
        async json() {
            return body;
        },
        async text() {
            return typeof body === 'string' ? body : JSON.stringify(body);
        },
    };
}

async function withMockFetch(handler, run) {
    const previous = globalThis.fetch;
    globalThis.fetch = handler;
    try {
        return await run();
    } finally {
        globalThis.fetch = previous;
    }
}

test('capabilities prefer the enhanced proxy contract when available', async () => {
    const calls = [];
    await withMockFetch(async url => {
        calls.push(String(url));
        return mockResponse(200, {
            models: [{ value: 'anima.safetensors', text: 'anima' }],
            checkpoints: [],
            unets: ['anima.safetensors'],
            clips: ['qwen.safetensors'],
            clipTypes: ['lumina2'],
            vaes: ['qwen_vae.safetensors'],
            loras: ['character.safetensors'],
            samplers: ['euler'],
            schedulers: ['simple'],
            nodeDefinitions: { UNETLoader: { input: {} } },
            limits: {},
        });
    }, async () => {
        const result = await new ComfyUIClient('/api/sd/comfy').getCapabilities(
            'http://127.0.0.1:8188',
            '',
            ['UNETLoader'],
        );

        assert.equal(result.transport.mode, 'enhanced');
        assert.equal(result.transport.streamingProgress, true);
        assert.deepEqual(result.unets, ['anima.safetensors']);
    });
    assert.deepEqual(calls, ['/api/sd/comfy/capabilities']);
});

test('capabilities fall back to stock SillyTavern catalog routes when enhanced route is absent', async () => {
    const calls = [];
    await withMockFetch(async url => {
        const value = String(url);
        calls.push(value);
        if (value.endsWith('/capabilities')) return mockResponse(404, 'Cannot POST /api/sd/comfy/capabilities');
        if (value.endsWith('/models')) {
            return mockResponse(200, [
                { value: 'sdxl.safetensors', text: 'sdxl' },
                { value: 'anima.safetensors', text: 'UNet: anima' },
                { value: 'anima.gguf', text: 'GGUF: anima' },
            ]);
        }
        if (value.endsWith('/vaes')) return mockResponse(200, ['vae.safetensors']);
        if (value.endsWith('/samplers')) return mockResponse(200, ['euler']);
        if (value.endsWith('/schedulers')) return mockResponse(200, ['simple']);
        throw new Error(`Unexpected URL: ${value}`);
    }, async () => {
        const result = await new ComfyUIClient('/api/sd/comfy').getCapabilities(
            'http://127.0.0.1:8188',
            '',
            ['UNETLoader'],
        );

        assert.equal(result.transport.mode, 'stock');
        assert.equal(result.transport.streamingProgress, false);
        assert.equal(result.transport.serverCancellation, false);
        assert.deepEqual(result.checkpoints, ['sdxl.safetensors']);
        assert.deepEqual(result.unets, ['anima.safetensors', 'anima.gguf']);
        assert.deepEqual(result.ggufs, ['anima.gguf']);
        assert.deepEqual(result.vaes, ['vae.safetensors']);
        assert.deepEqual(result.samplers, ['euler']);
        assert.deepEqual(result.schedulers, ['simple']);
        assert.deepEqual(result.clips, []);
        assert.deepEqual(result.loras, []);
        assert.deepEqual(result.nodeDefinitions, {});
    });

    assert.deepEqual(calls, [
        '/api/sd/comfy/capabilities',
        '/api/sd/comfy/models',
        '/api/sd/comfy/vaes',
        '/api/sd/comfy/samplers',
        '/api/sd/comfy/schedulers',
    ]);
});

test('capabilities do not hide an enhanced proxy runtime error behind a fallback', async () => {
    const calls = [];
    await withMockFetch(async url => {
        calls.push(String(url));
        return mockResponse(500, 'ComfyUI unavailable');
    }, async () => {
        await assert.rejects(
            () => new ComfyUIClient('/api/sd/comfy').getCapabilities('http://127.0.0.1:8188', ''),
            /ComfyUI Error \(500\)/,
        );
    });
    assert.deepEqual(calls, ['/api/sd/comfy/capabilities']);
});

test('generation falls back once to the stock route when streaming route is absent', async () => {
    const calls = [];
    const progress = [];
    await withMockFetch(async url => {
        const value = String(url);
        calls.push(value);
        if (value.endsWith('/generate-stream')) {
            return mockResponse(404, 'Cannot POST /api/sd/comfy/generate-stream');
        }
        if (value.endsWith('/generate')) {
            return mockResponse(200, { format: 'png', data: 'portable-image' });
        }
        throw new Error(`Unexpected URL: ${value}`);
    }, async () => {
        const result = await new ComfyUIClient('/api/sd/comfy').generate(
            'http://127.0.0.1:8188',
            '',
            { 1: { class_type: 'SaveImage', inputs: {} } },
            null,
            300000,
            event => progress.push(event),
        );

        assert.deepEqual(result, [{ base64: 'portable-image', format: 'png' }]);
        assert.deepEqual(progress, [{
            type: 'stage',
            stage: 'submitted',
            percent: null,
            transport: 'stock',
        }]);
    });
    assert.deepEqual(calls, ['/api/sd/comfy/generate-stream', '/api/sd/comfy/generate']);
});

test('generation never resubmits after a streaming proxy runtime error', async () => {
    const calls = [];
    await withMockFetch(async url => {
        calls.push(String(url));
        return mockResponse(500, 'Workflow execution failed');
    }, async () => {
        await assert.rejects(
            () => new ComfyUIClient('/api/sd/comfy').generate(
                'http://127.0.0.1:8188',
                '',
                { 1: { class_type: 'SaveImage', inputs: {} } },
            ),
            /ComfyUI Error \(500\)/,
        );
    });
    assert.deepEqual(calls, ['/api/sd/comfy/generate-stream']);
});

test('stock transport exposes its progress and cancellation limits to the UI', () => {
    assert.match(
        getComfyUITransportNotice({ transport: { mode: 'stock' } }),
        /tiến trình chi tiết.*hủy job/i,
    );
    assert.equal(getComfyUITransportNotice({ transport: { mode: 'enhanced' } }), '');
});
