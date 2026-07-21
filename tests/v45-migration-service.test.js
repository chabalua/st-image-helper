import assert from 'node:assert/strict';
import test from 'node:test';

import { createDefaultSettings } from '../lib/schema.js';
import {
    applyV45MigrationPlan,
    discoverV45Sources,
    prepareV45Migration,
    readV45Settings,
    rollbackV45Backup,
    V45MigrationError,
    V45_SOURCE_PATH,
} from '../lib/v45-migration-service.js';

const MIGRATION_TIME = '2026-07-19T12:00:00.000Z';

test('P2-03 reads the installed Tavern Helper v45.1 data.config and ignores updater noise', () => {
    const extensionSettings = createExtensionSettings();
    const sources = discoverV45Sources(extensionSettings);
    const read = readV45Settings(extensionSettings);

    assert.equal(sources[0].name, 'Trợ lý tạo ảnh - v45.1 (Tiếng Việt)');
    assert.equal(read.found, true);
    assert.equal(read.source.path, V45_SOURCE_PATH.CURRENT);
    assert.equal(read.source.index, 1);
    assert.equal(read.config.startTag, '[IMG_GEN]');
    assert.notEqual(read.config, extensionSettings.tavern_helper.script.scripts[1].data.config);
});

test('P2-03 falls back to legacy scriptsRepository when it contains persisted config', () => {
    const config = createV45Config();
    const extensionSettings = {
        TavernHelper: {
            script: {
                scriptsRepository: [{
                    type: 'script',
                    value: {
                        id: 'legacy-v45',
                        name: '生图助手-手动更新v45.1',
                        enabled: true,
                        data: { config },
                    },
                }],
            },
        },
    };

    const read = readV45Settings(extensionSettings);
    assert.equal(read.found, true);
    assert.equal(read.source.path, V45_SOURCE_PATH.LEGACY);
    assert.deepEqual(read.config.worldbookSelections, config.worldbookSelections);
});

test('P2-03 dry-run maps real v45 fields, preserves unknown data and never imports secrets', () => {
    const extensionSettings = createExtensionSettings();
    const sourceBefore = structuredClone(extensionSettings);
    const current = createDefaultSettings();
    current.llm.apiKey = 'existing-v46-secret';
    current.fixtureUnknownRoot = { preserved: true };
    current.characterProfiles['character:aria.png'] = {
        displayName: 'Aria',
        enabled: true,
        promptLorebooks: ['Existing Book'],
        loraBindings: [],
        fixtureProfileField: 'preserved',
    };

    const plan = prepareV45Migration({
        extensionSettings,
        currentSettings: current,
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
        now: MIGRATION_TIME,
    });

    assert.equal(plan.available, true);
    assert.equal(plan.alreadyApplied, false);
    assert.equal(plan.nextSettings.automation.enabled, true);
    assert.equal(plan.nextSettings.automation.triggerTag, '[IMG_GEN]');
    assert.equal(plan.nextSettings.automation.queueDelay, 2000);
    assert.equal(plan.nextSettings.automation.retryDelay, 1500);
    assert.equal(plan.nextSettings.promptInjection.enabled, true);
    assert.equal(plan.nextSettings.promptInjection.enginePrompt, 'Selected engine prompt');
    assert.equal(plan.nextSettings.promptInjection.globalPrefix, 'v45 positive prefix');
    assert.equal(plan.nextSettings.llm.baseUrl, 'https://llm.example/v1');
    assert.equal(plan.nextSettings.llm.model, 'fixture-model');
    assert.equal(plan.nextSettings.llm.apiKey, 'existing-v46-secret');
    assert.equal(plan.nextSettings.fixtureUnknownRoot.preserved, true);
    assert.equal(
        plan.nextSettings.characterProfiles['character:aria.png'].fixtureProfileField,
        'preserved',
    );
    assert.deepEqual(
        plan.nextSettings.characterProfiles['character:aria.png'].promptLorebooks,
        ['Existing Book', 'Aria Lore', 'Shared Lore'],
    );
    assert.ok(plan.nextSettings.promptInjection.templates.some(
        item => item.name === 'Krea2_V3.1' && item.enginePrompt === 'Selected engine prompt',
    ));
    assert.ok(plan.skipped.some(item => item.path === 'llm.apiKey' && item.sensitive));
    assert.equal(JSON.stringify(plan.changes).includes('v45-source-secret'), false);
    assert.deepEqual(extensionSettings, sourceBefore);
});

test('P2-03 apply stores a redacted backup and repeated planning becomes a no-op', async () => {
    const extensionSettings = createExtensionSettings();
    let live = createDefaultSettings();
    live.llm.apiKey = 'keep-this-v46-key';
    live.comfyui.apiKey = 'keep-this-comfy-key';
    let persistCount = 0;
    const plan = prepareV45Migration({
        extensionSettings,
        currentSettings: live,
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
        now: MIGRATION_TIME,
    });

    const result = await applyV45MigrationPlan(plan, {
        getCurrentSettings: () => live,
        setCurrentSettings: settings => {
            live = settings;
        },
        persist: async () => {
            persistCount++;
        },
        now: MIGRATION_TIME,
    });

    assert.equal(result.noop, false);
    assert.equal(persistCount, 1);
    assert.equal(live.llm.apiKey, 'keep-this-v46-key');
    assert.equal(live.comfyui.apiKey, 'keep-this-comfy-key');
    assert.equal(live.migration.v45Backups.length, 1);
    assert.ok(result.backup.secretsOmitted >= 2);
    assert.equal(JSON.stringify(result.backup).includes('keep-this-v46-key'), false);
    assert.equal(JSON.stringify(result.backup).includes('keep-this-comfy-key'), false);

    const repeated = prepareV45Migration({
        extensionSettings,
        currentSettings: live,
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
        now: MIGRATION_TIME,
    });
    assert.equal(repeated.alreadyApplied, true);
    assert.equal(repeated.changes.length, 0);
});

test('P2-03 restores the exact pre-apply settings when persistence fails', async () => {
    const extensionSettings = createExtensionSettings();
    let live = createDefaultSettings();
    live.fixtureBeforeApply = { exact: true };
    const before = structuredClone(live);
    let persistCount = 0;
    const plan = prepareV45Migration({
        extensionSettings,
        currentSettings: live,
        now: MIGRATION_TIME,
    });

    await assert.rejects(
        applyV45MigrationPlan(plan, {
            getCurrentSettings: () => live,
            setCurrentSettings: settings => {
                live = settings;
            },
            persist: async () => {
                persistCount++;
                if (persistCount === 1) throw new Error('fixture save failed');
            },
            now: MIGRATION_TIME,
        }),
        error => (
            error instanceof V45MigrationError
            && error.code === 'V45_APPLY_FAILED'
            && error.rollbackSucceeded === true
        ),
    );

    assert.equal(persistCount, 2);
    assert.deepEqual(live, before);
});

test('P2-03 rollback restores backup data while retaining current v46 credentials', async () => {
    const extensionSettings = createExtensionSettings();
    let live = createDefaultSettings();
    live.promptInjection.globalPrefix = 'before migration';
    live.llm.apiKey = 'original-key';
    const plan = prepareV45Migration({
        extensionSettings,
        currentSettings: live,
        now: MIGRATION_TIME,
    });
    const applied = await applyV45MigrationPlan(plan, {
        getCurrentSettings: () => live,
        setCurrentSettings: settings => {
            live = settings;
        },
        persist: async () => {},
        now: MIGRATION_TIME,
    });

    live.llm.apiKey = 'new-current-key';
    live.promptInjection.globalPrefix = 'changed after migration';
    await rollbackV45Backup(applied.backup.id, {
        getCurrentSettings: () => live,
        setCurrentSettings: settings => {
            live = settings;
        },
        persist: async () => {},
        now: '2026-07-19T12:05:00.000Z',
    });

    assert.equal(live.promptInjection.globalPrefix, 'before migration');
    assert.equal(live.llm.apiKey, 'new-current-key');
    assert.equal(live.migration.lastRollbackAt, '2026-07-19T12:05:00.000Z');
    assert.equal(live.migration.v45Backups.length, 1);
});

function createExtensionSettings() {
    return {
        TavernHelper: {
            script: {
                scriptsRepository: [{
                    type: 'script',
                    value: {
                        id: 'legacy-updater',
                        name: '生图助手-自动从url更新',
                        enabled: false,
                        data: {},
                    },
                }],
            },
        },
        tavern_helper: {
            script: {
                scripts: [
                    {
                        type: 'script',
                        id: 'updater-script',
                        name: '生图助手-自动从url更新',
                        enabled: false,
                        data: { config: createV45Config({ enabled: false }) },
                    },
                    {
                        type: 'script',
                        id: 'installed-v45-script',
                        name: 'Trợ lý tạo ảnh - v45.1 (Tiếng Việt)',
                        enabled: true,
                        data: { config: createV45Config() },
                    },
                ],
            },
        },
    };
}

function createV45Config(overrides = {}) {
    return {
        enabled: true,
        startTag: '[IMG_GEN]',
        endTag: '[/IMG_GEN]',
        globalPrefix: 'v45 positive prefix',
        globalSuffix: 'v45 suffix',
        globalNegative: 'v45 negative',
        promptPresets: {
            Default: {
                prefix: 'preset prefix',
                suffix: '',
                negative: 'preset negative',
            },
        },
        activePreset: 'Default',
        injectEnabled: false,
        injectDepth: 0,
        injectRole: 'system',
        selectedTemplate: 'Krea2_V3.1',
        independentApiEnabled: true,
        independentApiHistoryCount: 6,
        independentApiDebounceMs: 1000,
        independentApiMinFloor: 1,
        independentApiCustomPrompt: '',
        generateIntervalSeconds: 2,
        autoSendGenRequest: true,
        retryCount: 3,
        retryDelaySeconds: 1.5,
        timeoutSeconds: 90,
        sequentialGeneration: true,
        streamingGeneration: true,
        llmConfig: {
            baseUrl: 'https://llm.example/v1',
            apiKey: 'v45-source-secret',
            model: 'fixture-model',
            maxTokens: 8192,
            temperature: 0.8,
            topP: 0.95,
        },
        apiPresets: {
            Default: {
                apiKey: 'v45-preset-secret',
            },
        },
        customTemplates: {
            Krea2_V3_OLD: 'Other engine prompt',
            'Krea2_V3.1': 'Selected engine prompt',
        },
        worldbookEnabled: true,
        worldbookSelections: {
            Aria: {
                'Aria Lore': ['1', '2'],
                'Shared Lore': { 3: true },
            },
            MissingCharacter: {
                'Unresolved Lore': ['7'],
            },
        },
        characters: [{
            name: 'Legacy tags',
            tags: 'white hair',
            enabled: true,
        }],
        imageModelConfig: {
            activeModel: '',
            configs: {},
        },
        videoEnabled: false,
        videoModelConfig: {
            activeModel: '',
            configs: {},
        },
        ...overrides,
    };
}
