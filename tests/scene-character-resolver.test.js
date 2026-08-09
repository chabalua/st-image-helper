import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveSceneCharacterProfile, resolveSceneCharacters } from '../lib/scene-character-resolver.js';
import {
    buildCardId,
    createDefaultCharacterLibrary,
    createLibraryCharacter,
    createScenePreset,
} from '../lib/character-library-schema.js';

test('keeps the message owner and adds other characters explicitly mentioned in the scene', () => {
    const context = {
        characterId: 0,
        characters: [
            { avatar: 'aria.png', name: 'Aria' },
            { avatar: 'luna.png', name: 'Luna' },
            { avatar: 'mira.png', name: 'Mira' },
        ],
        chat: [{ mes: 'Aria turns toward Luna while the room grows quiet.' }],
    };

    const result = resolveSceneCharacters(context, 0);

    assert.deepEqual(result.map(item => item.characterKey), ['aria.png', 'luna.png']);
    assert.equal(result[0].reason, 'message-owner');
    assert.equal(result[1].reason, 'mentioned-in-scene');
});

test('uses profile aliases and manual selection without duplicating a character', () => {
    const context = {
        characterId: 0,
        characters: [
            { avatar: 'aria.png', name: 'Aria' },
            { avatar: 'luna.png', name: 'Luna' },
        ],
        chat: [{ mes: 'The Moon Princess joins Aria.' }],
    };
    const settings = {
        characterProfiles: {
            'character:luna.png': {
                displayName: 'Luna',
                aliases: ['Moon Princess'],
            },
        },
    };

    const result = resolveSceneCharacters(context, 0, {
        settings,
        manualCharacterKeys: ['luna.png'],
    });

    assert.deepEqual(result.map(item => item.characterKey), ['aria.png', 'luna.png']);
});

test('G4.2 card-scoped scene resolves only checked embedded characters with their own LoRA profile', () => {
    const cardId = buildCardId('aria.png');
    const library = createDefaultCharacterLibrary();
    library.characters.selected = createLibraryCharacter({
        id: 'selected',
        cardId,
        displayName: 'Sở Thanh Nguyệt',
        aliases: ['Thanh Nguyệt'],
        positivePrompt: 'silver hair, blue eyes',
        loraBindings: [{ id: 'lora:thanh-nguyet', loraName: 'thanh-nguyet.safetensors', enabled: true }],
        source: { type: 'embedded-lorebook-entry' },
    });
    library.characters.unselected = createLibraryCharacter({
        id: 'unselected',
        cardId,
        displayName: 'Sở Ánh Tuyết',
        aliases: ['Ánh Tuyết'],
        source: { type: 'embedded-lorebook-entry' },
    });
    library.scenePresets.scene = createScenePreset({
        id: 'scene',
        cardId,
        characterKey: 'aria.png',
        characterBindings: [{ characterId: 'selected', enabled: true }],
    });
    library.activeScenePresetByCard[cardId] = 'scene';
    const settings = { characterLibrary: library, characterProfiles: {} };
    const context = {
        characterId: 0,
        characters: [{ avatar: 'aria.png', name: 'Aria' }],
        chat: [{ mes: 'Ánh Tuyết appears beside Thanh Nguyệt.' }],
    };

    const result = resolveSceneCharacters(context, 0, { settings });
    const resolvedProfile = resolveSceneCharacterProfile(settings, result[0]);

    assert.deepEqual(result.map(item => item.characterId), ['selected']);
    assert.equal(resolvedProfile.profileKey, 'library:selected');
    assert.equal(resolvedProfile.profile.loraBindings[0].loraName, 'thanh-nguyet.safetensors');
});
