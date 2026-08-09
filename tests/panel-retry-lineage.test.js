import assert from 'node:assert/strict';
import test from 'node:test';

import { createPanelCoordinator } from '../lib/panel-coordinator.js';
import { parseImgGenBlocks } from '../lib/img-gen-parser.js';

function makeFixture(jobId) {
    const mes = [
        '[IMG_GEN]',
        'steps=4',
        'adult woman reading in a quiet library',
        '[/IMG_GEN]',
    ].join('\n');
    const [block] = parseImgGenBlocks(mes).blocks;
    const generation = {
        bindingId: block.blockId,
        blockId: block.blockId,
        state: jobId ? 'ready' : 'idle',
        ...(jobId ? { jobId } : {}),
    };
    return {
        block,
        context: {
            chat: [{
                mes,
                send_date: '2026-07-29T20:00:00.000Z',
                swipe_id: 0,
                extra: { ih46_generations: [generation] },
            }],
            getCurrentChatId: () => 'chat-a',
        },
    };
}

test('panel retry forwards the previous job id into the unified generation queue', async () => {
    const { block, context } = makeFixture('job-previous');
    const calls = [];
    const coordinator = createPanelCoordinator({
        context,
        getSettings: () => ({ automation: {} }),
        queueMessageBlocks: (...args) => {
            calls.push(args);
            return { queuedCount: 1 };
        },
    });

    await coordinator.handlePanelGenerate({ mesId: '0', bindingId: block.blockId });

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '0');
    assert.deepEqual(calls[0][1], {
        expectedBlockIds: [block.blockId],
        force: true,
        retryOfJobId: 'job-previous',
    });
});

test('first manual generation has no retry lineage', async () => {
    const { block, context } = makeFixture(null);
    const calls = [];
    const coordinator = createPanelCoordinator({
        context,
        getSettings: () => ({ automation: {} }),
        queueMessageBlocks: (...args) => {
            calls.push(args);
            return { queuedCount: 1 };
        },
    });

    await coordinator.handlePanelGenerate({ mesId: '0', bindingId: block.blockId });

    assert.equal(calls[0][1].retryOfJobId, null);
});
