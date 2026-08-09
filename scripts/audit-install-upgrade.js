import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { EXT_SETTINGS_KEY, SCHEMA_VERSION } from '../lib/constants.js';
import { getSettingsSnapshot, initStore } from '../lib/store.js';

function stableHash(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function findChangedOriginalPaths(before, after, path = '$') {
    if (Array.isArray(before)) {
        return Array.isArray(after) && before.length === after.length
            && before.every((item, index) => findChangedOriginalPaths(item, after[index], `${path}[${index}]`).length === 0)
            ? []
            : [path];
    }

    if (before && typeof before === 'object') {
        if (!after || typeof after !== 'object' || Array.isArray(after)) return [path];
        return Object.keys(before).flatMap(key => {
            if (!(key in after)) return [`${path}.${key}`];
            return findChangedOriginalPaths(before[key], after[key], `${path}.${key}`);
        });
    }

    return Object.is(before, after) ? [] : [path];
}

function runFreshInstallAudit() {
    let saveCount = 0;
    const context = {
        extensionSettings: {},
        saveSettingsDebounced: () => { saveCount += 1; },
    };
    const result = initStore(context);
    const settings = getSettingsSnapshot();

    assert.equal(result.created, true);
    assert.equal(saveCount, 1, 'fresh defaults must be scheduled for persistence exactly once');
    assert.equal(settings.schemaVersion, SCHEMA_VERSION);
    assert.ok(settings.activeWorkflowId);
    assert.ok(settings.workflows?.[settings.activeWorkflowId]?.workflow);
    assert.equal(settings.automation?.enabled, false);

    return {
        schemaVersion: settings.schemaVersion,
        workflowCount: Object.keys(settings.workflows || {}).length,
        saveCount,
    };
}

function readInstalledSettings(settingsPath) {
    const root = JSON.parse(readFileSync(settingsPath, 'utf8'));
    const extensionSettings = root.extension_settings;
    if (!extensionSettings || typeof extensionSettings !== 'object') {
        throw new Error('Settings file has no extension_settings object.');
    }
    const installed = extensionSettings[EXT_SETTINGS_KEY];
    if (!installed || typeof installed !== 'object') {
        throw new Error(`Settings file has no extension_settings.${EXT_SETTINGS_KEY} object.`);
    }
    return installed;
}

function runUpgradeAudit(installed) {
    const before = structuredClone(installed);
    let saveCount = 0;
    const context = {
        extensionSettings: { [EXT_SETTINGS_KEY]: structuredClone(installed) },
        saveSettingsDebounced: () => { saveCount += 1; },
    };
    const result = initStore(context);
    const after = getSettingsSnapshot();
    const changedOriginalPaths = findChangedOriginalPaths(before, after);

    assert.equal(result.created, false);
    assert.equal(saveCount, 0, 'existing settings must not be persisted outside an explicit transaction');
    assert.deepEqual(changedOriginalPaths, [], `upgrade projection changed existing values at: ${changedOriginalPaths.join(', ')}`);

    return {
        beforeHash: stableHash(before),
        afterHash: stableHash(after),
        originalValueChanges: changedOriginalPaths.length,
        topLevelFieldsBefore: Object.keys(before).length,
        topLevelFieldsAfter: Object.keys(after).length,
        saveCount,
    };
}

const fresh = runFreshInstallAudit();
console.log(`FRESH INSTALL OK: schema ${fresh.schemaVersion}, ${fresh.workflowCount} workflow, saveCount=${fresh.saveCount}`);

const settingsArgument = process.argv[2];
if (settingsArgument) {
    const settingsPath = resolve(settingsArgument);
    const installed = readInstalledSettings(settingsPath);
    const upgrade = runUpgradeAudit(installed);
    console.log(
        `UPGRADE DRY-RUN OK: originalValueChanges=${upgrade.originalValueChanges}, `
        + `fields=${upgrade.topLevelFieldsBefore}->${upgrade.topLevelFieldsAfter}, saveCount=${upgrade.saveCount}`,
    );
    console.log(`UPGRADE HASHES: before=${upgrade.beforeHash}, projected=${upgrade.afterHash}`);
} else {
    console.log('UPGRADE DRY-RUN SKIPPED: pass a SillyTavern settings.json path to audit installed data.');
}
