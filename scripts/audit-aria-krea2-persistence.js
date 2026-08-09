import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { EXT_SETTINGS_KEY } from '../lib/constants.js';

function readImageHelperSettings(path) {
    const root = JSON.parse(readFileSync(resolve(path), 'utf8'));
    return root.extension_settings?.[EXT_SETTINGS_KEY];
}

function hash(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const before = readImageHelperSettings(process.argv[2]);
const after = readImageHelperSettings(process.argv[3]);
const expectedWorkflow = JSON.parse(readFileSync(
    resolve('workflows/aria-krea2-seedvr2-delivery.json'),
    'utf8',
));

assert.ok(before && after, 'Both settings files must contain Image Helper v46 settings.');

const beforeWorkflows = before.workflows || {};
const afterWorkflows = after.workflows || {};
const newIds = Object.keys(afterWorkflows).filter(id => !(id in beforeWorkflows));

assert.equal(newIds.length, 1, 'Exactly one new workflow profile must be added.');
assert.equal(Object.keys(afterWorkflows).length, Object.keys(beforeWorkflows).length + 1);
for (const [id, profile] of Object.entries(beforeWorkflows)) {
    assert.deepEqual(afterWorkflows[id], profile, `Existing workflow changed: ${id}`);
}

const newId = newIds[0];
const newProfile = afterWorkflows[newId];
assert.equal(after.activeWorkflowId, newId);
assert.equal(newProfile.name, 'aria-krea2-seedvr2-delivery');
assert.equal(newProfile.source, 'imported');
assert.deepEqual(newProfile.workflow, expectedWorkflow);

const beforeStable = structuredClone(before);
const afterStable = structuredClone(after);
delete beforeStable.activeWorkflowId;
delete beforeStable.workflows;
delete afterStable.activeWorkflowId;
delete afterStable.workflows;
assert.deepEqual(afterStable, beforeStable, 'Settings outside workflow selection/registry changed.');

console.log(
    `ARIA KREA2 PERSISTENCE OK: workflows ${Object.keys(beforeWorkflows).length}`
    + `->${Object.keys(afterWorkflows).length}, active=${newId}, preservedHash=${hash(afterStable)}`,
);
