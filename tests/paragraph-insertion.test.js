import assert from 'node:assert/strict';
import test from 'node:test';

import { insertImgGenParagraphs } from '../lib/paragraph-insertion.js';
import { parseImgGenBlocks } from '../lib/img-gen-parser.js';

test('P1-05 inserts multiple prompts after their numbered paragraphs in source order', () => {
    const result = insertImgGenParagraphs(
        'Paragraph one.\n\nParagraph two.\n\nParagraph three.',
        [
            { afterParagraph: 1, prompt: 'first image' },
            { afterParagraph: 3, prompt: 'third image' },
        ],
    );
    const parsed = parseImgGenBlocks(result.text);

    assert.equal(parsed.blocks.length, 2);
    assert.deepEqual(parsed.blocks.map(block => block.prompt), ['first image', 'third image']);
    assert.match(result.text, /Paragraph one\.\n\n\[IMG_GEN\][\s\S]*first image[\s\S]*Paragraph two\./);
    assert.match(result.text, /Paragraph three\.\n\n\[IMG_GEN\][\s\S]*third image/);
    assert.deepEqual(result.insertions.map(item => item.afterParagraph), [1, 3]);
    assert.deepEqual(
        result.insertions.map(item => item.blockId),
        parsed.blocks.map(block => block.blockId),
    );
});

test('P1-05 preserves insertion order when multiple images target one paragraph', () => {
    const result = insertImgGenParagraphs('Only paragraph.', [
        { afterParagraph: 1, prompt: 'first' },
        { afterParagraph: 1, prompt: 'second' },
    ]);
    assert.deepEqual(
        parseImgGenBlocks(result.text).blocks.map(block => block.prompt),
        ['first', 'second'],
    );
});

test('P1-05 inserts inside content and ignores trailing Tavern Helper status HTML', () => {
    const source = [
        '<content>',
        '',
        'Story one.',
        '',
        'Story two.',
        '',
        '</content>',
        '',
        '<div class="status-card">',
        '',
        'Status text is not story.',
        '',
        '</div>',
    ].join('\n');
    const result = insertImgGenParagraphs(source, [{
        afterParagraph: 1,
        prompt: 'inline image',
    }]);

    assert.ok(result.text.indexOf('Story one.') < result.text.indexOf('[IMG_GEN]'));
    assert.ok(result.text.indexOf('[IMG_GEN]') < result.text.indexOf('Story two.'));
    assert.ok(result.text.indexOf('[/IMG_GEN]') < result.text.indexOf('</content>'));
});

test('P1-05 preserves negative prompts and per-block overrides', () => {
    const result = insertImgGenParagraphs('Only paragraph.', [{
        afterParagraph: 1,
        prompt: 'positive tags',
        negativePrompt: 'bad anatomy',
        overrides: {
            seed: 42,
            width: 768,
        },
    }]);
    const [block] = parseImgGenBlocks(result.text).blocks;

    assert.equal(block.prompt, 'positive tags');
    assert.equal(block.negativePrompt, 'bad anatomy');
    assert.deepEqual(block.overrides, {
        seed: 42,
        width: 768,
    });
});

test('P1-05 rejects paragraph indexes outside the latest scene', () => {
    assert.throws(
        () => insertImgGenParagraphs('One.\n\nTwo.', [{ afterParagraph: 3, prompt: 'invalid' }]),
        error => error.code === 'IH46_INVALID_PARAGRAPH_INSERTION',
    );
});

test('P2-04D.5a insertion preserves every byte outside the new IMG_GEN block', () => {
    const source = [
        'Story paragraph.',
        '',
        '',
        '',
        '```html',
        '<!DOCTYPE html>',
        '<style>',
        '  .ink-box { color: cyan; }',
        '',
        '    .ink-header { display: flex; }',
        '</style>',
        '```',
        '',
        '<choices>',
        '1|Keep exact whitespace|Dependency Regex',
        '</choices>',
    ].join('\n');
    const result = insertImgGenParagraphs(source, [{
        afterParagraph: 1,
        prompt: 'fixture prompt',
    }]);
    const expected = source.replace(
        'Story paragraph.',
        'Story paragraph.\n\n[IMG_GEN]\nfixture prompt\n[/IMG_GEN]',
    );

    assert.equal(result.text, expected);
    assert.equal(
        result.text.slice(result.text.indexOf('```html')),
        source.slice(source.indexOf('```html')),
    );
});
