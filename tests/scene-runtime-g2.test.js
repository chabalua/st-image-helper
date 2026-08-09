import assert from 'node:assert/strict';
import test from 'node:test';

import {
    buildCardId,
    buildChildCharacterId,
    createCardCharacterLink,
    createLibraryCharacter,
    createLibraryOutfit,
    createLibraryPose,
    createScenePreset,
} from '../lib/character-library-schema.js';
import { normalizeCharacterLibrarySettings } from '../lib/character-library-migration.js';
import { resolveSceneCharacterMemoryContext } from '../lib/character-memory-context.js';
import { createGenerationContextSnapshot } from '../lib/generation-context-snapshot.js';
import { composeGenerationPrompts } from '../lib/generation-prompt-composer.js';
import { IndependentPromptEngine } from '../lib/independent-prompt-engine.js';
import { resolveLorasForScene } from '../lib/lora-binding-service.js';
import { createDefaultSettings, createLoraBinding } from '../lib/schema.js';
import { resolveSceneCharacters } from '../lib/scene-character-resolver.js';

test('G2 resolves three child characters from one card in active-scene order', () => {
    const fixture = createRuntimeFixture();

    const result = resolveSceneCharacters(fixture.context, 0, {
        settings: fixture.settings,
    });

    assert.deepEqual(result.map(item => item.characterId), [
        fixture.ids.luna,
        fixture.ids.aria,
        fixture.ids.mira,
    ]);
    assert.deepEqual(result.map(item => item.characterKey), [
        fixture.avatar,
        fixture.avatar,
        fixture.avatar,
    ]);
    assert.deepEqual(result.map(item => item.displayName), ['Luna', 'Aria', 'Mira']);
    assert.deepEqual(result.map(item => item.outfitId), [
        'outfit:luna-white',
        'outfit:aria-red',
        'outfit:mira-blue',
    ]);
    assert.equal(new Set(result.map(item => item.characterId)).size, 3);
});

test('G2 unifies group-card children with manual characters and respects explicit exclusions', () => {
    const fixture = createRuntimeFixture();
    fixture.settings.characterProfiles['character:guest.png'] = {
        displayName: 'Guest',
        enabled: true,
        characterMemory: createMemory('Guest', 'brown hair', 'blonde hair', 4),
        loraBindings: [],
    };
    normalizeCharacterLibrarySettings(fixture.settings);
    const guestId = buildChildCharacterId('guest.png', 'primary');
    const context = {
        groupId: 'group-1',
        characters: [
            { avatar: fixture.avatar, name: 'Story Card' },
            { avatar: 'guest.png', name: 'Guest' },
        ],
        chat: [{ original_avatar: fixture.avatar, mes: 'The scene begins.' }],
    };

    const result = resolveSceneCharacters(context, 0, {
        settings: fixture.settings,
        manualCharacterKeys: ['guest.png'],
        excludedCharacterIds: [fixture.ids.mira],
    });

    assert.deepEqual(result.map(item => item.characterId), [
        fixture.ids.luna,
        fixture.ids.aria,
        guestId,
    ]);
    assert.equal(result.at(-1).reason, 'manual');
});

test('G2 keeps memory, outfit, pose, and prompt anchors separated per child character', () => {
    const fixture = createRuntimeFixture();
    const sceneCharacters = resolveSceneCharacters(fixture.context, 0, {
        settings: fixture.settings,
    });
    const memory = resolveSceneCharacterMemoryContext({
        settings: fixture.settings,
        context: fixture.context,
        mesId: 0,
        sceneCharacters,
    });

    assert.deepEqual(memory.characters.map(item => item.characterId), [
        fixture.ids.luna,
        fixture.ids.aria,
        fixture.ids.mira,
    ]);
    assert.equal(memory.characters[0].approved.appearance.hair, 'silver hair');
    assert.equal(memory.characters[1].approved.appearance.hair, 'black hair');
    assert.doesNotMatch(memory.characters[0].text, /black hair|red dress/);
    assert.equal(memory.characters[0].outfit.id, 'outfit:luna-white');
    assert.equal(memory.characters[1].outfit.id, 'outfit:aria-red');
    assert.equal(memory.characters[0].pose.id, 'pose:luna-sitting');
    assert.equal(memory.groupPose.id, 'pose:group-duel');

    const composed = composeGenerationPrompts({
        prompt: 'three people in a moonlit courtyard',
        blockNegativePrompt: 'bad hands',
        characterMemoryContext: memory,
    });

    assert.match(composed.positive, /Luna \[[^\]]*white robe[^\]]*sitting/);
    assert.match(composed.positive, /Aria \[[^\]]*red dress[^\]]*standing/);
    assert.doesNotMatch(composed.positive, /silver hair|black hair|blue hair|character consistency/);
    assert.ok(composed.positive.indexOf('Luna [') < composed.positive.indexOf('Aria ['));
    assert.match(composed.positive, /group pose: duel composition/);
    assert.match(composed.negative, /Luna: wrong white robe/);
    assert.match(composed.negative, /Aria: wrong red dress/);
    assert.doesNotMatch(composed.negative, /green hair|wrong eye color|brown hair/);
    assert.equal('characterMemory' in composed, false);
});

test('G2 attributes resolved LoRAs to child IDs and snapshots an immutable ordered scene', async () => {
    const fixture = createRuntimeFixture();
    const loraResolution = await resolveLorasForScene(fixture.context, 0, {
        settings: fixture.settings,
    });
    const memory = resolveSceneCharacterMemoryContext({
        settings: fixture.settings,
        context: fixture.context,
        mesId: 0,
        sceneCharacters: loraResolution.characters,
    });
    const composedPrompts = composeGenerationPrompts({
        prompt: 'moonlit courtyard',
        characterMemoryContext: memory,
    });
    const snapshot = createGenerationContextSnapshot({
        capturedAt: '2026-07-26T10:00:00.000Z',
        promptCompilation: { source: 'test', prompt: 'moonlit courtyard' },
        composedPrompts,
        characterMemoryContext: memory,
        loraResolution,
    });

    assert.deepEqual(loraResolution.characterResolutions.map(item => item.characterId), [
        fixture.ids.luna,
        fixture.ids.aria,
        fixture.ids.mira,
    ]);
    assert.deepEqual(
        loraResolution.characterResolutions.map(item => item.characterLoras.map(lora => lora.id)),
        [['lora-luna'], ['lora-aria'], ['lora-mira']],
    );
    assert.equal(snapshot.version, 3);
    assert.deepEqual(snapshot.sceneCharacters.map(item => item.id), [
        fixture.ids.luna,
        fixture.ids.aria,
        fixture.ids.mira,
    ]);
    assert.equal(snapshot.sceneCharacters[0].outfit.id, 'outfit:luna-white');
    assert.equal(snapshot.sceneCharacters[0].outfitId, 'outfit:luna-white');
    assert.equal(snapshot.sceneCharacters[1].pose.id, 'pose:aria-standing');
    assert.deepEqual(snapshot.sceneCharacters[1].loras.map(item => item.id), ['lora-aria']);
    assert.equal(snapshot.scene.groupPose.id, 'pose:group-duel');
    assert.equal(snapshot.scene.presetId, 'scene:triple-duel');
    assert.throws(() => {
        snapshot.sceneCharacters[0].displayName = 'Changed';
    }, TypeError);
});

test('G2 prompt compiler reuses the pre-resolved scene context instead of resolving live state again', async () => {
    const fixture = createRuntimeFixture();
    const sceneCharacters = resolveSceneCharacters(fixture.context, 0, {
        settings: fixture.settings,
    });
    const characterMemoryContext = resolveSceneCharacterMemoryContext({
        settings: fixture.settings,
        context: fixture.context,
        mesId: 0,
        sceneCharacters,
    });
    let request = null;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async payload => {
                request = payload;
                return { content: 'compiled prompt' };
            },
        },
    });
    const settings = {
        ...fixture.settings,
        llm: {
            enabled: true,
            baseUrl: 'https://llm.example/v1',
            model: 'fixture',
        },
        promptInjection: {
            enabled: true,
            authoringMode: 'preset',
            outputContract: 'raw-prompt',
            preset: {
                blocks: [{
                    id: 'memory',
                    role: 'system',
                    content: 'MEM={{character_memory}}',
                }],
            },
        },
    };

    await engine.compile({
        settings,
        chat: [],
        currentMesId: 0,
        fallbackText: 'scene',
        context: null,
        sceneCharacters,
        characterMemoryContext,
    });

    assert.match(request.messages[0].content, /Character: Luna/);
    assert.match(request.messages[0].content, /Character: Aria/);
    assert.match(request.messages[0].content, /Character: Mira/);
});

function createRuntimeFixture() {
    const settings = createDefaultSettings();
    settings.maxLoras = 12;
    const avatar = 'triple-card.png';
    const cardId = buildCardId(avatar);
    const ids = {
        aria: buildChildCharacterId(avatar, 'aria'),
        luna: buildChildCharacterId(avatar, 'luna'),
        mira: buildChildCharacterId(avatar, 'mira'),
    };
    const definitions = [
        ['aria', 'Aria', 'black hair', 'wrong eye color', 'outfit:aria-red', 'pose:aria-standing', 'red dress', 'standing'],
        ['luna', 'Luna', 'silver hair', 'green hair', 'outfit:luna-white', 'pose:luna-sitting', 'white robe', 'sitting'],
        ['mira', 'Mira', 'blue hair', 'brown hair', 'outfit:mira-blue', 'pose:mira-kneeling', 'blue coat', 'kneeling'],
    ];

    for (const [key, name, hair, negative, outfitId, poseId, outfitPrompt, posePrompt] of definitions) {
        settings.characterLibrary.characters[ids[key]] = createLibraryCharacter({
            id: ids[key],
            cardId,
            displayName: name,
            aliases: [`${name} alias`],
            characterMemory: createMemory(name, hair, negative, key === 'aria' ? 7 : 3),
            loraBindings: [createNamedBinding(`lora-${key}`, `${key}.safetensors`, key === 'luna' ? 10 : 20)],
        });
        settings.characterLibrary.outfits[outfitId] = createLibraryOutfit({
            id: outfitId,
            displayName: `${name} outfit`,
            ownerCharacterId: ids[key],
            positivePrompt: outfitPrompt,
            negativePrompt: `wrong ${outfitPrompt}`,
        });
        settings.characterLibrary.poses[poseId] = createLibraryPose({
            id: poseId,
            displayName: `${name} pose`,
            positivePrompt: posePrompt,
        });
    }
    settings.characterLibrary.poses['pose:group-duel'] = createLibraryPose({
        id: 'pose:group-duel',
        displayName: 'Duel',
        mode: 'group',
        positivePrompt: 'duel composition',
        participantRoles: ['attacker', 'defender', 'witness'],
    });
    settings.characterLibrary.cardLinks[cardId] = createCardCharacterLink({
        avatar,
        characterIds: [ids.aria, ids.luna, ids.mira],
        primaryCharacterId: ids.aria,
    });
    const sceneId = 'scene:triple-duel';
    settings.characterLibrary.scenePresets[sceneId] = createScenePreset({
        id: sceneId,
        displayName: 'Triple duel',
        cardId,
        characterKey: avatar,
        groupPoseId: 'pose:group-duel',
        characterBindings: [
            binding(ids.luna, 'outfit:luna-white', 'pose:luna-sitting'),
            binding(ids.aria, 'outfit:aria-red', 'pose:aria-standing'),
            binding(ids.mira, 'outfit:mira-blue', 'pose:mira-kneeling'),
        ],
    });
    settings.characterLibrary.activeScenePresetId = sceneId;
    settings.characterLibrary.activeScenePresetByCard[cardId] = sceneId;

    return {
        settings,
        avatar,
        ids,
        context: {
            characterId: 0,
            characters: [{ avatar, name: 'Story Card' }],
            chat: [{ mes: 'A duel begins in the courtyard.' }],
        },
    };
}

function createMemory(name, hair, negativeAnchor, revision) {
    return {
        version: 1,
        revision,
        approved: {
            identity: { species: name === 'Luna' ? 'elf' : 'human' },
            appearance: { hair },
            promptAnchors: [`${name.toLocaleLowerCase()} anchor`],
            negativeAnchors: [negativeAnchor],
        },
        lockedPaths: [],
        draft: {
            appearance: { hair: 'draft hair must not leak' },
        },
    };
}

function createNamedBinding(id, name, priority) {
    return {
        ...createLoraBinding({ loraName: name, priority }),
        id,
    };
}

function binding(characterId, outfitId, poseId) {
    return {
        characterId,
        outfitId,
        poseId,
        enabled: true,
    };
}
