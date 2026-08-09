import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CHARACTER_LIBRARY_VERSION,
    buildCardId,
    buildChildCharacterId,
    createCardCharacterLink,
    createDefaultCharacterLibrary,
    createLibraryCharacter,
    createLibraryOutfit,
    createLibraryPose,
    createScenePreset,
} from '../lib/character-library-schema.js';
import { migrateCharacterLibrarySettings } from '../lib/character-library-migration.js';
import { EXT_SETTINGS_KEY } from '../lib/constants.js';
import { createDefaultSettings } from '../lib/schema.js';
import { getSettingsSnapshot, initStore, replaceSettings, updateSettings } from '../lib/store.js';

test('default settings expose additive empty character asset libraries', () => {
    const defaults = createDefaultSettings();

    assert.deepEqual(defaults.characterLibrary, createDefaultCharacterLibrary());
    assert.equal(defaults.characterLibrary.version, CHARACTER_LIBRARY_VERSION);
    assert.deepEqual(defaults.characterLibrary.activeScenePresetByCard, {});
    assert.deepEqual(defaults.characterLibrary.characters, {});
    assert.deepEqual(defaults.characterLibrary.outfits, {});
    assert.deepEqual(defaults.characterLibrary.poses, {});
    assert.deepEqual(defaults.characterLibrary.scenePresets, {});
    assert.deepEqual(defaults.characterLibrary.cardLinks, {});
    assert.deepEqual(defaults.characterProfiles, {});
});

test('card and child character IDs stay stable when a display name changes', () => {
    const avatar = 'folder/aria one.png';
    const cardId = buildCardId(avatar);
    const characterIds = ['aria', 'luna', 'mira'].map(childId => buildChildCharacterId(avatar, childId));
    const characters = Object.fromEntries(characterIds.map((id, index) => [id, createLibraryCharacter({
        id,
        cardId,
        displayName: ['Aria', 'Luna', 'Mira'][index],
    })]));

    assert.equal(cardId, 'card:folder%2Faria%20one.png');
    assert.equal(characterIds[0], 'card:folder%2Faria%20one.png/character:aria');

    const original = createLibraryCharacter({
        id: characterIds[0],
        cardId,
        displayName: 'Aria',
    });
    const renamed = { ...original, displayName: 'Aria mới' };
    const link = createCardCharacterLink({
        avatar,
        characterIds,
        primaryCharacterId: characterIds[0],
    });

    assert.equal(renamed.id, original.id);
    assert.equal(renamed.cardId, original.cardId);
    assert.equal(Object.keys(characters).length, 3);
    assert.deepEqual(link.characterIds, characterIds);
    assert.equal(link.primaryCharacterId, characterIds[0]);
});

test('scene presets reference character, outfit, and pose assets without embedding copies', () => {
    const characterId = buildChildCharacterId('aria.png', 'primary');
    const outfit = createLibraryOutfit({
        id: 'outfit:aria-casual',
        displayName: 'Đồ thường ngày',
        ownerCharacterId: characterId,
    });
    const pose = createLibraryPose({
        id: 'pose:standing',
        displayName: 'Đứng',
        mode: 'single',
    });
    const scene = createScenePreset({
        id: 'scene:aria-casual-standing',
        displayName: 'Aria đứng ngoài phố',
        cardId: buildCardId('aria.png'),
        characterKey: 'aria.png',
        characterBindings: [{
            characterId,
            outfitId: outfit.id,
            poseId: pose.id,
            enabled: true,
        }],
    });

    assert.deepEqual(scene.characterBindings, [{
        characterId,
        outfitId: outfit.id,
        poseId: pose.id,
        enabled: true,
    }]);
    assert.equal('character' in scene.characterBindings[0], false);
    assert.equal('outfit' in scene.characterBindings[0], false);
    assert.equal('pose' in scene.characterBindings[0], false);
    assert.equal(scene.cardId, buildCardId('aria.png'));
    assert.equal(scene.characterKey, 'aria.png');
});

test('legacy profile migration is pure, idempotent, and preserves unknown fields', () => {
    const profileKey = 'character:aria.png';
    const input = {
        schemaVersion: 46,
        characterProfiles: {
            [profileKey]: {
                displayName: 'Aria',
                enabled: true,
                loraBindings: [{ id: 'lora:aria', weight: 0.8, futureBindingField: 'keep' }],
                futureProfileField: { nested: true },
            },
        },
        futureTopLevelField: { keep: true },
    };
    const original = structuredClone(input);

    const first = migrateCharacterLibrarySettings(input);
    const second = migrateCharacterLibrarySettings(first.settings);
    const characterId = buildChildCharacterId('aria.png', 'primary');
    const cardId = buildCardId('aria.png');

    assert.deepEqual(input, original);
    assert.notEqual(first.settings, input);
    assert.deepEqual(first.settings.characterProfiles, input.characterProfiles);
    assert.deepEqual(first.settings.futureTopLevelField, input.futureTopLevelField);
    assert.equal(first.settings.characterLibrary.characters[characterId].id, characterId);
    assert.equal(first.settings.characterLibrary.characters[characterId].displayName, 'Aria');
    assert.deepEqual(first.settings.characterLibrary.characters[characterId].profileRef, {
        type: 'character-profile',
        key: profileKey,
    });
    assert.deepEqual(first.settings.characterLibrary.cardLinks[cardId].characterIds, [characterId]);
    assert.equal(first.settings.characterLibrary.cardLinks[cardId].primaryCharacterId, characterId);
    assert.equal(first.report.addedCharacters, 1);
    assert.equal(first.report.addedCardLinks, 1);
    assert.deepEqual(second.settings, first.settings);
    assert.equal(second.report.addedCharacters, 0);
    assert.equal(second.report.addedCardLinks, 0);
});

test('migration preserves existing library records and future fields', () => {
    const avatar = 'aria.png';
    const characterId = buildChildCharacterId(avatar, 'primary');
    const cardId = buildCardId(avatar);
    const existingCharacter = {
        id: characterId,
        cardId,
        displayName: 'Tên do người dùng sửa',
        futureCharacterField: { keep: true },
    };
    const input = {
        characterProfiles: {
            'character:aria.png': {
                displayName: 'Tên cũ',
                futureProfileField: 'keep',
            },
        },
        characterLibrary: {
            ...createDefaultCharacterLibrary(),
            characters: { [characterId]: existingCharacter },
            futureLibraryField: { keep: true },
        },
    };

    const result = migrateCharacterLibrarySettings(input);

    assert.deepEqual(result.settings.characterLibrary.characters[characterId], existingCharacter);
    assert.deepEqual(result.settings.characterLibrary.futureLibraryField, { keep: true });
    assert.deepEqual(result.settings.characterLibrary.cardLinks[cardId].characterIds, [characterId]);
    assert.equal(result.report.addedCharacters, 0);
    assert.equal(result.report.addedCardLinks, 1);
});

test('store normalization links legacy profiles on init and later updates', () => {
    const context = {
        extensionSettings: {
            [EXT_SETTINGS_KEY]: {
                characterProfiles: {
                    'character:aria.png': {
                        displayName: 'Aria',
                        unknownProfileField: 'keep',
                    },
                },
                unknownTopLevelField: 'keep',
            },
        },
    };

    initStore(context);
    let snapshot = getSettingsSnapshot();
    const ariaId = buildChildCharacterId('aria.png', 'primary');

    assert.ok(snapshot.characterLibrary.characters[ariaId]);
    assert.equal(snapshot.unknownTopLevelField, 'keep');
    assert.equal(snapshot.characterProfiles['character:aria.png'].unknownProfileField, 'keep');

    updateSettings({
        characterProfiles: {
            'character:luna.png': {
                displayName: 'Luna',
                unknownProfileField: { keep: true },
            },
        },
    });
    snapshot = getSettingsSnapshot();
    const lunaId = buildChildCharacterId('luna.png', 'primary');

    assert.ok(snapshot.characterLibrary.characters[lunaId]);
    assert.deepEqual(snapshot.characterProfiles['character:luna.png'].unknownProfileField, { keep: true });
    assert.equal(snapshot.unknownTopLevelField, 'keep');

    const roundTrip = structuredClone(snapshot);
    replaceSettings(roundTrip, { persist: false });
    assert.deepEqual(getSettingsSnapshot(), snapshot);
});
