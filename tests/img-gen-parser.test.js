import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    parseImgGenBlockContent,
    parseImgGenBlocks,
} from '../lib/img-gen-parser.js';

const fixtureUrl = new URL('./fixtures/v45.1-img-gen-message.txt', import.meta.url);

test('P1-01 parses v45.1 direct and structured prompt blocks with stable offsets', async () => {
    const source = await readFile(fixtureUrl, 'utf8');
    const parsed = parseImgGenBlocks(source);

    assert.equal(parsed.blocks.length, 2);
    assert.equal(parsed.pendingBlock, null);
    assert.equal(parsed.diagnostics.length, 0);
    assert.match(parsed.blocks[0].prompt, /standing under wooden veranda/);
    assert.equal(parsed.blocks[1].negativePrompt, 'worst quality, blurry, text');
    assert.equal(parsed.blocks[1].prompt, 'masterpiece, best quality, 1girl, solo, holding paper lantern, warm lantern light, rain bokeh');
    assert.deepEqual(parsed.blocks[1].overrides, {
        seed: 12345,
        width: 768,
        height: 1024,
        steps: 12,
        cfg: 3.5,
        sampler: 'euler',
        scheduler: 'simple',
    });

    for (const block of parsed.blocks) {
        assert.equal(source.slice(block.start, block.end), block.raw);
        assert.equal(source.slice(block.contentStart, block.contentEnd), block.content);
        assert.match(block.blockId, /^img_[a-z0-9]+_\d+$/);
        assert.equal(block.shouldGenerate, true);
    }
});

test('P1-01 keeps block IDs stable when story text is prepended or streamed after blocks', () => {
    const block = '[IMG_GEN]\n1girl, garden, sunlight\n[/IMG_GEN]';
    const first = parseImgGenBlocks(`Story.\n${block}`);
    const moved = parseImgGenBlocks(`Earlier context.\nStory.\n${block}\nLater text`);

    assert.equal(first.blocks[0].blockId, moved.blocks[0].blockId);
    assert.notEqual(first.blocks[0].start, moved.blocks[0].start);
});

test('P1-01 assigns distinct stable IDs to duplicate prompts', () => {
    const block = '[IMG_GEN]same prompt[/IMG_GEN]';
    const parsed = parseImgGenBlocks(`${block}\n${block}`);

    assert.equal(parsed.blocks.length, 2);
    assert.notEqual(parsed.blocks[0].blockId, parsed.blocks[1].blockId);
});

test('P1-01 extracts v45.1 flags and media without polluting the prompt', () => {
    const parsed = parseImgGenBlockContent(`
        [scheduled]
        [no_gen]
        1girl, portrait, soft light
        output/example image.webp
        https://example.test/second.png?token=redacted
    `);

    assert.equal(parsed.prompt, '1girl, portrait, soft light');
    assert.deepEqual(parsed.images, [
        'output/example image.webp',
        'https://example.test/second.png?token=redacted',
    ]);
    assert.equal(parsed.preventAuto, true);
    assert.equal(parsed.isScheduled, true);
    assert.equal(parsed.shouldGenerate, false);
});

test('P1-01 reports incomplete, nested, stray, empty, and invalid override blocks', () => {
    const source = [
        '[/IMG_GEN]',
        '[IMG_GEN]outer',
        '[IMG_GEN]',
        'width=99999',
        '[/IMG_GEN]',
        '[IMG_GEN]',
        'still streaming',
    ].join('\n');
    const parsed = parseImgGenBlocks(source);

    assert.equal(parsed.blocks.length, 1);
    assert.equal(parsed.blocks[0].valid, false);
    assert.equal(parsed.pendingBlock !== null, true);
    assert.equal(parsed.stream.state, 'inside-block');
    assert.deepEqual(
        parsed.diagnostics.map(item => item.code),
        ['UNEXPECTED_CLOSE_TAG', 'NESTED_OPEN_TAG', 'INVALID_OVERRIDE', 'EMPTY_PROMPT'],
    );
});

test('P1-01 supports configurable literal tags', () => {
    const parsed = parseImgGenBlocks('<image>a+b (test)</image>', {
        startTag: '<image>',
        endTag: '</image>',
    });

    assert.equal(parsed.blocks[0].prompt, 'a+b (test)');
});
