import assert from 'node:assert/strict';
import test from 'node:test';

import {
    captureMessageOwnership,
    isMessageOwnershipCurrent,
    requireOwnedMessage,
    StaleMessageOwnershipError,
    targetsCurrentMessageOwnership,
} from '../lib/message-ownership.js';

function makeContext(message) {
    return {
        chat: [message],
        getCurrentChatId: () => 'chat-a',
    };
}

function makeMessage(overrides = {}) {
    return {
        mes: 'original prompt',
        send_date: '2026-07-17T10:00:00.000Z',
        swipe_id: 0,
        swipes: ['original prompt', 'second prompt'],
        swipe_info: [
            { send_date: '2026-07-17T10:00:00.000Z' },
            { send_date: '2026-07-17T10:01:00.000Z' },
        ],
        ...overrides,
    };
}

test('ownership remains current for the captured chat, message, and swipe', () => {
    const context = makeContext(makeMessage());
    const ownership = captureMessageOwnership(context, 0);

    assert.equal(ownership.chatId, 'chat-a');
    assert.equal(ownership.mesId, '0');
    assert.equal(ownership.swipeId, '0');
    assert.equal(isMessageOwnershipCurrent(ownership, context), true);
    assert.equal(requireOwnedMessage(ownership, context), context.chat[0]);
});

test('ownership becomes stale when chat, swipe, text, or message changes', () => {
    const original = makeMessage();
    const context = makeContext(original);
    const ownership = captureMessageOwnership(context, 0);

    context.getCurrentChatId = () => 'chat-b';
    assert.equal(isMessageOwnershipCurrent(ownership, context), false);

    context.getCurrentChatId = () => 'chat-a';
    original.swipe_id = 1;
    original.mes = 'second prompt';
    assert.equal(isMessageOwnershipCurrent(ownership, context), false);

    original.swipe_id = 0;
    original.mes = 'edited prompt';
    assert.equal(isMessageOwnershipCurrent(ownership, context), false);

    context.chat[0] = makeMessage({
        mes: 'original prompt',
        send_date: 'different-message',
        swipe_info: [{ send_date: 'different-message' }],
    });
    assert.equal(isMessageOwnershipCurrent(ownership, context), false);
    assert.throws(
        () => requireOwnedMessage(ownership, context),
        StaleMessageOwnershipError,
    );
});

test('a reloaded object with the same stable message identity remains valid', () => {
    const context = makeContext(makeMessage());
    const ownership = captureMessageOwnership(context, 0);
    context.chat[0] = makeMessage();

    assert.equal(isMessageOwnershipCurrent(ownership, context), true);
});

test('queue ownership stays current without a jobId while a sibling owns the active generation', () => {
    const message = makeMessage({
        mes: '[IMG_GEN]queued sibling[/IMG_GEN]',
        extra: {
            ih46_generation: { jobId: 'active-sibling-job' },
        },
    });
    const context = makeContext(message);
    const ownership = captureMessageOwnership(context, 0);
    const queuedPayload = {
        chatId: ownership.chatId,
        mesId: ownership.mesId,
        swipeId: ownership.swipeId,
        messageKey: ownership.messageKey,
        bindingId: 'queued-block',
    };

    assert.equal(targetsCurrentMessageOwnership(queuedPayload, context), true);
    assert.equal(targetsCurrentMessageOwnership({
        ...queuedPayload,
        swipeId: '1',
    }, context), false);
    assert.equal(targetsCurrentMessageOwnership({
        ...queuedPayload,
        messageKey: 'assistant:different-message',
    }, context), false);
});

test('P1-04 append-only ownership permits later stream tokens but rejects rewritten content', () => {
    const message = makeMessage({ mes: 'Story [IMG_GEN]prompt[/IMG_GEN]' });
    const context = makeContext(message);
    const ownership = captureMessageOwnership(context, 0, {
        sourcePolicy: 'append-only',
    });

    message.mes += '\nLater streaming prose.';
    assert.equal(isMessageOwnershipCurrent(ownership, context), true);

    message.mes = 'Rewritten story [IMG_GEN]prompt[/IMG_GEN]\nLater streaming prose.';
    assert.equal(isMessageOwnershipCurrent(ownership, context), false);
});
