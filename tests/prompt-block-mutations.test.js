import assert from 'node:assert/strict';
import test from 'node:test';

import { parseImgGenBlocks } from '../lib/img-gen-parser.js';
import {
    removeAllImgGenBlocks,
    removeImgGenBlock,
    replaceImgGenBlockPrompt,
} from '../lib/prompt-block-mutations.js';

test('P2-04D.5c removes every old prompt while preserving all surrounding bytes', () => {
    const source = [
        '<content>\r\n<section data-owner="other-extension">A</section>',
        '[IMG_GEN]\nold one\n[/IMG_GEN]',
        '<widget>keep  two spaces</widget>\r\n',
        '[IMG_GEN]\r\nold two\r\n[/IMG_GEN]',
        '</content>\n<status>untouched</status>',
    ].join('\r\n\r\n');
    const parsed = parseImgGenBlocks(source);
    const expected = [
        source.slice(0, parsed.blocks[0].start),
        source.slice(parsed.blocks[0].end, parsed.blocks[1].start),
        source.slice(parsed.blocks[1].end),
    ].join('');
    const result = removeAllImgGenBlocks(source);

    assert.equal(result.text, expected);
    assert.deepEqual(
        result.blocks.map(block => block.blockId),
        parsed.blocks.map(block => block.blockId),
    );
    assert.match(result.text, /<section data-owner="other-extension">A<\/section>/);
    assert.match(result.text, /<status>untouched<\/status>/);
});

test('P2-04D.5c refuses to replace an incomplete prompt block', () => {
    assert.throws(
        () => removeAllImgGenBlocks('<content>story\n[IMG_GEN]\nunfinished\n</content>'),
        error => error.code === 'IH46_PROMPT_BLOCK_INCOMPLETE',
    );
});

test('P2-04B edits a raw natural-language prompt without rewriting its structure', () => {
    const source = [
        'Đoạn một.',
        '',
        '[IMG_GEN]',
        'old prompt',
        '[/IMG_GEN]',
        '',
        'Đoạn hai.',
    ].join('\n');
    const [original] = parseImgGenBlocks(source).blocks;
    const rawPrompt = [
        'A woman beside a rainy window, cinematic natural language.',
        'Avoid text artifacts only if the engine asks for it.',
    ].join('\n');
    const result = replaceImgGenBlockPrompt(source, original.blockId, rawPrompt);

    assert.equal(result.block.content.trim(), rawPrompt);
    assert.equal(result.text, [
        'Đoạn một.',
        '',
        '[IMG_GEN]',
        rawPrompt,
        '[/IMG_GEN]',
        '',
        'Đoạn hai.',
    ].join('\n'));
});

test('P2-04B permits optional engine-defined positive and negative formatting', () => {
    const source = 'Story.\n\n[IMG_GEN]\nold\n[/IMG_GEN]';
    const [original] = parseImgGenBlocks(source).blocks;
    const rawPrompt = 'Positive: portrait in rain\nNegative: watermark';
    const result = replaceImgGenBlockPrompt(source, original.blockId, rawPrompt);

    assert.equal(result.block.content.trim(), rawPrompt);
});

test('P2-04B removes only the selected block and preserves sibling story and blocks', () => {
    const source = [
        'Đoạn một.',
        '',
        '[IMG_GEN]',
        'first',
        '[/IMG_GEN]',
        '',
        'Đoạn hai.',
        '',
        '[IMG_GEN]',
        'second',
        '[/IMG_GEN]',
        '',
        'Đoạn ba.',
    ].join('\n');
    const blocks = parseImgGenBlocks(source).blocks;
    const result = removeImgGenBlock(source, blocks[0].blockId);

    assert.equal(result.text, [
        'Đoạn một.',
        '',
        'Đoạn hai.',
        '',
        '[IMG_GEN]',
        'second',
        '[/IMG_GEN]',
        '',
        'Đoạn ba.',
    ].join('\n'));
});

test('P2-04B rejects empty prompts and nested IMG_GEN wrappers', () => {
    const source = 'Story.\n\n[IMG_GEN]\nold\n[/IMG_GEN]';
    const [block] = parseImgGenBlocks(source).blocks;

    assert.throws(
        () => replaceImgGenBlockPrompt(source, block.blockId, '   '),
        error => error.code === 'IH46_PROMPT_BLOCK_EMPTY',
    );
    assert.throws(
        () => replaceImgGenBlockPrompt(source, block.blockId, '[IMG_GEN]nested[/IMG_GEN]'),
        error => error.code === 'IH46_PROMPT_BLOCK_NESTED_TAG',
    );
});
