import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    GenerationWorkflowSelectionError,
    resolveGenerationWorkflowProfile,
} from '../lib/generation-orchestrator.js';

function profile(id, name = id, workflow = { 1: { class_type: 'SaveImage', inputs: {} } }) {
    return { id, name, workflow, futureField: { keep: true } };
}

test('generation uses only the active workflow registry key and never selects a convenient fallback', () => {
    const active = profile('profile-id', 'Krea 2');
    const settings = {
        activeWorkflowId: 'active-key',
        workflows: {
            'active-key': active,
            bundled: profile('bundled', 'Anima API Minimal'),
        },
    };

    const resolved = resolveGenerationWorkflowProfile(settings);
    assert.equal(resolved.registryKey, 'active-key');
    assert.equal(resolved.profile, active);
    assert.equal(resolved.profile.futureField.keep, true);

    settings.activeWorkflowId = 'missing-key';
    assert.throws(
        () => resolveGenerationWorkflowProfile(settings),
        error => error instanceof GenerationWorkflowSelectionError
            && error.code === 'IH46_ACTIVE_WORKFLOW_REQUIRED'
            && /Job chưa được gửi/.test(error.message),
    );
});

test('an empty active workflow fails closed with a configuration action', () => {
    assert.throws(
        () => resolveGenerationWorkflowProfile({
            activeWorkflowId: 'empty',
            workflows: { empty: profile('empty', 'Broken', {}) },
        }),
        error => error?.code === 'IH46_WORKFLOW_GRAPH_MISSING'
            && /Cấu hình > ComfyUI/.test(error.message),
    );
});

test('IMG_GEN workflow override accepts a unique saved ID but rejects duplicate names', () => {
    const settings = {
        activeWorkflowId: 'first',
        workflows: {
            first: profile('first-id', 'Anima API Minimal'),
            second: profile('second-id', 'Anima API Minimal'),
            krea: profile('krea-id', 'Krea 2'),
        },
    };

    assert.equal(
        resolveGenerationWorkflowProfile(settings, { workflow: 'krea-id' }).registryKey,
        'krea',
    );
    assert.throws(
        () => resolveGenerationWorkflowProfile(settings, { workflow: 'Anima API Minimal' }),
        error => error?.code === 'IH46_WORKFLOW_OVERRIDE_AMBIGUOUS'
            && /dùng ID workflow/.test(error.message),
    );
});

test('runtime source contains no network-loaded bundled workflow fallback', async () => {
    const source = await readFile(new URL('../lib/generation-orchestrator.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /fetch\([^)]*anima-local-minimal\.json/);
    assert.doesNotMatch(source, /name:\s*['"]Bundled fallback['"]/);
});
