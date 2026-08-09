import test from 'node:test';
import assert from 'node:assert/strict';

import { EXT_SETTINGS_KEY, SCHEMA_VERSION } from '../lib/constants.js';
import { getSettingsSnapshot, initStore } from '../lib/store.js';

test('G5 fresh install creates one usable workflow and persists defaults once', () => {
    let saveCount = 0;
    const context = {
        extensionSettings: {},
        saveSettingsDebounced: () => { saveCount += 1; },
    };

    const result = initStore(context);
    const settings = getSettingsSnapshot();

    assert.equal(result.created, true);
    assert.equal(saveCount, 1);
    assert.equal(settings.schemaVersion, SCHEMA_VERSION);
    assert.ok(settings.activeWorkflowId);
    assert.ok(settings.workflows[settings.activeWorkflowId].workflow);
    assert.equal(settings.automation.enabled, false);
});

test('G5 upgrade projection preserves every existing value and future field without auto-saving', () => {
    const existing = {
        schemaVersion: SCHEMA_VERSION + 1,
        enabled: false,
        activeWorkflowId: 'custom-workflow',
        workflows: {
            'custom-workflow': {
                id: 'custom-workflow',
                name: 'Custom future workflow',
                workflow: {
                    futureNode: {
                        class_type: 'FutureNode',
                        inputs: {
                            unknownLink: ['provider', 7],
                            futureValue: { keep: true },
                        },
                        futureNodeField: 'keep',
                    },
                },
                futureProfileField: { keep: true },
            },
        },
        comfyui: {
            host: 'private-host.example',
            apiKey: 'test-sentinel-not-a-real-key',
            futureConnectionField: { keep: true },
        },
        characterProfiles: {
            'character:future.png': {
                displayName: 'Future Character',
                futureProfileField: ['keep'],
            },
        },
        futureTopLevelField: {
            nested: {
                array: [1, { keep: true }],
            },
        },
    };
    const before = structuredClone(existing);
    let saveCount = 0;
    const context = {
        extensionSettings: {
            [EXT_SETTINGS_KEY]: existing,
        },
        saveSettingsDebounced: () => { saveCount += 1; },
    };

    const result = initStore(context);
    const projected = getSettingsSnapshot();

    assert.equal(result.created, false);
    assert.equal(saveCount, 0);
    assert.equal(projected.schemaVersion, SCHEMA_VERSION + 1);
    assert.deepEqual(projected.futureTopLevelField, before.futureTopLevelField);
    assert.equal(projected.comfyui.host, before.comfyui.host);
    assert.equal(projected.comfyui.apiKey, before.comfyui.apiKey);
    assert.deepEqual(projected.comfyui.futureConnectionField, before.comfyui.futureConnectionField);
    assert.deepEqual(
        projected.workflows['custom-workflow'].workflow.futureNode,
        before.workflows['custom-workflow'].workflow.futureNode,
    );
    assert.deepEqual(
        projected.workflows['custom-workflow'].futureProfileField,
        before.workflows['custom-workflow'].futureProfileField,
    );
    assert.equal(
        projected.characterProfiles['character:future.png'].displayName,
        before.characterProfiles['character:future.png'].displayName,
    );
    assert.deepEqual(
        projected.characterProfiles['character:future.png'].futureProfileField,
        before.characterProfiles['character:future.png'].futureProfileField,
    );
    assert.ok(projected.generation);
    assert.ok(projected.characterLibrary);
});
