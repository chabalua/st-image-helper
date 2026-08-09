import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    materializeParameters,
    parseWorkflow,
    validateWorkflow,
} from '../lib/workflow-service.js';

const workflowPath = resolve('workflows/aria-krea2-seedvr2-delivery.json');
const comfyUrl = String(process.argv[2] || 'http://127.0.0.1:8188').replace(/\/$/, '');
const workflow = parseWorkflow(readFileSync(workflowPath, 'utf8'));
const sourcePath = process.argv[3] ? resolve(process.argv[3]) : '';

if (sourcePath) {
    const expected = parseWorkflow(readFileSync(sourcePath, 'utf8'));
    expected['4'].inputs.text = '%prompt%';
    expected['6'].inputs.width = 896;
    expected['6'].inputs.height = 1344;
    expected['7'].inputs.noise_seed = '%seed%';
    expected['16'].inputs.seed = '%seed%';
    expected['17'].inputs.filename_prefix = 'ImageHelper/Aria_Krea2_SeedVR2_Delivery';
    expected['23'].inputs.seed = '%seed%';
    if (JSON.stringify(expected) !== JSON.stringify(workflow)) {
        throw new Error('Bundled workflow differs from the Hermes delivery source outside the approved adapter fields.');
    }
}
const { workflow: materialized, unresolvedPlaceholders } = materializeParameters(workflow, {
    prompt: 'Image Helper v46 runtime contract check',
    seed: 424242,
});

if (unresolvedPlaceholders.length > 0) {
    throw new Error(`Unresolved placeholders: ${unresolvedPlaceholders.map(item => item.placeholder).join(', ')}`);
}

const response = await fetch(`${comfyUrl}/object_info`);
if (!response.ok) {
    throw new Error(`ComfyUI /object_info returned HTTP ${response.status}`);
}
const objectInfo = await response.json();
const validation = validateWorkflow(materialized, objectInfo);

if (!validation.valid) {
    console.error(validation.errors.join('\n'));
    process.exit(1);
}

console.log(
    `ARIA KREA2 SEEDVR2 RUNTIME OK: ${Object.keys(materialized).length} nodes, `
    + `${Object.keys(objectInfo).length} live node definitions, warnings=${validation.warnings.length}`,
);
