import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    clearGenerationImages,
    moveGalleryIndex,
    normalizeGalleryIndex,
    removeGenerationImageAt,
    setGenerationActiveImageIndex,
} from '../lib/inline-gallery-state.js';
import { InlinePanel } from '../ui/inline-panel.js';

test('P2-04D.3 normalizes and moves the active gallery index without wrapping', () => {
    assert.equal(normalizeGalleryIndex(undefined, 5), 0);
    assert.equal(normalizeGalleryIndex(8, 5), 4);
    assert.equal(normalizeGalleryIndex(-3, 5), 0);
    assert.equal(normalizeGalleryIndex(2, 0), 0);
    assert.equal(moveGalleryIndex(2, 5, 1), 3);
    assert.equal(moveGalleryIndex(4, 5, 1), 4);
    assert.equal(moveGalleryIndex(0, 5, -1), 0);
});

test('P2-04D.3 persisted gallery index round-trips with safe reload fallback', () => {
    const source = {
        bindingId: 'block-a',
        media: [{ url: 'a.png' }, { url: 'b.png' }],
        activeImageIndex: 0,
        unknown: { keep: true },
    };
    const selected = setGenerationActiveImageIndex(source, 1);
    const reloadedWithStaleIndex = setGenerationActiveImageIndex(selected, 99);

    assert.equal(selected.activeImageIndex, 1);
    assert.equal(reloadedWithStaleIndex.activeImageIndex, 1);
    assert.deepEqual(reloadedWithStaleIndex.unknown, { keep: true });
    assert.equal(source.activeImageIndex, 0);
});

test('P2-04D.3 touch gesture changes image only for a deliberate horizontal swipe', () => {
    const movements = [];
    const harness = {
        touchStart: null,
        moveActiveImage: (delta, options) => movements.push({ delta, options }),
    };

    InlinePanel.prototype.handleTouchStart.call(harness, {
        touches: [{ clientX: 240, clientY: 100 }],
    });
    InlinePanel.prototype.handleTouchEnd.call(harness, {
        changedTouches: [{ clientX: 150, clientY: 105 }],
    });
    InlinePanel.prototype.handleTouchStart.call(harness, {
        touches: [{ clientX: 240, clientY: 100 }],
    });
    InlinePanel.prototype.handleTouchEnd.call(harness, {
        changedTouches: [{ clientX: 230, clientY: 180 }],
    });

    assert.deepEqual(movements, [{ delta: 1, options: { focusGallery: true } }]);
});

test('P2-04D.3 removes only the active media and preserves unknown binding fields', () => {
    const source = {
        bindingId: 'block-a',
        jobId: 'job-a',
        state: 'ready',
        activeImageIndex: 2,
        media: [
            { id: 'a', url: 'a.png', storage: 'sillytavern' },
            { id: 'b', url: 'b.png', storage: 'sillytavern' },
            { id: 'c', url: 'c.png', storage: 'sillytavern' },
        ],
        images: ['legacy-should-not-return.png'],
        unknown: { keep: true },
    };

    const result = removeGenerationImageAt(source, 1);

    assert.deepEqual(result.removedMedia, [{ id: 'b', url: 'b.png', storage: 'sillytavern' }]);
    assert.deepEqual(result.generation.media.map(item => item.id), ['a', 'c']);
    assert.equal(result.generation.activeImageIndex, 1);
    assert.equal('images' in result.generation, false);
    assert.deepEqual(result.generation.unknown, { keep: true });
    assert.notEqual(result.generation, source);
});

test('P2-04D.3 clearing the gallery keeps the block but resets generated-image state', () => {
    const result = clearGenerationImages({
        bindingId: 'block-a',
        jobId: 'job-a',
        state: 'ready',
        activeImageIndex: 1,
        images: ['a.png', 'b.png'],
        error: 'old',
        unknown: 'keep',
    });

    assert.deepEqual(result.removedMedia, []);
    assert.equal(result.generation.state, 'idle');
    assert.equal(result.generation.activeImageIndex, 0);
    assert.equal('images' in result.generation, false);
    assert.equal('media' in result.generation, false);
    assert.equal('jobId' in result.generation, false);
    assert.equal('error' in result.generation, false);
    assert.equal(result.generation.unknown, 'keep');
});

test('P2-04D.3 UI contract includes one-image gallery, collapsed prompt, viewer, and explicit deletion', async () => {
    const [panelSource, panelBindingSource, cssSource] = await Promise.all([
        readFile(new URL('../ui/inline-panel.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/components/inline-image-panel.js', import.meta.url), 'utf8'),
        readFile(new URL('../style.css', import.meta.url), 'utf8'),
    ]);

    assert.match(panelSource, /ih46-main-image-btn/);
    assert.match(panelSource, /ih46-gallery-strip/);
    assert.match(panelSource, /this\.galleryStage = openBtn/);
    assert.match(panelSource, /openBtn\.addEventListener\('keydown', event => this\.handleGalleryKeydown\(event\)\)/);
    assert.match(panelSource, /touchstart/);
    assert.match(panelSource, /ArrowLeft/);
    assert.match(panelSource, /Xóa ảnh hiện tại/);
    assert.match(panelSource, /Xóa tất cả ảnh/);
    assert.match(panelSource, /role:\s*'dialog'/);
    assert.match(panelSource, /aria-modal/);
    assert.match(panelSource, /className:\s*'ih46-lightbox',[\s\S]{0,120}'data-ih46'/);
    assert.match(panelSource, /Escape/);
    assert.match(panelSource, /el\('details'/);
    assert.doesNotMatch(panelSource, /button\('Xóa ảnh'/);
    assert.match(panelBindingSource, /images:\s*getGenerationImageUrls\(generation\)/);
    assert.match(panelBindingSource, /initialActiveIndex:\s*generation\.activeImageIndex/);
    assert.match(cssSource, /\.ih46-lightbox\s*\{[^}]*position:\s*fixed/s);
    assert.match(cssSource, /body\.ih46-lightbox-open\s*\{[^}]*overflow:\s*hidden/s);
});
