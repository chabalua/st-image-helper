import { readFile } from 'node:fs/promises';
import process from 'node:process';

import {
    generationSettingsToParams,
    getWorkflowClassTypes,
    materializeParameters,
    validateWorkflow,
} from '../lib/workflow-service.js';

const ASSET_INPUTS = new Set([
    'ckpt_name',
    'unet_name',
    'clip_name',
    'type',
    'vae_name',
    'lora_name',
    'sampler_name',
    'scheduler',
]);

const args = parseArgs(process.argv.slice(2));
if (!args.settings) {
    throw new Error('Usage: node scripts/audit-live-active-workflow.js --settings <settings.json> [--url http://127.0.0.1:8188]');
}

const comfyUrl = String(args.url || 'http://127.0.0.1:8188').replace(/\/+$/, '');
const rootSettings = JSON.parse(await readFile(args.settings, 'utf8'));
const settings = rootSettings?.extension_settings?.imageHelperV46;
if (!settings) throw new Error('Image Helper v46 settings were not found.');

const activeId = String(settings.activeWorkflowId || '');
const profile = settings.workflows?.[activeId];
if (!profile?.workflow) {
    throw new Error(`Active workflow "${activeId}" is missing or has no graph.`);
}

const response = await fetch(`${comfyUrl}/object_info`);
if (!response.ok) {
    throw new Error(`ComfyUI object_info failed with HTTP ${response.status}.`);
}
const objectInfo = await response.json();
const params = generationSettingsToParams(settings.generation || {}, '', 0);
for (const [key, value] of Object.entries(profile.parameterMap || {})) {
    if (value !== '') params[key] = value;
}
const materialized = materializeParameters(profile.workflow, params);
const validation = validateWorkflow(materialized.workflow, objectInfo);

const assets = [];
for (const [nodeId, node] of Object.entries(materialized.workflow)) {
    for (const [input, value] of Object.entries(node?.inputs || {})) {
        if (!ASSET_INPUTS.has(input) || Array.isArray(value)) continue;
        assets.push({ nodeId, classType: node.class_type, input, value });
    }
}

const report = {
    checkedAt: new Date().toISOString(),
    comfyUrl,
    activeWorkflow: {
        id: activeId,
        name: String(profile.name || ''),
        nodeCount: Object.keys(materialized.workflow).length,
        classTypes: getWorkflowClassTypes(materialized.workflow),
    },
    objectInfoClassCount: Object.keys(objectInfo).length,
    unresolvedPlaceholders: materialized.unresolvedPlaceholders,
    assets,
    valid: materialized.unresolvedPlaceholders.length === 0 && validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
};

console.log(JSON.stringify(report, null, 2));
if (!report.valid) process.exitCode = 2;

function parseArgs(values) {
    const parsed = {};
    for (let index = 0; index < values.length; index += 1) {
        const token = values[index];
        if (token === '--settings' || token === '--url') {
            parsed[token.slice(2)] = values[index + 1];
            index += 1;
        }
    }
    return parsed;
}
