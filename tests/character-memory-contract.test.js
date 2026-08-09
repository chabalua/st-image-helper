import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CHARACTER_MEMORY_VERSION,
    LORA_ROLE,
    LORA_TRIGGER,
} from '../lib/constants.js';
import {
    patchCharacterProfile,
    patchLoraBinding,
    prepareCharacterMemory,
    prepareCharacterProfile,
    prepareLoraBinding,
} from '../lib/lora-profile-editor.js';
import {
    createCharacterMemory,
    createCharacterProfile,
    createLoraBinding,
} from '../lib/schema.js';

test('CM-01A creates an additive Character Memory contract for new profiles', () => {
    const profile = createCharacterProfile('Aria');

    assert.equal(profile.displayName, 'Aria');
    assert.deepEqual(profile.characterMemory, createCharacterMemory());
    assert.deepEqual(profile.characterMemory, {
        version: CHARACTER_MEMORY_VERSION,
        revision: 0,
        draft: null,
        approved: {
            identity: {},
            appearance: {},
            promptAnchors: [],
            negativeAnchors: [],
        },
        lockedPaths: [],
        provenance: [],
    });
});

test('CM-01A normalizes legacy profiles without losing unknown fields or mutating input', () => {
    const stored = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: ['aria-book'],
        loraBindings: [],
        futureProfileField: { keep: true },
    };
    const before = structuredClone(stored);

    const prepared = prepareCharacterProfile(stored, 'Fallback');

    assert.deepEqual(stored, before);
    assert.equal(prepared.displayName, 'Aria');
    assert.deepEqual(prepared.futureProfileField, { keep: true });
    assert.deepEqual(prepared.characterMemory, createCharacterMemory());
});

test('CM-01A preserves future Character Memory fields while repairing invalid containers', () => {
    const memory = {
        version: 2,
        revision: 4.9,
        draft: 'invalid-draft',
        approved: {
            identity: { species: 'human', futureIdentityField: 'keep' },
            appearance: null,
            promptAnchors: 'invalid',
            negativeAnchors: ['wrong eye color'],
            futureApprovedField: { keep: true },
        },
        lockedPaths: 'invalid',
        provenance: [{ source: 'character-card' }],
        futureMemoryField: { keep: true },
    };

    const prepared = prepareCharacterMemory(memory);

    assert.equal(prepared.version, 2);
    assert.equal(prepared.revision, 4);
    assert.equal(prepared.draft, null);
    assert.deepEqual(prepared.approved.identity, {
        species: 'human',
        futureIdentityField: 'keep',
    });
    assert.deepEqual(prepared.approved.appearance, {});
    assert.deepEqual(prepared.approved.promptAnchors, []);
    assert.deepEqual(prepared.approved.negativeAnchors, ['wrong eye color']);
    assert.deepEqual(prepared.approved.futureApprovedField, { keep: true });
    assert.deepEqual(prepared.lockedPaths, []);
    assert.deepEqual(prepared.provenance, [{ source: 'character-card' }]);
    assert.deepEqual(prepared.futureMemoryField, { keep: true });
});

test('CM-01A profile patches preserve unknown Character Memory fields', () => {
    const profile = prepareCharacterProfile({
        displayName: 'Aria',
        characterMemory: {
            revision: 2,
            approved: {
                identity: {
                    species: 'human',
                    futureIdentityField: 'keep',
                },
                appearance: {},
                promptAnchors: ['blue eyes'],
                negativeAnchors: [],
            },
            futureMemoryField: { keep: true },
        },
    });

    const edited = patchCharacterProfile(profile, {
        characterMemory: {
            approved: {
                appearance: { hair: 'black hair' },
            },
        },
    });

    assert.equal(edited.characterMemory.approved.identity.species, 'human');
    assert.equal(edited.characterMemory.approved.identity.futureIdentityField, 'keep');
    assert.deepEqual(edited.characterMemory.approved.appearance, { hair: 'black hair' });
    assert.deepEqual(edited.characterMemory.approved.promptAnchors, ['blue eyes']);
    assert.deepEqual(edited.characterMemory.futureMemoryField, { keep: true });
});

test('CM-01A adds optional LoRA roles without changing legacy binding defaults', () => {
    const legacy = prepareLoraBinding({
        id: 'legacy',
        enabled: true,
        trigger: { type: LORA_TRIGGER.CHARACTER },
        lora: {
            name: 'aria.safetensors',
            modelStrength: 1,
            clipStrength: 1,
        },
        target: {
            strategy: 'auto',
            slot: null,
            nodeId: null,
        },
        priority: 100,
        futureBindingField: { keep: true },
    });
    const style = createLoraBinding({
        role: LORA_ROLE.STYLE,
        loraName: 'style.safetensors',
    });
    const edited = patchLoraBinding(legacy, {
        lora: { modelStrength: 0.8 },
    });

    assert.equal(legacy.role, LORA_ROLE.UNSPECIFIED);
    assert.equal(style.role, LORA_ROLE.STYLE);
    assert.equal(edited.role, LORA_ROLE.UNSPECIFIED);
    assert.equal(edited.lora.modelStrength, 0.8);
    assert.deepEqual(edited.futureBindingField, { keep: true });
});
