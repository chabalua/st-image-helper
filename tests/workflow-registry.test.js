import assert from 'node:assert/strict';
import test from 'node:test';

import {
    BUNDLED_WORKFLOW_ID,
    createWorkflowSelectOptions,
    findWorkflowNameConflict,
    isProtectedWorkflowProfile,
    markBundledWorkflowProfile,
    markImportedWorkflowProfile,
    removeWorkflowProfile,
    WORKFLOW_SOURCE,
} from '../lib/workflow-registry.js';
import { EXT_SETTINGS_KEY } from '../lib/constants.js';
import { getSettings, initStore, replaceWorkflowRegistry, updateSettings } from '../lib/store.js';

test('imported workflow metadata is explicit and remains deletable', () => {
    const profile = markImportedWorkflowProfile({ id: 'custom', name: 'Custom', unknown: { keep: true } }, '2026-07-19T00:00:00.000Z');
    assert.equal(profile.source, WORKFLOW_SOURCE.IMPORTED);
    assert.equal(profile.importedAt, '2026-07-19T00:00:00.000Z');
    assert.equal(profile.unknown.keep, true);
    assert.equal(isProtectedWorkflowProfile(profile), false);
});

test('bundled workflow is protected while an unmarked legacy copy remains removable', () => {
    assert.equal(isProtectedWorkflowProfile(markBundledWorkflowProfile({ name: 'Starter' })), true);
    assert.equal(isProtectedWorkflowProfile({ id: BUNDLED_WORKFLOW_ID, name: 'Starter' }), true);
    assert.equal(isProtectedWorkflowProfile({ name: 'Anima API Minimal' }), false);
    assert.equal(isProtectedWorkflowProfile({ name: 'Another workflow' }), false);
});

test('removing the active imported workflow falls back to the bundled workflow', () => {
    const bundled = markBundledWorkflowProfile({ id: 'base', name: 'Base' });
    const imported = markImportedWorkflowProfile({ id: 'custom', name: 'Custom' });
    const result = removeWorkflowProfile({ custom: imported, base: bundled }, 'custom', 'custom');

    assert.equal(result.removed, true);
    assert.equal(result.activeWorkflowId, 'base');
    assert.deepEqual(Object.keys(result.workflows), ['base']);
    assert.equal(result.removedProfile, imported);
});

test('protected workflow removal fails closed without mutating the registry', () => {
    const bundled = markBundledWorkflowProfile({ id: 'base', name: 'Base' });
    const workflows = { base: bundled };
    const result = removeWorkflowProfile(workflows, 'base', 'base');

    assert.equal(result.removed, false);
    assert.equal(result.reason, 'protected');
    assert.deepEqual(result.workflows, workflows);
    assert.equal(result.activeWorkflowId, 'base');
});

test('duplicate workflow names remain distinguishable in the select list', () => {
    const options = createWorkflowSelectOptions({
        first: { name: 'Anima API Minimal' },
        second: { name: 'Anima API Minimal' },
        third: { name: 'Krea 2' },
    });

    assert.deepEqual(options, [
        { value: 'first', label: 'Anima API Minimal · bản 1' },
        { value: 'second', label: 'Anima API Minimal · bản 2' },
        { value: 'third', label: 'Krea 2' },
    ]);
});

test('workflow name conflict can ignore only the profile being overwritten', () => {
    const workflows = {
        first: { name: 'Anima API Minimal' },
        second: { name: 'Krea 2' },
    };

    assert.equal(findWorkflowNameConflict(workflows, ' anima api minimal ')?.[0], 'first');
    assert.equal(findWorkflowNameConflict(workflows, 'Anima API Minimal', 'first'), null);
});

test('workflow registry replacement persists real key deletion without duplicating the starter', () => {
    let saves = 0;
    const context = {
        extensionSettings: {},
        saveSettingsDebounced: () => { saves += 1; },
    };
    initStore(context);
    assert.equal(saves, 1);

    const initial = getSettings();
    assert.deepEqual(Object.keys(initial.workflows), [BUNDLED_WORKFLOW_ID]);
    const imported = markImportedWorkflowProfile({ id: 'custom', name: 'Custom', workflow: {} });
    updateSettings({
        workflows: { ...initial.workflows, custom: imported },
        activeWorkflowId: 'custom',
    });

    replaceWorkflowRegistry({
        [BUNDLED_WORKFLOW_ID]: getSettings().workflows[BUNDLED_WORKFLOW_ID],
    }, BUNDLED_WORKFLOW_ID);

    assert.equal('custom' in getSettings().workflows, false);
    assert.equal(getSettings().activeWorkflowId, BUNDLED_WORKFLOW_ID);
    assert.equal(context.extensionSettings[EXT_SETTINGS_KEY], getSettings());
    assert.equal(saves, 3);
});
