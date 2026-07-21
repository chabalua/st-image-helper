import assert from 'node:assert/strict';
import test from 'node:test';

import { targetsCurrentGeneration } from '../lib/generation-events.js';

test('P1-05 accepts an event owned by any sibling generation binding', () => {
    const context = {
        getCurrentChatId: () => 'chat-current',
        chat: [{
            swipe_id: 0,
            extra: {
                ih46_generation: {
                    jobId: 'job-latest',
                },
                ih46_generations: [
                    { jobId: 'job-first', blockId: 'block-a' },
                    { jobId: 'job-latest', blockId: 'block-b' },
                ],
            },
        }],
    };

    assert.equal(targetsCurrentGeneration({
        jobId: 'job-first',
        mesId: '0',
        chatId: 'chat-current',
        swipeId: '0',
    }, context), true);
});
