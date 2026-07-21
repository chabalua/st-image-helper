import assert from 'node:assert/strict';
import test from 'node:test';

import { StreamingImgGenDetector } from '../lib/streaming-img-gen-detector.js';

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

test('P1-04 detects a complete block when both tags are split across cumulative stream snapshots', async () => {
    const emissions = [];
    const detector = new StreamingImgGenDetector({
        getDebounceMs: () => 5,
        onBlocksReady: payload => emissions.push(payload),
    });

    detector.ingest({ sessionId: 'gen-1', sourceText: 'Story\n[IMG_' });
    detector.ingest({ sessionId: 'gen-1', sourceText: 'Story\n[IMG_GEN]portrait, rim light[/IMG_' });
    detector.ingest({ sessionId: 'gen-1', sourceText: 'Story\n[IMG_GEN]portrait, rim light[/IMG_GEN]' });
    await wait(15);

    assert.equal(emissions.length, 1);
    assert.equal(emissions[0].blocks.length, 1);
    assert.equal(emissions[0].blocks[0].prompt, 'portrait, rim light');
    assert.equal(emissions[0].pendingBlock, null);
    detector.dispose();
});

test('P1-04 does not enqueue the same completed block again on later stream tokens', async () => {
    const emissions = [];
    const detector = new StreamingImgGenDetector({
        getDebounceMs: () => 5,
        onBlocksReady: payload => emissions.push(payload),
    });
    const block = '[IMG_GEN]1girl, garden[/IMG_GEN]';

    detector.ingest({ sessionId: 'gen-1', sourceText: block });
    await wait(10);
    detector.ingest({ sessionId: 'gen-1', sourceText: `${block}\nLater prose.` });
    detector.ingest({ sessionId: 'gen-1', sourceText: `${block}\nLater prose. More text.` });
    await wait(10);

    assert.equal(emissions.length, 1);
    detector.dispose();
});

test('P1-04 emits multiple completed blocks once and preserves source order', async () => {
    const prompts = [];
    const detector = new StreamingImgGenDetector({
        getDebounceMs: () => 5,
        onBlocksReady: payload => prompts.push(...payload.blocks.map(block => block.prompt)),
    });
    const first = '[IMG_GEN]first prompt[/IMG_GEN]';
    const second = '[IMG_GEN]second prompt[/IMG_GEN]';

    detector.ingest({ sessionId: 'gen-1', sourceText: first });
    detector.ingest({ sessionId: 'gen-1', sourceText: `${first}\n${second}` });
    await wait(15);
    detector.ingest({ sessionId: 'gen-1', sourceText: `${first}\n${second}\nDone.` });
    await wait(10);

    assert.deepEqual(prompts, ['first prompt', 'second prompt']);
    detector.dispose();
});

test('P1-04 keeps incomplete and no_gen blocks out of the ready callback', async () => {
    const emissions = [];
    const detector = new StreamingImgGenDetector({
        getDebounceMs: () => 5,
        onBlocksReady: payload => emissions.push(payload),
    });

    detector.ingest({ sessionId: 'gen-1', sourceText: '[IMG_GEN]still streaming' });
    detector.ingest({
        sessionId: 'gen-1',
        sourceText: '[IMG_GEN][no_gen]\nmanual only[/IMG_GEN]',
    });
    await wait(15);

    assert.equal(emissions.length, 0);
    detector.dispose();
});

test('P1-04 reset cancels a pending debounce and starts a clean generation session', async () => {
    const emissions = [];
    const detector = new StreamingImgGenDetector({
        getDebounceMs: () => 20,
        onBlocksReady: payload => emissions.push(payload),
    });

    detector.ingest({
        sessionId: 'gen-old',
        sourceText: '[IMG_GEN]old prompt[/IMG_GEN]',
    });
    detector.reset('gen-old');
    await wait(30);
    assert.equal(emissions.length, 0);

    detector.ingest({
        sessionId: 'gen-new',
        sourceText: '[IMG_GEN]new prompt[/IMG_GEN]',
    });
    await wait(30);
    assert.equal(emissions.length, 1);
    assert.equal(emissions[0].blocks[0].prompt, 'new prompt');
    detector.dispose();
});

test('P2-04 default browser timers keep the global receiver', async () => {
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    let scheduled = null;
    let emitted = 0;

    globalThis.setTimeout = function (callback) {
        assert.equal(this, globalThis);
        scheduled = callback;
        return 77;
    };
    globalThis.clearTimeout = function () {
        assert.equal(this, globalThis);
    };

    try {
        const detector = new StreamingImgGenDetector({
            getDebounceMs: () => 0,
            onBlocksReady: payload => {
                emitted += payload.blocks.length;
            },
        });
        detector.ingest({
            sessionId: 'browser-timer',
            sourceText: '[IMG_GEN]safe fixture prompt[/IMG_GEN]',
        });
        assert.equal(typeof scheduled, 'function');
        scheduled();
        await Promise.resolve();
        assert.equal(emitted, 1);
        detector.dispose();
    } finally {
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
    }
});
