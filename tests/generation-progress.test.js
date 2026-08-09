import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import { access, readFile } from 'node:fs/promises';
import http from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ComfyUIClient, injectGetRequestHeaders } from '../lib/comfyui-client.js';
import { GenerationService } from '../lib/generation-service.js';

const appRootUrl = new URL('../../../../../../', import.meta.url);
const stableDiffusionSourceUrl = new URL('src/endpoints/stable-diffusion.js', appRootUrl);
let express = null;
let WebSocketServer = null;
let stableDiffusionRouter = null;

try {
    await access(stableDiffusionSourceUrl);
    const { setConfigFilePath } = await import('../../../../../../src/util.js');
    setConfigFilePath(fileURLToPath(new URL('config.yaml', appRootUrl)));
    const [stableDiffusionModule, expressModule, wsModule] = await Promise.all([
        import('../../../../../../src/endpoints/stable-diffusion.js'),
        import('express'),
        import('ws'),
    ]);
    stableDiffusionRouter = stableDiffusionModule.router;
    express = expressModule.default;
    WebSocketServer = wsModule.WebSocketServer;
} catch {
    // A standalone extension checkout intentionally has no SillyTavern server.
    // Client contracts still run; enhanced-proxy integration is verified only
    // when the host source and its dependencies are available.
}

test('P2-04D.5a ComfyUI client consumes NDJSON progress before the final image', async (t) => {
    injectGetRequestHeaders(() => ({ 'Content-Type': 'application/json' }));
    const previousFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = previousFetch; });

    const encoder = new TextEncoder();
    const chunks = [
        '{"type":"stage","stage":"queued","percent":5}\n',
        '{"type":"progress","value":7,"max":20,"percent":35,"node":"12"}\n',
        '{"type":"result","format":"png","data":"ZmFrZQ=="}\n',
    ];
    globalThis.fetch = async (url) => ({
        ok: true,
        status: 200,
        body: new ReadableStream({
            start(controller) {
                for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
                controller.close();
            },
        }),
    });

    const progress = [];
    const images = await new ComfyUIClient('/api/sd/comfy').generate(
        'http://127.0.0.1:8188',
        '',
        { 12: { class_type: 'KSampler', inputs: {} } },
        null,
        300000,
        event => progress.push(event),
    );

    assert.equal(images[0].base64, 'ZmFrZQ==');
    assert.deepEqual(progress.map(event => event.percent), [5, 35]);
    assert.equal(progress[1].node, '12');
});

test('P2-04D.5a generation service forwards progress callback to transport', async () => {
    const received = [];
    const onProgress = event => received.push(event);
    const client = {
        async generate(url, auth, workflow, signal, timeoutMs, callback) {
            assert.equal(callback, onProgress);
            callback({ percent: 42, node: 'sampler' });
            return [{ base64: 'ZmFrZQ==', format: 'png' }];
        },
    };
    const service = new GenerationService({ getSettings() {} }, client);
    service.preflight = async () => ({ valid: true, patchedWorkflow: {} });

    await service.generate({
        workflowRaw: {},
        params: {},
        context: {},
        connection: { url: 'http://127.0.0.1:8188', auth: '' },
        onProgress,
    });
    assert.equal(received[0].percent, 42);
});

test('P2-04D.5a server, orchestrator, and panel expose streamed percent telemetry', {
    skip: !stableDiffusionRouter && 'Requires a full SillyTavern host checkout',
}, async () => {
    const extensionRoot = new URL('../', import.meta.url);
    const [server, orchestratorSource, panelSource, componentSource] = await Promise.all([
        readFile(new URL('src/endpoints/stable-diffusion.js', appRootUrl), 'utf8'),
        readFile(new URL('lib/generation-orchestrator.js', extensionRoot), 'utf8'),
        readFile(new URL('ui/inline-panel.js', extensionRoot), 'utf8'),
        readFile(new URL('ui/components/inline-image-panel.js', extensionRoot), 'utf8'),
    ]);

    assert.match(server, /comfy\.post\('\/generate-stream'/);
    assert.match(server, /new WebSocket/);
    assert.match(server, /application\/x-ndjson/);
    assert.match(orchestratorSource, /EVENTS\.GENERATION_PROGRESS/);
    assert.match(panelSource, /progressBar/);
    assert.match(panelSource, /percent/);
    assert.match(componentSource, /data\.percent/);
});

test('P2-04D.5a proxy relays a real ComfyUI WebSocket progress event', {
    skip: !stableDiffusionRouter && 'Requires a full SillyTavern host checkout',
}, async (t) => {
    let historyPolls = 0;
    let progressSocket = null;
    const fakeComfy = http.createServer(async (request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        if (url.pathname === '/prompt') {
            const body = await readRequestBody(request);
            const prompt = JSON.parse(body);
            assert.ok(prompt.client_id);
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ prompt_id: 'prompt-1' }));
            setTimeout(() => progressSocket?.send(JSON.stringify({
                type: 'progress',
                data: { prompt_id: 'prompt-1', value: 3, max: 6, node: '7' },
            })), 20);
            return;
        }
        if (url.pathname === '/history') {
            historyPolls += 1;
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(historyPolls < 4 ? {} : {
                'prompt-1': {
                    status: { status_str: 'success' },
                    outputs: { 9: { images: [{ filename: 'fake.png', subfolder: '', type: 'output' }] } },
                },
            }));
            return;
        }
        if (url.pathname === '/view') {
            response.setHeader('Content-Type', 'image/png');
            response.end(Buffer.from('fake-png'));
            return;
        }
        response.statusCode = 200;
        response.end('{}');
    });
    const socketServer = new WebSocketServer({ server: fakeComfy });
    socketServer.on('connection', socket => { progressSocket = socket; });
    const comfyPort = await listenOnRandomPort(fakeComfy);

    const proxyApp = express();
    proxyApp.use(express.json({ limit: '2mb' }));
    proxyApp.use('/api/sd', stableDiffusionRouter);
    const proxyServer = http.createServer(proxyApp);
    const proxyPort = await listenOnRandomPort(proxyServer);
    t.after(async () => {
        socketServer.close();
        await Promise.all([closeServer(fakeComfy), closeServer(proxyServer)]);
    });

    const events = [];
    const images = await new ComfyUIClient(`http://127.0.0.1:${proxyPort}/api/sd/comfy`).generate(
        `http://127.0.0.1:${comfyPort}`,
        '',
        { 7: { class_type: 'KSampler', inputs: {} } },
        null,
        10000,
        event => events.push(event),
    );

    assert.equal(images[0].base64, Buffer.from('fake-png').toString('base64'));
    assert.ok(events.some(event => event.type === 'progress' && event.percent === 50));
    assert.ok(events.some(event => event.stage === 'downloading' && event.percent === 100));
});

function readRequestBody(request) {
    return new Promise((resolve, reject) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => resolve(body));
        request.on('error', reject);
    });
}

function listenOnRandomPort(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
}

function closeServer(server) {
    return new Promise(resolve => server.close(() => resolve()));
}
