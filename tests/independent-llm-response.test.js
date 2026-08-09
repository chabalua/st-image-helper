import assert from 'node:assert/strict';
import test from 'node:test';

import {
    IndependentLlmResponseError,
    parseIndependentLlmResponse,
} from '../lib/independent-llm-response.js';

test('P1-03 parses every v45.1 JSON insertion and extracts IMG_GEN prompt content', () => {
    const response = JSON.stringify({
        insertions: [
            {
                after_paragraph: 1,
                prompt: 'Analysis that must not reach ComfyUI\n[IMG_GEN]1girl, solo, rainy street[/IMG_GEN]',
            },
            {
                after_paragraph: 3,
                prompt: '2girls, lantern festival',
            },
        ],
    });

    const parsed = parseIndependentLlmResponse(response);

    assert.equal(parsed.format, 'json');
    assert.deepEqual(parsed.insertions, [
        {
            afterParagraph: 1,
            prompt: '1girl, solo, rainy street',
            negativePrompt: '',
            overrides: {},
        },
        {
            afterParagraph: 3,
            prompt: '2girls, lantern festival',
            negativePrompt: '',
            overrides: {},
        },
    ]);
    assert.equal(parsed.warnings.length, 0);
});

test('P1-03 accepts JSON wrapped in a markdown code fence', () => {
    const parsed = parseIndependentLlmResponse(`
\`\`\`json
{"insertions":[{"after_paragraph":2,"prompt":"portrait, rim light"}]}
\`\`\`
    `);

    assert.equal(parsed.format, 'fenced-json');
    assert.equal(parsed.insertions[0].afterParagraph, 2);
    assert.equal(parsed.insertions[0].prompt, 'portrait, rim light');
});

test('P2-04B preserves an engine-owned IMG_GEN body verbatim', () => {
    const body = 'Positive: cinematic rainy street\nNegative: watermark';
    const parsed = parseIndependentLlmResponse(`[IMG_GEN]\n${body}\n[/IMG_GEN]`, {
        contract: 'raw-prompt',
    });

    assert.equal(parsed.insertions[0].prompt, body);
});

test('P2-04B does not duplicate optional structure already present in the raw body', () => {
    const body = 'steps=12\nnegative="watermark", positive=cinematic portrait';
    const parsed = parseIndependentLlmResponse(`[IMG_GEN]\n${body}\n[/IMG_GEN]`, {
        contract: 'raw-prompt',
    });

    assert.deepEqual(parsed.insertions[0], {
        afterParagraph: null,
        prompt: body,
        negativePrompt: '',
        overrides: {},
    });
});

test('P1-03 rejects malformed JSON-shaped output instead of generating from broken data', () => {
    assert.throws(
        () => parseIndependentLlmResponse('{"insertions":[{"after_paragraph":1,}]}'),
        error => (
            error instanceof IndependentLlmResponseError
            && error.code === 'IH46_LLM_INVALID_JSON'
        ),
    );
});

test('P1-03 safely falls back to a single prompt for plain-text compatible APIs', () => {
    const parsed = parseIndependentLlmResponse('masterpiece, 1girl, window light');

    assert.equal(parsed.format, 'plain-text');
    assert.deepEqual(parsed.insertions, [{
        afterParagraph: null,
        prompt: 'masterpiece, 1girl, window light',
        negativePrompt: '',
        overrides: {},
    }]);
    assert.equal(parsed.warnings[0].code, 'PLAIN_TEXT_FALLBACK');
});

test('P1-03 rejects an empty or structurally invalid insertion list', () => {
    assert.throws(
        () => parseIndependentLlmResponse('{"insertions":[]}'),
        error => error.code === 'IH46_LLM_EMPTY_INSERTIONS',
    );
    assert.throws(
        () => parseIndependentLlmResponse('{"insertions":[{"after_paragraph":"first","prompt":"portrait"}]}'),
        error => error.code === 'IH46_LLM_INVALID_INSERTIONS',
    );
});

test('P2-04D.5e parses st-chatu8 XML images without leaking planning or Tag_think', () => {
    const response = `
<全局规划>Internal shot planning that must never reach ComfyUI.</全局规划>
<content>
<images>
  <image>
    <regex>Đoạn thứ nhất.</regex>
    <Tag_think>Internal image reasoning.</Tag_think>
    <size>portrait, 512x768</size>
    <prompts>
      <scene_composition>A rainy bedroom with warm window light.</scene_composition>
      <character_1>
        <prompt>Ly Mo Tuyet stands beside the window, medium shot.</prompt>
        <centers>0.48,0.52</centers>
        <uc>watermark, extra fingers</uc>
      </character_1>
    </prompts>
  </image>
  <image>
    <regex>Đoạn thứ hai.</regex>
    <size>768x512</size>
    <prompts>A cinematic wide shot of the villa garden at dawn.</prompts>
  </image>
</images>
</content>`;

    const parsed = parseIndependentLlmResponse(response, {
        contract: 'raw-prompt',
        responseDialect: 'st-chatu8-images',
        sourceText: [
            '<content>',
            '',
            'Đoạn thứ nhất.',
            '',
            'Đoạn thứ hai.',
            '',
            '</content>',
            '',
            '<meow_FM>',
            '',
            'Bảng trạng thái không được tính là chính văn.',
            '',
            '</meow_FM>',
        ].join('\n'),
    });

    assert.equal(parsed.format, 'st-chatu8-xml');
    assert.equal(parsed.insertions.length, 2);
    assert.deepEqual(parsed.insertions.map(item => item.afterParagraph), [1, 2]);
    assert.deepEqual(parsed.insertions.map(item => item.overrides), [
        { width: 512, height: 768 },
        { width: 768, height: 512 },
    ]);
    assert.match(parsed.insertions[0].prompt, /Scene Composition:A rainy bedroom/);
    assert.match(parsed.insertions[0].prompt, /Character 1 Prompt:Ly Mo Tuyet/);
    assert.match(parsed.insertions[0].prompt, /Character 1 UC:watermark, extra fingers/);
    assert.equal(parsed.insertions[1].prompt, 'A cinematic wide shot of the villa garden at dawn.');
    assert.ok(parsed.insertions.every(item => !item.prompt.includes('全局规划')));
    assert.ok(parsed.insertions.every(item => !item.prompt.includes('Tag_think')));
});

test('P2-04D.5e rejects truncated st-chatu8 output instead of treating planning as a prompt', () => {
    assert.throws(
        () => parseIndependentLlmResponse('<全局规划>Only planning; output was truncated.</全局规划>', {
            contract: 'raw-prompt',
            responseDialect: 'st-chatu8-images',
            sourceText: 'Story paragraph.',
        }),
        error => (
            error instanceof IndependentLlmResponseError
            && error.code === 'IH46_LLM_MISSING_CHATU8_IMAGES'
        ),
    );
});
