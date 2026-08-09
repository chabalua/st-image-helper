import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildIndependentLlmMessages,
    IndependentPromptEngine,
} from '../lib/independent-prompt-engine.js';
import { numberLatestParagraphs } from '../lib/prompt-authoring.js';

test('P1-03 numbers only content paragraphs and excludes trailing status HTML', () => {
    const source = '<content>\n\nStory one.\n\nStory two.\n\n</content>\n\n<div>\n\nStatus.\n\n</div>';
    assert.equal(
        numberLatestParagraphs(source),
        '[P1] Story one.\n\n[P2] Story two.',
    );
});

test('P1-03 builds bounded history before the current message and numbers latest paragraphs', () => {
    const messages = buildIndependentLlmMessages({
        chat: [
            { is_user: true, mes: 'Old user message' },
            { is_user: false, mes: 'Old assistant [IMG_GEN]old prompt[/IMG_GEN] reply' },
            { is_user: true, mes: 'Recent user message' },
            { is_user: false, mes: 'First paragraph.\n\nSecond paragraph.' },
        ],
        currentMesId: 3,
        latestMessage: 'First paragraph.\n\nSecond paragraph.',
        promptSettings: {
            enginePrompt: 'System prompt',
            historyCount: 2,
            outputContract: 'json-insertions',
        },
    });

    assert.deepEqual(messages.slice(0, 3), [
        { role: 'system', content: 'System prompt' },
        { role: 'assistant', content: 'Old assistant  reply' },
        { role: 'user', content: 'Recent user message' },
    ]);
    assert.match(messages.at(-1).content, /\[P1\] First paragraph\./);
    assert.match(messages.at(-1).content, /\[P2\] Second paragraph\./);
    assert.match(messages.at(-1).content, /after_paragraph/);
});

test('P1-03 bypasses the API when the independent prompt engine is disabled', async () => {
    let called = false;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async () => {
                called = true;
            },
        },
    });

    const result = await engine.compile({
        settings: {
            llm: { enabled: false },
            promptInjection: { enabled: true },
        },
        chat: [],
        currentMesId: 0,
        fallbackText: 'Original scene',
    });

    assert.equal(called, false);
    assert.equal(result.prompt, 'Original scene');
    assert.equal(result.source, 'fallback');
});

test('P1-03 compiles all insertions while exposing the first prompt to the current generation path', async () => {
    let request;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async value => {
                request = value;
                return {
                    content: '{"insertions":[{"after_paragraph":1,"prompt":"first prompt"},{"after_paragraph":2,"prompt":"second prompt"}]}',
                    model: 'test-model',
                    usage: { total_tokens: 15 },
                };
            },
        },
    });

    const result = await engine.compile({
        settings: {
            llm: {
                enabled: true,
                baseUrl: 'https://llm.example/v1',
                apiKey: 'secret',
                model: 'test-model',
                maxTokens: 1024,
                temperature: 0.5,
                topP: 0.9,
                timeout: 2000,
            },
            promptInjection: {
                enabled: true,
                enginePrompt: 'System prompt',
                historyCount: 4,
                outputContract: 'json-insertions',
            },
        },
        chat: [{ is_user: false, mes: 'Latest scene' }],
        currentMesId: 0,
        fallbackText: 'Latest scene',
    });

    assert.equal(request.apiKey, 'secret');
    assert.equal(result.prompt, 'first prompt');
    assert.equal(result.insertions.length, 2);
    assert.equal(result.source, 'independent-llm');
    assert.deepEqual(result.usage, { total_tokens: 15 });
});

test('P2-04D.5e automatically uses the st-chatu8 XML response dialect of the active preset', async () => {
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async () => ({
                content: `
<全局规划>Do not send this to ComfyUI.</全局规划>
<images>
  <image>
    <regex>First story beat.</regex>
    <prompts><scene_composition>First clean image prompt.</scene_composition></prompts>
  </image>
  <image>
    <regex>Second story beat.</regex>
    <prompts>Second clean image prompt.</prompts>
  </image>
</images>`,
            }),
        },
    });
    const result = await engine.compile({
        settings: {
            automation: { triggerTag: '[IMG_GEN]', endTag: '[/IMG_GEN]' },
            llm: {
                enabled: true,
                baseUrl: 'https://llm.example/v1',
                model: 'fixture',
            },
            promptInjection: {
                enabled: true,
                authoringMode: 'preset',
                outputContract: 'raw-prompt',
                preset: {
                    sourceFormat: 'st-chatu8-context',
                    blocks: [{
                        id: 'format',
                        role: 'system',
                        content: '<images><image><prompts>output</prompts></image></images>',
                    }],
                },
            },
        },
        chat: [],
        currentMesId: 0,
        fallbackText: 'First story beat.\n\nSecond story beat.',
    });

    assert.equal(result.responseFormat, 'st-chatu8-xml');
    assert.deepEqual(result.insertions.map(item => item.afterParagraph), [1, 2]);
    assert.deepEqual(result.insertions.map(item => item.prompt), [
        'Scene Composition:First clean image prompt.;',
        'Second clean image prompt.',
    ]);
    assert.ok(result.insertions.every(item => !item.prompt.includes('全局规划')));
});

test('P2-04D.5f runtime request overrides saved st-chatu8 defaults for one LLM call', async () => {
    let request;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async payload => {
                request = payload;
                return { content: 'one clean prompt' };
            },
        },
    });

    await engine.compile({
        settings: {
            llm: { enabled: true, baseUrl: 'https://llm.example/v1', model: 'fixture' },
            promptInjection: {
                enabled: true,
                authoringMode: 'preset',
                outputContract: 'raw-prompt',
                targetImageCount: 1,
                viewpointRequirement: 'saved viewpoint',
                additionalRequirement: 'saved request',
                preset: {
                    sourceFormat: 'st-chatu8-context',
                    blocks: [{
                        id: 'runtime',
                        role: 'system',
                        content: 'COUNT={@getvar::生图数量@}\nVIEW={{视角}}\nREQUEST={{用户需求}}',
                    }],
                },
            },
        },
        chat: [],
        currentMesId: 0,
        fallbackText: 'Latest scene',
        runtimePromptOptions: {
            targetImageCount: 3,
            viewpointRequirement: 'first-person POV',
            additionalRequirement: 'focus on the doorway',
        },
    });

    assert.match(request.messages[0].content, /COUNT=3/);
    assert.match(request.messages[0].content, /VIEW=first-person POV/);
    assert.match(request.messages[0].content, /Yêu cầu phụ: focus on the doorway/);
    assert.doesNotMatch(request.messages[0].content, /saved viewpoint|saved request/);
});
