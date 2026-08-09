import test from 'node:test';
import assert from 'node:assert/strict';

import {
    getLinkedLorebooks,
    getSelectableLorebooks,
} from '../lib/lorebook-adapter.js';

test('loads a Character Card V2 embedded lorebook without standalone World Info', async () => {
    let loadWorldInfoCalls = 0;
    const context = {
        characters: [{
            avatar: 'aria.png',
            name: 'Aria',
            data: {
                character_book: {
                    name: 'Aria embedded',
                    entries: [{
                        id: 7,
                        keys: ['Aria', 'silver hair'],
                        secondary_keys: ['portrait'],
                        content: 'Aria has silver hair.',
                        enabled: true,
                        insertion_order: 250,
                    }],
                },
            },
        }],
        loadWorldInfo: async () => {
            loadWorldInfoCalls += 1;
            return null;
        },
    };

    const books = await getLinkedLorebooks(context, 'aria.png');

    assert.equal(loadWorldInfoCalls, 0);
    assert.equal(books.length, 1);
    assert.equal(books[0].source, 'embedded-character-card');
    assert.equal(books[0].entries[0].uid, 7);
    assert.deepEqual(books[0].entries[0].key, ['Aria', 'silver hair']);
    assert.deepEqual(books[0].entries[0].secondaryKey, ['portrait']);
    assert.equal(books[0].entries[0].order, 250);
});

test('accepts camelCase characterBook compatibility data', async () => {
    const context = {
        characters: [{
            avatar: 'luna.png',
            characterBook: {
                entries: {
                    1: {
                        uid: 1,
                        key: 'Luna',
                        secondaryKeys: ['moon'],
                        content: 'Luna appears.',
                    },
                },
            },
        }],
    };

    const books = await getLinkedLorebooks(context, 'luna.png');

    assert.equal(books.length, 1);
    assert.match(books[0].bookName, /Lorebook nhúng/);
    assert.deepEqual(books[0].entries[0].key, ['Luna']);
    assert.deepEqual(books[0].entries[0].secondaryKey, ['moon']);
});

test('G4.1 picker lists every embedded book without auto-enabling unrelated cards', async () => {
    const host = {
        worldInfo: ['Shared Book', 'Unrelated Book'],
        characters: [
            {
                avatar: 'aria.png',
                data: {
                    extensions: { world: 'Shared Book' },
                    character_book: {
                        name: 'Aria Embedded',
                        entries: [{ id: 1, content: 'Aria only.' }],
                    },
                },
            },
            {
                avatar: 'luna.png',
                data: {
                    character_book: {
                        name: 'Luna Embedded',
                        entries: [{ id: 2, content: 'Luna only.' }],
                    },
                },
            },
        ],
        getWorldInfoNames() {
            return this.worldInfo;
        },
    };

    const options = await getSelectableLorebooks(host, ['aria.png', 'luna.png']);
    const shared = options.find(option => option.name === 'Shared Book');
    const embedded = options.filter(option => option.sourceType === 'embedded-character-card');

    assert.deepEqual(shared.linkedCharacterKeys, ['aria.png']);
    assert.equal(shared.defaultEnabled, false);
    assert.equal(embedded.length, 2);
    assert.ok(embedded.every(option => option.defaultEnabled === false));
});
