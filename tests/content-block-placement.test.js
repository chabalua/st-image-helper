import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { parseImgGenBlocks } from '../lib/img-gen-parser.js';
import { resolveImgGenContentPlacement } from '../lib/content-block-placement.js';

const tags = { startTag: '[IMG_GEN]', endTag: '[/IMG_GEN]' };

test('P2-04D.5b direct IMG_GEN blocks inherit their position inside content', () => {
    const source = [
        '<UpdateVariable>hidden state</UpdateVariable>',
        '',
        '<content>',
        '',
        'Đoạn một của chính văn.',
        '',
        '[IMG_GEN]',
        'first image prompt',
        '[/IMG_GEN]',
        '',
        'Đoạn hai của chính văn.',
        '',
        '<span style="color: gold">Suy nghĩ được nhấn mạnh.</span>',
        '',
        '[IMG_GEN]',
        'second image prompt',
        '[/IMG_GEN]',
        '',
        'Đoạn ba của chính văn.',
        '',
        '</content>',
        '',
        '<meow_FM>summary</meow_FM>',
    ].join('\n');
    const blocks = parseImgGenBlocks(source, tags).blocks;

    assert.deepEqual(resolveImgGenContentPlacement(source, blocks[0].blockId, tags), {
        placementScope: 'content',
        placementReason: 'inside-content',
        afterParagraph: 1,
        anchorText: 'Đoạn một của chính văn.',
    });
    assert.deepEqual(resolveImgGenContentPlacement(source, blocks[1].blockId, tags), {
        placementScope: 'content',
        placementReason: 'inside-content',
        afterParagraph: 3,
        anchorText: 'Suy nghĩ được nhấn mạnh.',
    });
});

test('P2-04D.5b a block immediately after content is visually anchored to content end', () => {
    const source = '<content>\n\nĐoạn cuối.\n\n</content>\n\n[IMG_GEN]\nprompt\n[/IMG_GEN]\n\n<meow_FM>x</meow_FM>';
    const block = parseImgGenBlocks(source, tags).blocks[0];

    assert.deepEqual(resolveImgGenContentPlacement(source, block.blockId, tags), {
        placementScope: 'content',
        placementReason: 'adjacent-after-content',
        afterParagraph: 1,
        anchorText: 'Đoạn cuối.',
    });
});

test('P2-04D.5b content placement stays opt-in for responses without content tags', () => {
    const source = 'Story.\n\n[IMG_GEN]\nprompt\n[/IMG_GEN]';
    const block = parseImgGenBlocks(source, tags).blocks[0];
    assert.equal(resolveImgGenContentPlacement(source, block.blockId, tags), null);
});

test('P2-04D.5b panel binder prefers content and source anchor text', async () => {
    const source = await readFile(new URL('../ui/components/inline-image-panel.js', import.meta.url), 'utf8');
    assert.match(source, /resolveImgGenContentPlacement/);
    assert.match(source, /placementScope/);
    assert.match(source, /anchorText/);
    assert.match(source, /querySelector\('content'\)/);
    assert.match(source, /findRenderedParagraphAnchor/);
    assert.match(source, /resolveDirectChild/);
    assert.match(source, /findLastNarrativeChild/);
    assert.match(source, /distributeCollapsedTrailingInsertions/);
    assert.match(source, /findStoryParagraphSpans\(message\?\.mes\)/);
    assert.match(source, /child\.matches\?\.\(narrativeSelector\)/);
    assert.match(source, /data-ih46-after-paragraph/);
    assert.match(source, /insertBefore\(wrapper, referenceNode\)/);
});
