import assert from 'node:assert/strict';
import test from 'node:test';

import {
    findRenderedImgGenRanges,
    stripRenderedImgGenBlocks,
} from '../lib/rendered-img-gen.js';

test('render sanitizer hides complete IMG_GEN blocks and preserves surrounding prose', () => {
    const source = 'Đoạn một.\n\n[IMG_GEN]\nA natural language prompt.\n[/IMG_GEN]\n\nĐoạn hai.';
    assert.equal(stripRenderedImgGenBlocks(source), 'Đoạn một.\n\nĐoạn hai.');
});

test('render sanitizer supports multiple blocks and does not hide incomplete source', () => {
    const complete = '[IMG_GEN]one[/IMG_GEN] x [IMG_GEN]two[/IMG_GEN]';
    assert.equal(findRenderedImgGenRanges(complete).length, 2);
    assert.equal(stripRenderedImgGenBlocks('[IMG_GEN]unfinished'), '[IMG_GEN]unfinished');
});
