import assert from 'node:assert/strict';
import test from 'node:test';

import {
    COMFYUI_CONNECTION_STATUS,
    ComfyUIConnectionSession,
    getActiveWorkflowClassTypes,
} from '../lib/comfyui-connection-session.js';
import { GenerationService } from '../lib/generation-service.js';

const SETTINGS = {
    comfyui: {
        protocol: 'http',
        host: '127.0.0.1',
        port: 8188,
        apiKey: 'secret',
    },
};

function createClient() {
    const calls = [];
    const capabilities = {
        models: ['model.safetensors'],
        clips: ['clip.safetensors'],
        vaes: ['vae.safetensors'],
        loras: ['style.safetensors'],
        samplers: ['euler'],
        schedulers: ['normal'],
        limits: { steps: { min: 1, max: 100 } },
    };
    return {
        calls,
        capabilities,
        async ping(url, auth) {
            calls.push({ method: 'ping', url, auth });
            return true;
        },
        async getCapabilities(url, auth, classTypes) {
            calls.push({ method: 'getCapabilities', url, auth, classTypes });
            return capabilities;
        },
    };
}

test('connection session stays offline until explicit connect and shares cached state', async () => {
    const client = createClient();
    const session = new ComfyUIConnectionSession(client);

    session.syncSettings(SETTINGS);
    session.syncSettings(SETTINGS);
    assert.equal(client.calls.length, 0);
    assert.equal(session.getSnapshot().status, COMFYUI_CONNECTION_STATUS.UNKNOWN);

    const first = await session.connect(SETTINGS);
    assert.equal(first.status, COMFYUI_CONNECTION_STATUS.READY);
    assert.equal(first.capabilities, client.capabilities);
    assert.deepEqual(client.calls.map(call => call.method), ['ping', 'getCapabilities']);

    const secondConsumer = session.getSnapshot();
    assert.equal(secondConsumer.status, COMFYUI_CONNECTION_STATUS.READY);
    assert.equal(secondConsumer.capabilities, client.capabilities);
    assert.equal(client.calls.length, 2);
});

test('connection requests node definitions only for classes used by the active workflow', async () => {
    const settings = {
        ...SETTINGS,
        activeWorkflowId: 'active',
        workflows: {
            active: {
                workflow: {
                    1: { class_type: 'UNETLoader', inputs: {} },
                    2: { class_type: 'KSampler', inputs: {} },
                    3: { class_type: 'KSampler', inputs: {} },
                },
            },
        },
    };
    const client = createClient();
    const session = new ComfyUIConnectionSession(client);

    assert.deepEqual(getActiveWorkflowClassTypes(settings), ['UNETLoader', 'KSampler']);
    await session.connect(settings);

    assert.deepEqual(
        client.calls.find(call => call.method === 'getCapabilities')?.classTypes,
        ['UNETLoader', 'KSampler'],
    );
});

test('connection session deduplicates concurrent explicit connects', async () => {
    let resolvePing;
    const calls = [];
    const client = {
        async ping() {
            calls.push('ping');
            return new Promise(resolve => { resolvePing = resolve; });
        },
        async getCapabilities() {
            calls.push('getCapabilities');
            return { models: [] };
        },
    };
    const session = new ComfyUIConnectionSession(client);

    const first = session.connect(SETTINGS);
    const second = session.connect(SETTINGS);
    assert.equal(first, second);
    assert.deepEqual(calls, ['ping']);

    resolvePing(true);
    await first;
    assert.deepEqual(calls, ['ping', 'getCapabilities']);
});

test('connection session invalidates ready cache when URL or auth changes', async () => {
    const client = createClient();
    const session = new ComfyUIConnectionSession(client);
    await session.connect(SETTINGS);

    session.syncSettings({
        comfyui: {
            ...SETTINGS.comfyui,
            port: 8288,
        },
    });
    assert.equal(session.getSnapshot().status, COMFYUI_CONNECTION_STATUS.UNKNOWN);
    assert.equal(session.getSnapshot().capabilities, null);
    assert.equal(client.calls.length, 2);

    await session.connect({
        comfyui: {
            ...SETTINGS.comfyui,
            port: 8288,
        },
    });
    session.syncSettings({
        comfyui: {
            ...SETTINGS.comfyui,
            port: 8288,
            apiKey: 'changed-secret',
        },
    });
    assert.equal(session.getSnapshot().status, COMFYUI_CONNECTION_STATUS.UNKNOWN);
    assert.equal(client.calls.length, 4);
});

test('offline connect exposes one clear error without retrying', async () => {
    let pingCalls = 0;
    const session = new ComfyUIConnectionSession({
        async ping() {
            pingCalls += 1;
            return false;
        },
        async getCapabilities() {
            assert.fail('capabilities must not be requested after a failed ping');
        },
    });

    const snapshot = await session.connect(SETTINGS);
    assert.equal(snapshot.status, COMFYUI_CONNECTION_STATUS.ERROR);
    assert.match(snapshot.error, /Không thể kết nối ComfyUI/);
    assert.equal(pingCalls, 1);

    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(pingCalls, 1);
});

test('subscribers observe the same session states and can unsubscribe', async () => {
    const session = new ComfyUIConnectionSession(createClient());
    const statusesA = [];
    const statusesB = [];
    const unsubscribeA = session.subscribe(snapshot => statusesA.push(snapshot.status));
    session.subscribe(snapshot => statusesB.push(snapshot.status));

    await session.connect(SETTINGS);
    unsubscribeA();
    session.invalidate('manual-test');

    assert.deepEqual(statusesA, ['unknown', 'connecting', 'ready']);
    assert.deepEqual(statusesB, ['unknown', 'connecting', 'ready', 'unknown']);
});

test('generation transport failure marks the shared session as error', async () => {
    const session = new ComfyUIConnectionSession(createClient());
    await session.connect(SETTINGS);
    const service = new GenerationService({}, {
        async generate() {
            throw new Error('ComfyUI Error (500): Internal Server Error');
        },
    }, session);
    service.preflight = async () => ({ valid: true, patchedWorkflow: {} });

    await assert.rejects(() => service.generate({
        workflowRaw: {},
        params: {},
        context: {},
        connection: {
            url: 'http://127.0.0.1:8188',
            auth: 'secret',
        },
    }));

    assert.equal(session.getSnapshot().status, COMFYUI_CONNECTION_STATUS.ERROR);
    assert.match(session.getSnapshot().error, /ComfyUI Error \(500\)/);
});
