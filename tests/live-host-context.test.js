import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { refreshHostContextSnapshot } from '../lib/live-host-context.js';
import { processReceivedMessage } from '../lib/message-received-handler.js';

const indexUrl = new URL('../index.js', import.meta.url);

test('refreshes dynamic SillyTavern card state without breaking injected context references', () => {
    const initial = {
        characterId: undefined,
        chatId: undefined,
        characters: [],
        extensionField: { preserved: true },
    };
    const currentCharacters = [{ name: 'Phệ âm thao thể', avatar: 'phe-am-thao-the.png' }];

    const refreshed = refreshHostContextSnapshot(initial, () => ({
        characterId: 0,
        chatId: 'Phệ âm thao thể - 2026-07-26',
        characters: currentCharacters,
    }));

    assert.strictEqual(refreshed, initial);
    assert.equal(initial.characterId, 0);
    assert.equal(initial.chatId, 'Phệ âm thao thể - 2026-07-26');
    assert.strictEqual(initial.characters, currentCharacters);
    assert.deepEqual(initial.extensionField, { preserved: true });
});

test('keeps the last usable context if SillyTavern temporarily returns no snapshot', () => {
    const initial = { characterId: 3 };

    assert.strictEqual(refreshHostContextSnapshot(initial, () => null), initial);
    assert.strictEqual(refreshHostContextSnapshot(initial, null), initial);
});

test('MESSAGE_RECEIVED refreshes a replaced chat before queueing an appended /sendas message', async () => {
    const initialMessage = { mes: 'Existing message', send_date: 'old' };
    const receivedMessage = {
        mes: '[IMG_GEN]new live message[/IMG_GEN]',
        send_date: 'new',
    };
    const context = {
        chatId: 'chat-a',
        chat: [initialMessage],
        getCurrentChatId: () => 'chat-a',
    };
    const order = [];
    let queuedMessage = null;

    const result = await processReceivedMessage(1, {
        refreshContext: () => {
            order.push('refresh');
            refreshHostContextSnapshot(context, () => ({
                chatId: 'chat-a',
                chat: [initialMessage, receivedMessage],
                getCurrentChatId: () => 'chat-a',
            }));
        },
        readSettings: () => {
            order.push('settings');
            return { automation: { enabled: true } };
        },
        queueBlocks: (mesId) => {
            order.push('queue');
            queuedMessage = context.chat[String(mesId)];
            return {
                queuedCount: 1,
                blockCount: 1,
                pendingBlock: null,
                diagnostics: [],
            };
        },
        processInsertions: async () => {},
        logger: { warn() {}, debug() {}, log() {} },
    });

    assert.deepEqual(order, ['refresh', 'settings', 'queue']);
    assert.strictEqual(queuedMessage, receivedMessage);
    assert.equal(result.handled, true);
    assert.equal(result.queuedCount, 1);
});

test('MESSAGE_RECEIVED refreshes context but does not queue while automation is disabled', async () => {
    const order = [];
    const result = await processReceivedMessage(3, {
        refreshContext: () => order.push('refresh'),
        readSettings: () => {
            order.push('settings');
            return { automation: { enabled: false } };
        },
        queueBlocks: () => order.push('queue'),
        processInsertions: async () => {},
    });

    assert.deepEqual(order, ['refresh', 'settings']);
    assert.deepEqual(result, { handled: false, reason: 'automation-disabled' });
});

test('entrypoint refreshes context on chat/card events and immediately before opening settings', async () => {
    const source = await readFile(indexUrl, 'utf8');

    assert.match(source, /const onCharChanged = \(\) => \{\s*refreshHostContext\(\);/s);
    assert.match(source, /const onChatChanged = \(\) => \{\s*refreshHostContext\(\);/s);
    assert.match(source, /const onMessageReceived = async \(mesId\) => processReceivedMessage\(mesId,/s);
    assert.match(source, /refreshContext:\s*refreshHostContext/);
    assert.match(source, /const liveContext = refreshHostContext\(\);\s*await createSettingsUI\(liveContext,/s);
});

test('streaming and message mutations refresh replaced host collections before ownership work', async () => {
    const source = await readFile(indexUrl, 'utf8');

    assert.match(
        source,
        /const onGenerationStarted = \(type\) => \{\s*refreshHostContext\(\);/s,
    );
    assert.match(
        source,
        /const onStreamTokenReceived = \(text\) => \{\s*refreshHostContext\(\);\s*ingestStreamingSnapshot\(text\);/s,
    );
    assert.match(
        source,
        /const onMessageSwiped = \(mesId\) => \{\s*refreshHostContext\(\);[\s\S]*invalidateOwnedJobsForMessage\(mesId,/s,
    );
    assert.match(
        source,
        /const onMessageUpdated = \(mesId\) => \{\s*refreshHostContext\(\);[\s\S]*invalidateOwnedJobsForMessage\(mesId,/s,
    );
    assert.match(
        source,
        /const onSwipeDeleted = \(data\) => \{\s*refreshHostContext\(\);[\s\S]*invalidateOwnedJobsForMessage\(data\?\.messageId,/s,
    );
    assert.match(
        source,
        /const onMessageDeleted = \(\) => \{\s*refreshHostContext\(\);[\s\S]*cancelAllOwnedJobs\('Message deleted'\);/s,
    );
});
