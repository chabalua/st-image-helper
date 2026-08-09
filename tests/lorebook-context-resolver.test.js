import assert from 'node:assert/strict';
import test from 'node:test';

import {
    LOREBOOK_SKIP_REASON,
    LOREBOOK_SOURCE,
    resolveLorebookContext,
} from '../lib/lorebook-context-resolver.js';
import { createDefaultSettings } from '../lib/schema.js';
import { buildCardId, createScenePreset } from '../lib/character-library-schema.js';

test('P2-02 resolves global, character and profile books once with source diagnostics', async () => {
    const settings = createDefaultSettings();
    settings.lorebooks.global = ['Global Book', 'Shared Book'];
    settings.characterProfiles['character:aria.png'] = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: ['Profile Book', 'SHARED BOOK'],
        futureProfileField: { keep: true },
        loraBindings: [],
    };
    const rawGlobal = {
        entries: {
            1: { uid: 1, constant: true, content: 'Global constant' },
            2: { uid: 2, disable: true, constant: true, content: 'Disabled secret' },
        },
        futureBookField: { keep: true },
    };
    const loaded = [];
    const books = {
        'Global Book': rawGlobal,
        'Shared Book': {
            name: 'Shared Book',
            entries: {
                3: { uid: 3, key: ['dragon'], content: 'Dragon context', order: 20 },
            },
        },
        'Character Book': {
            name: 'Character Book',
            entries: {
                4: {
                    uid: 4,
                    key: ['dragon'],
                    keysecondary: ['moon'],
                    selective: true,
                    selectiveLogic: 0,
                    content: 'Dragon under moon',
                    order: 30,
                },
            },
        },
        'Profile Book': {
            name: 'Profile Book',
            entries: {
                5: { uid: 5, content: 'No trigger' },
            },
        },
    };
    const context = {
        groupId: null,
        characterId: 0,
        characters: [{
            name: 'Aria',
            avatar: 'aria.png',
            data: {
                extensions: {
                    world: 'Shared Book',
                    linked_worlds: ['Character Book'],
                },
            },
        }],
        chat: [
            { is_user: true, mes: 'The dragon rises.' },
            { is_user: false, mes: 'Moonlight fills the scene.' },
        ],
        loadWorldInfo: async name => {
            loaded.push(name);
            return books[name] || null;
        },
    };

    const result = await resolveLorebookContext(context, { settings });

    assert.deepEqual(loaded, ['Global Book', 'Shared Book', 'Character Book', 'Profile Book']);
    assert.deepEqual(result.sourceOrder, [
        LOREBOOK_SOURCE.GLOBAL,
        LOREBOOK_SOURCE.CHARACTER,
        LOREBOOK_SOURCE.PROFILE,
        LOREBOOK_SOURCE.SCENE,
    ]);
    const shared = result.books.find(book => book.bookName === 'Shared Book');
    assert.deepEqual(shared.sources, [
        LOREBOOK_SOURCE.GLOBAL,
        LOREBOOK_SOURCE.CHARACTER,
        LOREBOOK_SOURCE.PROFILE,
    ]);
    assert.deepEqual(
        result.selectedEntries.map(entry => entry.uid),
        [1, 4, 3],
    );
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 2)?.reason,
        LOREBOOK_SKIP_REASON.ENTRY_DISABLED,
    );
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 5)?.reason,
        LOREBOOK_SKIP_REASON.NO_KEYS,
    );
    assert.equal(
        result.skippedBooks.filter(book => book.reason === LOREBOOK_SKIP_REASON.DUPLICATE_SOURCE).length,
        2,
    );
    assert.match(result.contextText, /\[LOREBOOK_CONTEXT\]/);
    assert.equal('name' in rawGlobal, false, 'cached SillyTavern book must not be mutated');
    assert.deepEqual(settings.characterProfiles['character:aria.png'].futureProfileField, { keep: true });
});

test('P2-02 resolves a group message speaker and scans only context through mesId', async () => {
    const settings = createDefaultSettings();
    settings.characterProfiles['character:bob.png'] = {
        displayName: 'Bob',
        enabled: true,
        promptLorebooks: ['Bob Profile'],
        loraBindings: [],
    };
    const context = {
        groupId: 'group-1',
        characters: [{ name: 'Bob', avatar: 'bob.png' }],
        chat: [
            { is_user: true, mes: 'phoenix' },
            { is_user: false, original_avatar: 'bob.png', mes: 'Bob answers.' },
            { is_user: false, original_avatar: 'bob.png', mes: 'This future token must not match comet.' },
        ],
        loadWorldInfo: async name => ({
            name,
            entries: {
                1: { uid: 1, key: ['phoenix'], content: 'Selected for Bob' },
                2: { uid: 2, key: ['comet'], content: 'Must remain skipped' },
            },
        }),
    };

    const result = await resolveLorebookContext(context, {
        settings,
        mesId: 1,
    });

    assert.equal(result.characterKey, 'bob.png');
    assert.deepEqual(result.selectedEntries.map(entry => entry.uid), [1]);
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 2)?.reason,
        LOREBOOK_SKIP_REASON.PRIMARY_MISS,
    );
    assert.equal(result.scanMessageCount, 2);
});

test('P2-02 reports loading failures without discarding healthy books', async () => {
    const settings = createDefaultSettings();
    settings.lorebooks.global = ['Broken Book', 'Healthy Book'];
    const context = {
        characters: [],
        chat: [],
        loadWorldInfo: async name => {
            if (name === 'Broken Book') throw new Error('disk read failed');
            return {
                name,
                entries: {
                    1: { uid: 1, constant: true, content: 'Healthy context' },
                },
            };
        },
    };

    const result = await resolveLorebookContext(context, {
        settings,
        characterKey: null,
    });

    assert.deepEqual(result.books.map(book => book.bookName), ['Healthy Book']);
    assert.equal(result.selectedEntries.length, 1);
    assert.equal(result.skippedBooks[0].reason, LOREBOOK_SKIP_REASON.LOAD_ERROR);
    assert.match(result.warnings[0], /disk read failed/);
});

test('P2-02 never activates disabled or regex entries during read-only diagnostics', async () => {
    const settings = createDefaultSettings();
    settings.lorebooks.global = ['Safety Book'];
    const context = {
        chat: [{ mes: 'unsafe pattern and enabled text' }],
        loadWorldInfo: async name => ({
            name,
            entries: {
                1: { uid: 1, disable: true, constant: true, content: 'Disabled' },
                2: { uid: 2, useRegex: true, key: ['.*'], content: 'Regex' },
                3: { uid: 3, key: ['enabled text'], content: 'Literal match' },
            },
        }),
    };

    const result = await resolveLorebookContext(context, {
        settings,
        characterKey: null,
    });

    assert.deepEqual(result.selectedEntries.map(entry => entry.uid), [3]);
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 1)?.reason,
        LOREBOOK_SKIP_REASON.ENTRY_DISABLED,
    );
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 2)?.reason,
        LOREBOOK_SKIP_REASON.REGEX_UNSUPPORTED,
    );
});

test('G4.1 scene entry overrides change only Image Helper runtime selection', async () => {
    const settings = createDefaultSettings();
    const sourceBook = {
        name: 'Scene Book',
        entries: {
            1: { uid: 1, constant: true, content: 'Normally enabled' },
            2: { uid: 2, disable: true, constant: true, content: 'Explicitly enabled for this scene' },
        },
    };
    settings.lorebooks.global = ['Scene Book'];
    settings.characterLibrary.scenePresets.scene = createScenePreset({
        id: 'scene',
        displayName: 'Cảnh hiện tại',
        cardId: buildCardId('aria.png'),
        characterKey: 'aria.png',
        lorebookSelections: [{
            id: 'world:scene%20book',
            name: 'Scene Book',
            enabled: true,
            entryOverrides: { 1: false, 2: true },
            futureSelection: { keep: true },
        }],
    });
    settings.characterLibrary.activeScenePresetId = 'scene';
    settings.characterLibrary.activeScenePresetByCard[buildCardId('aria.png')] = 'scene';
    const context = {
        characterId: 0,
        characters: [{ avatar: 'aria.png', name: 'Aria' }],
        chat: [],
        loadWorldInfo: async () => sourceBook,
    };

    const result = await resolveLorebookContext(context, { settings, characterKey: 'aria.png' });

    assert.deepEqual(result.selectedEntries.map(entry => entry.uid), [2]);
    assert.equal(result.selectedEntries[0].overridden, true);
    assert.equal(
        result.skippedEntries.find(entry => entry.uid === 1)?.reason,
        LOREBOOK_SKIP_REASON.ENTRY_SELECTION_DISABLED,
    );
    assert.equal(sourceBook.entries[1].disable, undefined);
    assert.equal(sourceBook.entries[2].disable, true, 'SillyTavern source must remain unchanged');
});

test('G4.1 resolves an embedded Character Card lorebook without a standalone file', async () => {
    const settings = createDefaultSettings();
    let loadCalls = 0;
    const context = {
        characterId: 0,
        characters: [{
            avatar: 'aria.png',
            data: {
                character_book: {
                    name: 'Aria embedded',
                    entries: [{ id: 7, constant: true, content: 'Embedded context', enabled: true }],
                },
            },
        }],
        chat: [],
        loadWorldInfo: async () => {
            loadCalls += 1;
            return null;
        },
    };

    const result = await resolveLorebookContext(context, { settings });

    assert.equal(loadCalls, 0);
    assert.deepEqual(result.selectedEntries.map(entry => entry.uid), [7]);
    assert.deepEqual(result.books[0].sources, [LOREBOOK_SOURCE.CHARACTER]);
});
