import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { EXT_SETTINGS_KEY } from '../lib/constants.js';
import { createCatalogControlState } from '../lib/comfyui-catalog-controls.js';
import { createDefaultSettings } from '../lib/schema.js';
import { getSettingsSnapshot, initStore, updateSettings } from '../lib/store.js';

test('disconnected catalog controls keep saved values visible and locked', () => {
    const disconnected = createCatalogControlState([], 'saved-model.safetensors', {
        connected: false,
        emptyLabel: 'Kết nối ComfyUI để chọn model',
    });

    assert.equal(disconnected.disabled, true);
    assert.deepEqual(disconnected.options, [
        { value: 'saved-model.safetensors', label: 'saved-model.safetensors (đã lưu)' },
    ]);

    const connected = createCatalogControlState(['live-model.safetensors'], 'saved-model.safetensors', {
        connected: true,
    });
    assert.equal(connected.disabled, false);
    assert.deepEqual(connected.options, [
        { value: 'saved-model.safetensors', label: 'saved-model.safetensors (không có trong catalog)' },
        { value: 'live-model.safetensors', label: 'live-model.safetensors' },
    ]);
});

test('legacy loraManager settings survive unrelated settings updates', () => {
    const settings = createDefaultSettings();
    settings.loraManager = {
        directoryHint: 'D:\\Legacy\\ComfyUI\\models\\loras',
        managerPath: '/legacy-loras',
        legacyUnknown: { keep: true },
    };
    const context = {
        extensionSettings: { [EXT_SETTINGS_KEY]: settings },
        saveSettingsDebounced: () => {},
    };

    initStore(context);
    updateSettings({ generation: { steps: 12 } });

    assert.deepEqual(getSettingsSnapshot().loraManager, settings.loraManager);
});

test('normal Workflow UI omits LoRA Manager and manual Preflight while runtime guard remains', async () => {
    const [workflowPage, advancedPage, generationService] = await Promise.all([
        readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/pages/advanced.js', import.meta.url), 'utf8'),
        readFile(new URL('../lib/generation-service.js', import.meta.url), 'utf8'),
    ]);

    assert.doesNotMatch(workflowPage, /<iframe|el\(['"]iframe['"]|Mở LoRA Manager|Asset Manager \(LoRA\)|Kiểm tra Preflight/);
    assert.doesNotMatch(workflowPage, /runPreflight|renderPreflightSummary|summarizePreflight/);
    assert.match(advancedPage, /runPreflight/);
    assert.match(generationService, /await this\.preflight\(/);
});

test('Workflow UI omits passive graph details and exposes ComfyUI prompt additions', async () => {
    const workflowPage = await readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8');

    assert.doesNotMatch(workflowPage, /Sơ đồ node trực quan|Placeholder động/);
    assert.doesNotMatch(workflowPage, /collectPlaceholders|renderWorkflowGraph|ih46-placeholder-grid/);
    assert.match(workflowPage, /Muốn thêm vào ảnh/);
    assert.match(workflowPage, /Điều muốn tránh/);
    assert.match(workflowPage, /generation\.positivePromptAddition/);
    assert.match(workflowPage, /generation\.negativePromptAddition/);
});

test('workflow changes refresh local views without reconnecting a ready ComfyUI session', async () => {
    const workflowPage = await readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8');

    assert.doesNotMatch(workflowPage, /refreshConnectedCapabilities/);
    assert.match(workflowPage, /store\.replaceWorkflowRegistry[\s\S]*?renderWorkflowCard\(\);[\s\S]*?renderControls\(\);[\s\S]*?mountBuilder\(\);/);
    assert.match(workflowPage, /graphLayout: result\.graphLayout[\s\S]*?renderWorkflowCard\(\);[\s\S]*?renderControls\(\);[\s\S]*?mountBuilder\(\);/);
});

test('Overview workflow action opens Configuration directly', async () => {
    const overviewPage = await readFile(new URL('../ui/pages/overview.js', import.meta.url), 'utf8');
    const workflowPage = await readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8');

    assert.match(overviewPage, /Chọn quy trình[\s\S]*?initialTab: 'advanced'/);
    assert.match(workflowPage, /\['connect', 'builder', 'advanced'\]\.includes\(context\.initialTab\)/);
});
