import assert from 'node:assert/strict';
import test from 'node:test';

import {
    extractCompatibleModels,
    IndependentLlmApiError,
    OpenAICompatibleLlmAdapter,
    resolveModelsEndpoint,
} from '../lib/openai-compatible-llm.js';

function jsonResponse(body, init = {}) {
    return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { 'Content-Type': 'application/json' },
    });
}

test('P1-03 sends an OpenAI-compatible request without duplicating the endpoint', async () => {
    let captured;
    const adapter = new OpenAICompatibleLlmAdapter({
        fetchImpl: async (url, init) => {
            captured = { url, init };
            return jsonResponse({
                id: 'response-1',
                model: 'test-model',
                choices: [{ message: { content: '{"insertions":[]}' } }],
                usage: { total_tokens: 42 },
            });
        },
    });

    const result = await adapter.complete({
        baseUrl: 'https://llm.example//v1/chat/completions/',
        apiKey: 'secret',
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        maxTokens: 512,
        temperature: 0.4,
        topP: 0.8,
    });

    assert.equal(captured.url, 'https://llm.example/v1/chat/completions');
    assert.equal(captured.init.headers.Authorization, 'Bearer secret');
    assert.deepEqual(JSON.parse(captured.init.body), {
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        max_tokens: 512,
        temperature: 0.4,
        top_p: 0.8,
    });
    assert.equal(result.content, '{"insertions":[]}');
    assert.deepEqual(result.usage, { total_tokens: 42 });
});

test('P1-03 normalizes common OpenAI-compatible response variants', async () => {
    const payloads = [
        { choices: [{ message: { content: [{ type: 'text', text: 'array content' }] } }] },
        { choices: [{ message: { reasoning_content: 'reasoning content' } }] },
        { choices: [{ text: 'completion text' }] },
        { output: 'root output' },
        { result: { insertions: [] } },
    ];

    const expected = [
        'array content',
        'reasoning content',
        'completion text',
        'root output',
        '{"insertions":[]}',
    ];

    for (let index = 0; index < payloads.length; index += 1) {
        const adapter = new OpenAICompatibleLlmAdapter({
            fetchImpl: async () => jsonResponse(payloads[index]),
        });
        const result = await adapter.complete({
            baseUrl: 'https://llm.example/v1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'Hello' }],
        });
        assert.equal(result.content, expected[index]);
    }
});

test('P1-03 reports HTTP failures without leaking an unbounded response body', async () => {
    const adapter = new OpenAICompatibleLlmAdapter({
        fetchImpl: async () => new Response(`provider failure ${'x'.repeat(1000)}`, { status: 503 }),
    });

    await assert.rejects(
        adapter.complete({
            baseUrl: 'https://llm.example/v1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'Hello' }],
        }),
        error => (
            error instanceof IndependentLlmApiError
            && error.code === 'IH46_LLM_HTTP_ERROR'
            && error.status === 503
            && error.message.length < 500
        ),
    );
});

test('P1-03 distinguishes timeout from user cancellation', async () => {
    const fetchImpl = (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    });
    const adapter = new OpenAICompatibleLlmAdapter({ fetchImpl });

    await assert.rejects(
        adapter.complete({
            baseUrl: 'https://llm.example/v1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'Hello' }],
            timeout: 5,
        }),
        error => error.code === 'IH46_LLM_TIMEOUT',
    );

    const controller = new AbortController();
    const pending = adapter.complete({
        baseUrl: 'https://llm.example/v1',
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        timeout: 1000,
        signal: controller.signal,
    });
    controller.abort(new Error('Cancelled by test'));

    await assert.rejects(
        pending,
        error => error.code === 'IH46_LLM_CANCELLED',
    );
});

test('P2-04 discovers OpenAI-compatible models without duplicating the endpoint', async () => {
    let captured;
    const adapter = new OpenAICompatibleLlmAdapter({
        fetchImpl: async (url, init) => {
            captured = { url, init };
            return jsonResponse({
                data: [
                    { id: 'model-b', owned_by: 'provider' },
                    { id: 'model-a' },
                    { id: 'model-b' },
                ],
            });
        },
    });

    const models = await adapter.listModels({
        baseUrl: 'https://llm.example//v1/chat/completions/',
        apiKey: 'secret',
    });

    assert.equal(captured.url, 'https://llm.example/v1/models');
    assert.equal(captured.init.method, 'GET');
    assert.equal(captured.init.headers.Authorization, 'Bearer secret');
    assert.deepEqual(models, [
        { id: 'model-b', ownedBy: 'provider' },
        { id: 'model-a', ownedBy: null },
    ]);
});

test('P2-04 normalizes compatible model-list variants', () => {
    assert.equal(resolveModelsEndpoint('https://llm.example/v1/models'), 'https://llm.example/v1/models');
    assert.deepEqual(extractCompatibleModels({
        models: ['first', { name: 'second' }, { value: 'third' }],
    }), [
        { id: 'first', ownedBy: null },
        { id: 'second', ownedBy: null },
        { id: 'third', ownedBy: null },
    ]);
});

test('P2-04 reports an empty provider model list clearly', async () => {
    const adapter = new OpenAICompatibleLlmAdapter({
        fetchImpl: async () => jsonResponse({ data: [] }),
    });
    await assert.rejects(
        adapter.listModels({ baseUrl: 'https://llm.example/v1' }),
        error => error instanceof IndependentLlmApiError && error.code === 'IH46_LLM_EMPTY_MODELS',
    );
});

test('P2-04 preserves the browser receiver when invoking native-style fetch', async () => {
    const nativeStyleFetch = function () {
        assert.equal(this, globalThis);
        return jsonResponse({ data: [{ id: 'browser-model' }] });
    };
    const adapter = new OpenAICompatibleLlmAdapter({ fetchImpl: nativeStyleFetch });
    const models = await adapter.listModels({ baseUrl: 'https://llm.example/v1' });
    assert.equal(models[0].id, 'browser-model');
});
