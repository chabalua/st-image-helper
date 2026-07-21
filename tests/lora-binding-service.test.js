import assert from 'node:assert/strict';
import test from 'node:test';

import { EXT_SETTINGS_KEY, LORA_TRIGGER } from '../lib/constants.js';
import {
    LORA_SKIP_REASON,
    resolveLorasForCharacterKey,
} from '../lib/lora-binding-service.js';
import {
    patchCharacterProfile,
    patchLoraBinding,
    prepareCharacterProfile,
} from '../lib/lora-profile-editor.js';
import { createDefaultSettings, createLoraBinding } from '../lib/schema.js';
import { initStore } from '../lib/store.js';

test('P2-01 resolves trigger-specific bindings once and reports duplicate winners', async () => {
    const settings = createDefaultSettings();
    settings.maxLoras = 10;
    settings.characterProfiles['character:aria.png'] = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: [],
        loraBindings: [
            binding('character-winner', 'shared.safetensors', 10, LORA_TRIGGER.CHARACTER),
            binding('book-match', 'book.safetensors', 20, LORA_TRIGGER.LINKED_LOREBOOK, {
                bookId: 'Aria Book',
            }),
            binding('always-match', 'always.safetensors', 30, LORA_TRIGGER.ALWAYS_ON),
        ],
    };
    settings.globalLoras = [
        binding('global-duplicate', 'SHARED.ckpt', 50, LORA_TRIGGER.ALWAYS_ON),
    ];
    const context = makeContext(settings, {
        characters: [{
            name: 'Aria',
            avatar: 'aria.png',
            data: { extensions: { world: 'Aria Book' } },
        }],
        loadWorldInfo: async () => ({
            name: 'Aria Book',
            entries: {
                12: { uid: 12, content: 'entry' },
            },
        }),
    });

    const result = await resolveLorasForCharacterKey(context, 'aria.png');

    assert.deepEqual(
        result.loras.map(lora => lora.id),
        ['character-winner', 'book-match', 'always-match'],
    );
    assert.equal(result.loras.filter(lora => lora.id === 'book-match').length, 1);
    assert.equal(result.conflicts.length, 1);
    assert.equal(
        result.skipped.find(item => item.id === 'global-duplicate')?.reason,
        LORA_SKIP_REASON.DUPLICATE,
    );
});

test('P2-01 keeps priority order and reports every LoRA dropped by the limit', async () => {
    const settings = createDefaultSettings();
    settings.maxLoras = 2;
    settings.globalLoras = [
        binding('third', 'third.safetensors', 300),
        binding('first', 'first.safetensors', 10),
        binding('second', 'second.safetensors', 20),
    ];
    const context = makeContext(settings);

    const result = await resolveLorasForCharacterKey(context, null);

    assert.deepEqual(result.loras.map(lora => lora.id), ['first', 'second']);
    const overflow = result.skipped.filter(item => item.reason === LORA_SKIP_REASON.LIMIT);
    assert.deepEqual(overflow.map(item => item.id), ['third']);
    assert.match(overflow[0].detail, /giới hạn 2/i);
});

test('P2-01 exposes actionable skipped reasons for disabled, empty, zero and unmatched bindings', async () => {
    const settings = createDefaultSettings();
    settings.characterProfiles['character:aria.png'] = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: [],
        loraBindings: [
            { ...binding('disabled', 'disabled.safetensors', 10), enabled: false },
            binding('empty', '', 20),
            {
                ...binding('zero', 'zero.safetensors', 30),
                lora: { name: 'zero.safetensors', modelStrength: 0, clipStrength: 0 },
            },
            binding('missing-book', 'book.safetensors', 40, LORA_TRIGGER.LINKED_LOREBOOK, {
                bookId: 'Not Linked',
            }),
            binding('missing-entry', 'entry.safetensors', 50, LORA_TRIGGER.LOREBOOK_ENTRY, {
                entryUid: '999',
            }),
        ],
    };
    const context = makeContext(settings, {
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
    });

    const result = await resolveLorasForCharacterKey(context, 'aria.png');
    const reasonsById = Object.fromEntries(result.skipped.map(item => [item.id, item.reason]));

    assert.equal(reasonsById.disabled, LORA_SKIP_REASON.DISABLED);
    assert.equal(reasonsById.empty, LORA_SKIP_REASON.MISSING_NAME);
    assert.equal(reasonsById.zero, LORA_SKIP_REASON.ZERO_STRENGTH);
    assert.equal(reasonsById['missing-book'], LORA_SKIP_REASON.TRIGGER_MISMATCH);
    assert.equal(reasonsById['missing-entry'], LORA_SKIP_REASON.TRIGGER_MISMATCH);
});

test('P2-01 profile and binding edits preserve unknown nested fields', () => {
    const stored = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: [],
        futureProfileField: { keep: true },
        loraBindings: [{
            id: 'future-binding',
            enabled: true,
            priority: 100,
            trigger: {
                type: LORA_TRIGGER.CHARACTER,
                futureTriggerField: 'keep-trigger',
            },
            lora: {
                name: 'old.safetensors',
                modelStrength: 1,
                clipStrength: 1,
                futureLoraField: 'keep-lora',
            },
            target: {
                strategy: 'auto',
                slot: null,
                nodeId: null,
                futureTargetField: 'keep-target',
            },
            futureBindingField: { keep: 'binding' },
        }],
    };

    const profile = prepareCharacterProfile(stored, 'Aria');
    const editedBinding = patchLoraBinding(profile.loraBindings[0], {
        lora: { modelStrength: 0.75 },
        target: { slot: 'portrait' },
    });
    const editedProfile = patchCharacterProfile(profile, {
        loraBindings: [editedBinding],
    });

    assert.deepEqual(editedProfile.futureProfileField, { keep: true });
    assert.equal(editedBinding.futureBindingField.keep, 'binding');
    assert.equal(editedBinding.trigger.futureTriggerField, 'keep-trigger');
    assert.equal(editedBinding.lora.futureLoraField, 'keep-lora');
    assert.equal(editedBinding.target.futureTargetField, 'keep-target');
    assert.equal(editedBinding.lora.modelStrength, 0.75);
    assert.equal(editedBinding.target.slot, 'portrait');
});

function binding(
    id,
    name,
    priority,
    triggerType = LORA_TRIGGER.CHARACTER,
    triggerPatch = {},
) {
    return {
        ...createLoraBinding({
            loraName: name,
            priority,
            triggerType,
        }),
        id,
        trigger: {
            type: triggerType,
            bookId: null,
            entryUid: null,
            ...triggerPatch,
        },
    };
}

function makeContext(settings, overrides = {}) {
    const context = {
        extensionSettings: {
            [EXT_SETTINGS_KEY]: settings,
        },
        saveSettingsDebounced: () => {},
        characters: [],
        ...overrides,
    };
    initStore(context);
    return context;
}
