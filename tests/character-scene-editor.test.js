import assert from 'node:assert/strict';
import test from 'node:test';

import {
    activateScenePreset,
    buildLorebookEntryCharacterId,
    buildSceneWorkspace,
    createLocalScenePreset,
    deleteScenePreset,
    getSceneLorebookSelection,
    patchSceneCharacterBinding,
    patchSceneLorebookEntries,
    patchSceneLorebookEntry,
    patchSceneLorebookSelection,
    removeSceneCharacterBinding,
    saveScenePreset,
    upsertLorebookEntryCharacter,
} from '../lib/character-scene-editor.js';
import {
    createCardCharacterLink,
    createDefaultCharacterLibrary,
    createLibraryCharacter,
    createScenePreset,
} from '../lib/character-library-schema.js';
import { resolveSceneCharacters } from '../lib/scene-character-resolver.js';

function fixture() {
    const library = createDefaultCharacterLibrary();
    library.characters.aria = createLibraryCharacter({
        id: 'aria',
        displayName: 'Aria',
        cardId: 'card:aria.png',
        profileRef: { type: 'character-profile', key: 'character:aria.png' },
    });
    library.cardLinks['card:aria.png'] = createCardCharacterLink({
        avatar: 'aria.png',
        characterIds: ['aria'],
        primaryCharacterId: 'aria',
    });
    library.characters.luna = createLibraryCharacter({
        id: 'luna',
        displayName: 'Luna',
        cardId: 'card:aria.png',
        source: { type: 'st-chatu8', raw: { future: true } },
    });
    library.scenePresets.scene = createScenePreset({
        id: 'scene',
        displayName: 'Cảnh chính',
        cardId: 'card:aria.png',
        characterKey: 'aria.png',
        characterBindings: [{
            characterId: 'luna',
            enabled: false,
            outfitId: 'dress',
            futureBinding: { kept: true },
        }],
        excludedCharacterIds: ['luna'],
        futureScene: { kept: true },
    });
    library.activeScenePresetId = 'scene';
    library.activeScenePresetByCard['card:aria.png'] = 'scene';
    return { characterLibrary: library, characterProfiles: {} };
}

test('G4 workspace keeps preset order and appends detected characters once', () => {
    const settings = fixture();
    const workspace = buildSceneWorkspace(settings, [{
        characterId: 'aria',
        characterKey: 'aria.png',
        profileKey: 'character:aria.png',
        displayName: 'Aria',
        reason: 'message-owner',
        cardId: 'card:aria.png',
    }], { cardId: 'card:aria.png', characterKey: 'aria.png' });

    assert.deepEqual(workspace.rows.map(row => row.characterId), ['luna', 'aria']);
    assert.equal(workspace.rows[0].enabled, false);
    assert.equal(workspace.rows[0].outfitId, null, 'G4.2 does not hard-assign outfit in the scene table');
    assert.equal(workspace.rows[1].enabled, true);
});

test('G4 one-click exclusion survives auto-detection and can be reversed', () => {
    const settings = fixture();
    let scene = patchSceneCharacterBinding(
        settings.characterLibrary.scenePresets.scene,
        'aria',
        { enabled: false },
    );
    settings.characterLibrary.scenePresets.scene = scene;

    const context = {
        characterId: 0,
        characters: [{ avatar: 'aria.png', name: 'Aria' }],
        chat: [{ mes: 'Aria enters the room.' }],
    };
    assert.deepEqual(resolveSceneCharacters(context, 0, { settings }), []);

    scene = patchSceneCharacterBinding(scene, 'aria', { enabled: true });
    settings.characterLibrary.scenePresets.scene = scene;
    assert.deepEqual(
        resolveSceneCharacters(context, 0, { settings }).map(item => item.characterId),
        ['aria'],
    );
});

test('G4 binding edits preserve unknown data and store only asset references', () => {
    const scene = fixture().characterLibrary.scenePresets.scene;
    const next = patchSceneCharacterBinding(scene, 'luna', {
        enabled: true,
        outfitId: 'outfit-2',
        poseId: 'pose-2',
    });

    assert.deepEqual(next.futureScene, { kept: true });
    assert.deepEqual(next.characterBindings[0].futureBinding, { kept: true });
    assert.equal(next.characterBindings[0].outfitId, 'outfit-2');
    assert.equal(next.characterBindings[0].poseId, 'pose-2');
    assert.equal('outfit' in next.characterBindings[0], false);
    assert.deepEqual(next.excludedCharacterIds, []);
});

test('G4 creates, activates and deletes a scene without mutating the library', () => {
    const original = fixture().characterLibrary;
    const scene = createLocalScenePreset(original, [{
        characterId: 'aria',
        enabled: true,
        outfitId: null,
        poseId: null,
    }], { now: 1234, cardId: 'card:aria.png', characterKey: 'aria.png' });
    const saved = saveScenePreset(original, scene);

    assert.notEqual(saved, original);
    assert.equal(original.scenePresets[scene.id], undefined);
    assert.equal(saved.activeScenePresetId, scene.id);
    assert.equal(saved.activeScenePresetByCard['card:aria.png'], scene.id);
    assert.deepEqual(saved.scenePresets[scene.id].characterBindings, [{
        characterId: 'aria',
        enabled: true,
    }]);

    const inactive = activateScenePreset(saved, 'missing', 'card:aria.png');
    assert.equal(inactive.activeScenePresetId, null);
    assert.equal(inactive.activeScenePresetByCard['card:aria.png'], undefined);
    const deleted = deleteScenePreset(saved, scene.id);
    assert.equal(deleted.scenePresets[scene.id], undefined);
    assert.ok(deleted.scenePresets.scene);
});

test('G4.2 embedded entry becomes a stable card-owned character and removal keeps its data', () => {
    const original = createDefaultCharacterLibrary();
    const entry = {
        uid: 17,
        comment: 'Sở Thanh Nguyệt (Chi tiết)',
        key: ['Sở Thanh Nguyệt'],
        content: 'silver hair, calm eyes, elegant cultivator',
    };
    const first = upsertLorebookEntryCharacter(original, {
        avatar: 'phe-am-thao-the.png',
        bookId: 'phe-am-book',
        bookName: 'Phệ Âm Thao thể',
        entry,
    });
    const expectedId = buildLorebookEntryCharacterId('phe-am-thao-the.png', 'phe-am-book', 17);
    const scene = createLocalScenePreset(first.library, [], {
        id: 'scene:phe-am',
        cardId: first.cardId,
        characterKey: 'phe-am-thao-the.png',
    });
    const selected = patchSceneCharacterBinding(scene, first.characterId, { enabled: true });
    first.library.characters[expectedId].loraBindings = [{ id: 'lora:so-thanh-nguyet', enabled: true }];
    const removed = removeSceneCharacterBinding(selected, expectedId);

    assert.equal(first.characterId, expectedId);
    assert.equal(first.library.characters[expectedId].cardId, first.cardId);
    assert.equal(first.library.characters[expectedId].positivePrompt, entry.content);
    assert.equal(first.library.characters[expectedId].source.type, 'embedded-lorebook-entry');
    assert.ok(first.library.cardLinks[first.cardId].characterIds.includes(expectedId));
    assert.equal(removed.characterBindings.length, 0);
    assert.deepEqual(first.library.characters[expectedId].loraBindings, [{ id: 'lora:so-thanh-nguyet', enabled: true }]);
    assert.deepEqual(original, createDefaultCharacterLibrary(), 'input library must stay immutable');
});

test('G4.2 workspace never mixes scene rows from another card', () => {
    const settings = fixture();
    settings.characterLibrary.characters.other = createLibraryCharacter({
        id: 'other',
        cardId: 'card:other.png',
        displayName: 'Other',
    });
    settings.characterLibrary.scenePresets.other = createScenePreset({
        id: 'other-scene',
        cardId: 'card:other.png',
        characterKey: 'other.png',
        characterBindings: [{ characterId: 'other', enabled: true }],
    });
    settings.characterLibrary.activeScenePresetByCard['card:other.png'] = 'other-scene';

    const workspace = buildSceneWorkspace(settings, [], {
        cardId: 'card:aria.png',
        characterKey: 'aria.png',
    });

    assert.deepEqual(workspace.rows.map(row => row.characterId), ['luna']);
    assert.deepEqual(workspace.scenePresets.map(scene => scene.id), ['scene']);
});

test('G4.1 scene Lorebook selection preserves unknown fields and entry overrides', () => {
    const original = createScenePreset({
        id: 'scene-lorebook',
        displayName: 'Cảnh Lorebook',
        futureSceneField: { keep: true },
        lorebookSelections: [{
            id: 'world:aria-lore',
            name: 'Aria Lore',
            enabled: true,
            entryOverrides: { 1: true },
            futureSelectionField: { keep: true },
        }],
    });
    const option = {
        id: 'world:aria-lore',
        name: 'Aria Lore',
        bookId: 'Aria Lore',
        sourceType: 'world-info',
    };
    let next = patchSceneLorebookSelection(original, option, { enabled: false });
    next = patchSceneLorebookEntry(next, option, 2, true);
    next = patchSceneLorebookEntries(next, option, [1, 2], false);

    const selection = getSceneLorebookSelection(next, option);
    assert.deepEqual(next.futureSceneField, { keep: true });
    assert.deepEqual(selection.futureSelectionField, { keep: true });
    assert.equal(selection.enabled, true, 'editing an entry explicitly enables the selected book');
    assert.deepEqual(selection.entryOverrides, { 1: false, 2: false });
    assert.equal(original.lorebookSelections[0].enabled, true, 'input scene must stay immutable');
    assert.deepEqual(original.lorebookSelections[0].entryOverrides, { 1: true });
});
