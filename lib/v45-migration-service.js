/**
 * Tavern Helper v45.1 reader and transactional migration service.
 *
 * The installed Vietnamese image helper is a Tavern Helper script, not a
 * standalone SillyTavern extension namespace. All discovery is therefore
 * rooted in Tavern Helper's script registries and never evaluates script code.
 */

import { SCHEMA_VERSION } from './constants.js';
import {
    deepClone,
    validateNumber,
} from './schema.js';
import {
    mergePreservingUnknown,
    prepareCharacterProfile,
} from './lora-profile-editor.js';

export const V45_SOURCE_PATH = Object.freeze({
    CURRENT: 'tavern_helper.script.scripts',
    LEGACY: 'TavernHelper.script.scriptsRepository',
});

const SENSITIVE_KEY_PATTERN = /(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|authorization|credentials?|auth)$/i;
const SOURCE_NAME_PATTERN = /(?:trợ\s*lý\s*tạo\s*ảnh|生图助手|image\s*helper)/i;
const V45_VERSION_PATTERN = /(?:^|[^0-9])v?45(?:\.1)?(?:[^0-9]|$)/i;
const MAX_STORED_BACKUPS = 5;

export class V45MigrationError extends Error {
    constructor(message, options = {}) {
        super(message);
        this.name = 'V45MigrationError';
        this.code = options.code || 'V45_MIGRATION_ERROR';
        this.rollbackSucceeded = options.rollbackSucceeded ?? null;
        if (options.cause) this.cause = options.cause;
    }
}

/**
 * Find v45-like Tavern Helper scripts without evaluating their content.
 *
 * @param {object} extensionSettings
 * @returns {Array<object>}
 */
export function discoverV45Sources(extensionSettings) {
    if (!isObject(extensionSettings)) return [];

    const sources = [];
    const currentScripts = extensionSettings.tavern_helper?.script?.scripts;
    if (Array.isArray(currentScripts)) {
        currentScripts.forEach((script, index) => {
            const source = describeSource(script, {
                path: V45_SOURCE_PATH.CURRENT,
                index,
                config: script?.data?.config,
            });
            if (source) sources.push(source);
        });
    }

    const legacyScripts = extensionSettings.TavernHelper?.script?.scriptsRepository;
    if (Array.isArray(legacyScripts)) {
        legacyScripts.forEach((entry, index) => {
            const script = entry?.value;
            const source = describeSource(script, {
                path: V45_SOURCE_PATH.LEGACY,
                index,
                config: script?.data?.config,
            });
            if (source) sources.push(source);
        });
    }

    return sources.sort((left, right) => (
        right.score - left.score
        || Number(right.hasConfig) - Number(left.hasConfig)
        || left.index - right.index
    ));
}

/**
 * Read the best installed v45.1 config. Script content is deliberately ignored:
 * migration only accepts already persisted data.config.
 *
 * @param {object} extensionSettings
 * @returns {{ found: boolean, source: object|null, config: object|null, candidates: object[], warnings: string[] }}
 */
export function readV45Settings(extensionSettings) {
    const candidates = discoverV45Sources(extensionSettings);
    const selected = candidates.find(item => item.hasConfig) || null;
    const warnings = [];

    if (!selected) {
        if (candidates.length) {
            warnings.push('Đã thấy script tạo ảnh v45 nhưng chưa có data.config để đọc an toàn');
        } else {
            warnings.push('Không tìm thấy script Trợ lý tạo ảnh v45.1 trong Tavern Helper');
        }
        return {
            found: false,
            source: null,
            config: null,
            candidates: candidates.map(publicSourceDescriptor),
            warnings,
        };
    }

    const raw = getSourceConfig(extensionSettings, selected);
    if (!isObject(raw)) {
        warnings.push('Nguồn v45 đã thay đổi trong lúc đọc; vui lòng phân tích lại');
        return {
            found: false,
            source: null,
            config: null,
            candidates: candidates.map(publicSourceDescriptor),
            warnings,
        };
    }

    const source = publicSourceDescriptor(selected);
    if (!selected.versionMatched) {
        warnings.push(`Script "${safeName(selected.name)}" có schema tương thích nhưng tên không ghi rõ v45.1`);
    }

    return {
        found: true,
        source,
        config: deepClone(raw),
        candidates: candidates.map(publicSourceDescriptor),
        warnings,
    };
}

/**
 * Build a read-only migration plan.
 *
 * @param {object} options
 * @param {object} options.extensionSettings
 * @param {object} options.currentSettings
 * @param {Array} [options.characters]
 * @param {string} [options.now]
 * @returns {object}
 */
export function prepareV45Migration(options) {
    const read = readV45Settings(options?.extensionSettings);
    const current = isObject(options?.currentSettings)
        ? deepClone(options.currentSettings)
        : {};
    const now = options?.now || new Date().toISOString();

    if (!read.found) {
        return {
            available: false,
            alreadyApplied: false,
            source: null,
            fingerprint: null,
            baseFingerprint: fingerprintValue(current),
            changes: [],
            skipped: [],
            warnings: read.warnings,
            nextSettings: current,
        };
    }

    const sourceConfig = read.config;
    const sourceFingerprint = fingerprintValue(redactSensitive(sourceConfig).value);
    const applied = Array.isArray(current.migration?.appliedV45Fingerprints)
        ? current.migration.appliedV45Fingerprints
        : [];

    if (applied.includes(sourceFingerprint)) {
        return {
            available: true,
            alreadyApplied: true,
            source: read.source,
            fingerprint: sourceFingerprint,
            baseFingerprint: fingerprintValue(current),
            changes: [],
            skipped: [{
                path: 'migration',
                reason: 'Nguồn v45.1 này đã được áp dụng; chạy lại sẽ không nhân đôi dữ liệu',
            }],
            warnings: read.warnings,
            nextSettings: current,
        };
    }

    const next = deepClone(current);
    const changes = [];
    const skipped = [];
    const warnings = [...read.warnings];
    const set = (path, value, reason) => {
        if (value === undefined) return;
        const previous = getPath(next, path);
        if (equivalent(previous, value)) return;
        setPath(next, path, deepClone(value));
        changes.push({
            path,
            action: previous === undefined ? 'add' : 'replace',
            from: summarizeValue(previous),
            to: summarizeValue(value),
            reason,
        });
    };

    migrateAutomation(sourceConfig, set, skipped);
    migratePromptSettings(sourceConfig, next, set, skipped);
    migrateLlmSettings(sourceConfig, next, set, skipped);
    migrateWorldbookSelections(sourceConfig, next, options?.characters || [], changes, skipped, warnings);
    recordUnsupportedSections(sourceConfig, skipped);

    const migration = isObject(next.migration) ? next.migration : {};
    set('schemaVersion', SCHEMA_VERSION, 'Đảm bảo schema đích là v46');
    set('migration.migratedFrom', 'Tavern Helper v45.1', 'Ghi nguồn migration');
    set('migration.migratedAt', now, 'Ghi thời điểm chuẩn bị migration');
    set('migration.v45Source', read.source, 'Ghi provenance không chứa script content');
    set(
        'migration.appliedV45Fingerprints',
        [...new Set([...(migration.appliedV45Fingerprints || []), sourceFingerprint])],
        'Đánh dấu nguồn để migration lặp lại không nhân đôi dữ liệu',
    );

    return {
        available: true,
        alreadyApplied: false,
        source: read.source,
        fingerprint: sourceFingerprint,
        baseFingerprint: fingerprintValue(current),
        changes,
        skipped,
        warnings,
        nextSettings: next,
    };
}

/**
 * Apply a prepared plan with rollback if persistence fails.
 *
 * @param {object} plan
 * @param {object} adapter
 * @param {() => object} adapter.getCurrentSettings
 * @param {(settings: object) => void|Promise<void>} adapter.setCurrentSettings
 * @param {() => void|Promise<void>} adapter.persist
 * @param {string} [adapter.now]
 * @returns {Promise<{ settings: object, backup: object|null, noop: boolean }>}
 */
export async function applyV45MigrationPlan(plan, adapter) {
    validateAdapter(adapter);
    if (!plan?.available) {
        throw new V45MigrationError('Không có cấu hình v45.1 hợp lệ để áp dụng', {
            code: 'V45_SOURCE_MISSING',
        });
    }
    if (plan.alreadyApplied) {
        return {
            settings: deepClone(adapter.getCurrentSettings()),
            backup: null,
            noop: true,
        };
    }

    const previous = deepClone(adapter.getCurrentSettings());
    if (fingerprintValue(previous) !== plan.baseFingerprint) {
        throw new V45MigrationError('Cài đặt v46 đã thay đổi sau dry-run; vui lòng phân tích lại', {
            code: 'V45_PLAN_STALE',
        });
    }

    const backup = createMigrationBackup(previous, plan.source, adapter.now);
    const next = deepClone(plan.nextSettings);
    const history = Array.isArray(next.migration?.v45Backups)
        ? next.migration.v45Backups
        : [];
    next.migration = {
        ...(next.migration || {}),
        v45BackupKey: backup.id,
        v45Backups: [...history, backup].slice(-MAX_STORED_BACKUPS),
    };

    return commitWithRollback({
        previous,
        next,
        adapter,
        failureMessage: 'Không lưu được migration v45.1; cài đặt v46 trước đó đã được khôi phục',
        failureCode: 'V45_APPLY_FAILED',
        success: { settings: next, backup, noop: false },
    });
}

/**
 * Restore a stored redacted backup. Sensitive values are copied from current
 * settings because migration never imports or overwrites those fields.
 *
 * @param {string} backupId
 * @param {object} adapter
 * @returns {Promise<{ settings: object, backup: object, noop: boolean }>}
 */
export async function rollbackV45Backup(backupId, adapter) {
    validateAdapter(adapter);
    const current = deepClone(adapter.getCurrentSettings());
    const backups = Array.isArray(current.migration?.v45Backups)
        ? current.migration.v45Backups
        : [];
    const backup = backups.find(item => item?.id === backupId);
    if (!backup?.settings) {
        throw new V45MigrationError('Không tìm thấy backup v45.1 đã chọn', {
            code: 'V45_BACKUP_MISSING',
        });
    }

    const restored = restoreSensitiveValues(deepClone(backup.settings), current);
    restored.migration = {
        ...(restored.migration || {}),
        v45Backups: backups,
        v45BackupKey: backup.id,
        lastRollbackAt: adapter.now || new Date().toISOString(),
    };

    return commitWithRollback({
        previous: current,
        next: restored,
        adapter,
        failureMessage: 'Khôi phục backup thất bại; trạng thái trước thao tác đã được giữ lại',
        failureCode: 'V45_ROLLBACK_FAILED',
        success: { settings: restored, backup, noop: false },
    });
}

/**
 * Persist settings using the strongest save hook exposed by SillyTavern.
 *
 * @param {object} context
 */
export async function persistExtensionSettings(context) {
    if (typeof context?.saveSettings === 'function') {
        await context.saveSettings();
        return;
    }
    let scriptModule = null;
    try {
        scriptModule = await import('../../../../../script.js');
    } catch {
        // Unit-test fixtures and older SillyTavern builds may not expose the
        // module path. The context debounce hook remains a compatibility path.
    }
    if (typeof scriptModule?.saveSettings === 'function') {
        await scriptModule.saveSettings();
        return;
    }
    if (typeof context?.saveSettingsDebounced === 'function') {
        await context.saveSettingsDebounced();
        return;
    }
    throw new V45MigrationError('SillyTavern không cung cấp hàm lưu extension settings', {
        code: 'V45_PERSIST_UNAVAILABLE',
    });
}

/**
 * Create a portable backup with credentials removed.
 *
 * @param {object} settings
 * @param {object} source
 * @param {string} [now]
 * @returns {object}
 */
export function createMigrationBackup(settings, source, now) {
    const createdAt = now || new Date().toISOString();
    const redacted = redactSensitive(settings);
    if (redacted.value?.migration) {
        delete redacted.value.migration.v45Backups;
    }
    const suffix = fingerprintValue({
        createdAt,
        source,
        settings: redacted.value,
    }).slice(0, 8);
    return {
        id: `ih46_v45_backup_${createdAt.replace(/[^0-9]/g, '').slice(0, 14)}_${suffix}`,
        createdAt,
        source: deepClone(source),
        secretsOmitted: redacted.omitted,
        settings: redacted.value,
    };
}

/**
 * Recursively remove credential-like fields.
 *
 * @param {*} value
 * @returns {{ value: *, omitted: number }}
 */
export function redactSensitive(value) {
    let omitted = 0;
    const visit = input => {
        if (Array.isArray(input)) return input.map(visit);
        if (!isObject(input)) return input;
        const output = {};
        for (const [key, child] of Object.entries(input)) {
            if (SENSITIVE_KEY_PATTERN.test(key)) {
                omitted++;
                continue;
            }
            output[key] = visit(child);
        }
        return output;
    };
    return { value: visit(deepClone(value)), omitted };
}

function describeSource(script, options) {
    if (!isObject(script)) return null;
    const name = String(script.name || '').trim();
    const config = options.config;
    const signatureMatched = hasV45ConfigSignature(config);
    const nameMatched = SOURCE_NAME_PATTERN.test(name);
    const versionMatched = V45_VERSION_PATTERN.test(name);
    if (!nameMatched && !signatureMatched) return null;

    let score = 0;
    if (options.path === V45_SOURCE_PATH.CURRENT) score += 30;
    if (nameMatched) score += 30;
    if (versionMatched) score += 40;
    if (signatureMatched) score += 50;
    if (/trợ\s*lý\s*tạo\s*ảnh/i.test(name)) score += 20;
    if (script.enabled) score += 5;

    return {
        path: options.path,
        index: options.index,
        id: typeof script.id === 'string' ? script.id : null,
        name: safeName(name),
        enabled: Boolean(script.enabled),
        hasConfig: isObject(config),
        signatureMatched,
        versionMatched,
        score,
    };
}

function publicSourceDescriptor(source) {
    return {
        path: source.path,
        index: source.index,
        id: source.id,
        name: source.name,
        enabled: source.enabled,
        hasConfig: source.hasConfig,
        versionMatched: source.versionMatched,
    };
}

function getSourceConfig(extensionSettings, source) {
    if (source.path === V45_SOURCE_PATH.CURRENT) {
        return extensionSettings.tavern_helper?.script?.scripts?.[source.index]?.data?.config;
    }
    return extensionSettings.TavernHelper?.script?.scriptsRepository?.[source.index]?.value?.data?.config;
}

function hasV45ConfigSignature(config) {
    if (!isObject(config)) return false;
    const keys = [
        'startTag',
        'endTag',
        'globalPrefix',
        'independentApiEnabled',
        'worldbookSelections',
        'streamingGeneration',
        'apiPresets',
    ];
    return keys.filter(key => key in config).length >= 4;
}

function migrateAutomation(source, set, skipped) {
    if (typeof source.enabled === 'boolean' || typeof source.autoSendGenRequest === 'boolean') {
        set(
            'automation.enabled',
            Boolean(source.enabled && source.autoSendGenRequest !== false),
            'Giữ trạng thái tự động gửi yêu cầu tạo ảnh của v45',
        );
    }
    if (typeof source.startTag === 'string' && source.startTag.trim()) {
        set('automation.triggerTag', source.startTag.trim(), 'Di chuyển start tag');
    }
    if (typeof source.endTag === 'string' && source.endTag.trim()) {
        set('automation.endTag', source.endTag.trim(), 'Di chuyển end tag');
    }
    if (typeof source.streamingGeneration === 'boolean') {
        set('automation.streamingGeneration', source.streamingGeneration, 'Di chuyển streaming generation');
    }
    if (Number.isFinite(Number(source.generateIntervalSeconds))) {
        set(
            'automation.queueDelay',
            Math.max(0, Number(source.generateIntervalSeconds) * 1000),
            'Đổi khoảng cách hàng đợi từ giây sang mili giây',
        );
    }
    if (Number.isFinite(Number(source.retryCount))) {
        const retryCount = validateNumber(source.retryCount, 0, 10, 1);
        set('automation.retryCount', retryCount, 'Di chuyển số lần retry');
        set('automation.retryOnError', retryCount > 0, 'Suy ra công tắc retry từ retryCount');
    }
    if (Number.isFinite(Number(source.retryDelaySeconds))) {
        set(
            'automation.retryDelay',
            Math.max(0, Number(source.retryDelaySeconds) * 1000),
            'Đổi retry delay từ giây sang mili giây',
        );
    }
    if (source.sequentialGeneration !== undefined) {
        skipped.push({
            path: 'sequentialGeneration',
            reason: 'v46 luôn xử lý multi-block tuần tự nên không cần công tắc riêng',
        });
    }
}

function migratePromptSettings(source, next, set, skipped) {
    if (typeof source.independentApiEnabled === 'boolean') {
        set('promptInjection.enabled', source.independentApiEnabled, 'Di chuyển Independent Prompt Engine');
    } else if (typeof source.injectEnabled === 'boolean') {
        set('promptInjection.enabled', source.injectEnabled, 'Di chuyển prompt injection');
    }
    if (Number.isFinite(Number(source.injectDepth))) {
        set('promptInjection.depth', Math.max(0, Number(source.injectDepth)), 'Di chuyển injection depth');
    }
    if (typeof source.injectRole === 'string' && source.injectRole) {
        set('promptInjection.role', source.injectRole, 'Di chuyển injection role');
    }
    if (Number.isFinite(Number(source.independentApiHistoryCount))) {
        set(
            'promptInjection.historyCount',
            validateNumber(source.independentApiHistoryCount, 1, 100, 4),
            'Di chuyển số tin nhắn lịch sử',
        );
    }
    if (typeof source.globalPrefix === 'string') {
        set('promptInjection.globalPrefix', source.globalPrefix, 'Di chuyển positive prefix');
    }
    if (typeof source.globalSuffix === 'string') {
        set('promptInjection.globalSuffix', source.globalSuffix, 'Di chuyển positive suffix');
    }
    if (typeof source.globalNegative === 'string') {
        set('promptInjection.negativePrefix', source.globalNegative, 'Di chuyển negative prompt chung');
    }

    const templates = buildPromptTemplates(source, next.promptInjection?.templates || []);
    if (templates.items.length) {
        set('promptInjection.templates', templates.items, `Di chuyển ${templates.imported} template/preset không trùng ID`);
    }
    if (templates.activeId) {
        set('promptInjection.activeTemplateId', templates.activeId, 'Giữ template v45 đang chọn');
    }

    const enginePrompt = selectEnginePrompt(source);
    if (enginePrompt) {
        set('promptInjection.enginePrompt', enginePrompt, 'Di chuyển prompt hệ thống của Independent LLM');
    }

    if (source.independentApiDebounceMs !== undefined) {
        skipped.push({
            path: 'independentApiDebounceMs',
            reason: 'v46 chưa có debounce riêng cho Independent LLM',
        });
    }
    if (source.independentApiMinFloor !== undefined) {
        skipped.push({
            path: 'independentApiMinFloor',
            reason: 'v46 dùng paragraph insertion contract thay cho ngưỡng floor của v45',
        });
    }
}

function migrateLlmSettings(source, next, set, skipped) {
    const activePreset = isObject(source.apiPresets)
        ? source.apiPresets[source.activePreset]
        : null;
    const llm = isObject(source.llmConfig)
        ? source.llmConfig
        : (isObject(activePreset) ? activePreset : {});

    if (typeof source.independentApiEnabled === 'boolean') {
        set('llm.enabled', source.independentApiEnabled, 'Di chuyển công tắc Independent API');
    }
    if (typeof llm.baseUrl === 'string' && llm.baseUrl.trim()) {
        set('llm.baseUrl', llm.baseUrl.trim(), 'Di chuyển base URL LLM');
    }
    if (typeof llm.model === 'string') {
        set('llm.model', llm.model, 'Di chuyển model LLM');
    }
    if (Number.isFinite(Number(llm.maxTokens))) {
        set('llm.maxTokens', validateNumber(llm.maxTokens, 1, 65536, 4096), 'Di chuyển max tokens');
    }
    if (Number.isFinite(Number(llm.temperature))) {
        set('llm.temperature', validateNumber(llm.temperature, 0, 2, 0.7), 'Di chuyển temperature');
    }
    if (Number.isFinite(Number(llm.topP))) {
        set('llm.topP', validateNumber(llm.topP, 0, 1, 1), 'Di chuyển top P');
    }
    if (Number.isFinite(Number(source.timeoutSeconds))) {
        set(
            'llm.timeout',
            validateNumber(Number(source.timeoutSeconds) * 1000, 1000, 120000, 120000),
            'Đổi timeout từ giây sang mili giây',
        );
    }

    const sourceHasSecret = (
        typeof llm.apiKey === 'string' && llm.apiKey.length > 0
    ) || Object.values(isObject(source.apiPresets) ? source.apiPresets : {}).some(
        preset => typeof preset?.apiKey === 'string' && preset.apiKey.length > 0,
    );
    if (sourceHasSecret) {
        skipped.push({
            path: 'llm.apiKey',
            reason: 'API key v45 bị loại khỏi migration; API key v46 hiện tại được giữ nguyên',
            sensitive: true,
        });
    }

    // Explicitly preserve a current v46 credential even if future mappings grow.
    if (next.llm && typeof next.llm.apiKey === 'string') {
        setPath(next, 'llm.apiKey', next.llm.apiKey);
    }
}

function migrateWorldbookSelections(source, next, characters, changes, skipped, warnings) {
    const selections = source.worldbookSelections;
    if (!isObject(selections) || !Object.keys(selections).length) return;

    const profiles = isObject(next.characterProfiles)
        ? deepClone(next.characterProfiles)
        : {};
    const unresolved = isObject(next.migration?.legacyUnresolvedProfiles)
        ? deepClone(next.migration.legacyUnresolvedProfiles)
        : {};
    let migrated = 0;

    for (const [characterName, books] of Object.entries(selections)) {
        if (!isObject(books)) {
            skipped.push({
                path: `worldbookSelections.${safeName(characterName)}`,
                reason: 'Selection không phải object book → entry UID',
            });
            continue;
        }
        const bookNames = Object.entries(books)
            .filter(([, entrySelection]) => selectionHasEntries(entrySelection))
            .map(([bookName]) => bookName)
            .filter(Boolean);
        if (!bookNames.length) continue;

        const character = resolveCharacterByName(characterName, characters);
        if (!character?.avatar) {
            unresolved[characterName] = deepClone(books);
            warnings.push(`Không xác định được avatar cho "${safeName(characterName)}"; giữ trong legacyUnresolvedProfiles`);
            continue;
        }

        const key = `character:${character.avatar}`;
        const currentProfile = prepareCharacterProfile(profiles[key], character.name || characterName);
        const promptLorebooks = uniqueNames([
            ...(currentProfile.promptLorebooks || []),
            ...bookNames,
        ]);
        profiles[key] = mergePreservingUnknown(currentProfile, { promptLorebooks });
        migrated++;
    }

    if (migrated || !equivalent(next.characterProfiles, profiles)) {
        const previous = next.characterProfiles;
        next.characterProfiles = profiles;
        changes.push({
            path: 'characterProfiles',
            action: 'merge',
            from: summarizeValue(previous),
            to: summarizeValue(profiles),
            reason: `Gộp Lorebook v45 cho ${migrated} hồ sơ nhân vật theo avatar`,
        });
    }
    if (!equivalent(next.migration?.legacyUnresolvedProfiles, unresolved)) {
        setPath(next, 'migration.legacyUnresolvedProfiles', unresolved);
        changes.push({
            path: 'migration.legacyUnresolvedProfiles',
            action: 'merge',
            from: 'dữ liệu legacy hiện tại',
            to: `${Object.keys(unresolved).length} hồ sơ chưa xác định`,
            reason: 'Không bỏ dữ liệu Worldbook khi chưa ghép được tên với avatar',
        });
    }
    skipped.push({
        path: 'worldbookSelections.*.*.entryUids',
        reason: 'v46 chọn Lorebook theo book; UID entry vẫn được giữ trong legacyUnresolvedProfiles khi chưa resolve',
    });
}

function recordUnsupportedSections(source, skipped) {
    if (Array.isArray(source.characters) && source.characters.length) {
        skipped.push({
            path: 'characters',
            reason: `v46 chưa có character tag table tương đương; bỏ qua ${source.characters.length} mục`,
        });
    }
    if (isObject(source.imageModelConfig) && Object.keys(source.imageModelConfig.configs || {}).length) {
        skipped.push({
            path: 'imageModelConfig',
            reason: 'Model connector v45 không tương thích trực tiếp với ComfyUI workflow registry của v46',
        });
    }
    if (source.videoEnabled || Object.keys(source.videoModelConfig?.configs || {}).length) {
        skipped.push({
            path: 'videoModelConfig',
            reason: 'Video backend chưa thuộc phạm vi v46.3',
        });
    }
    if (source.useDirectConnector) {
        skipped.push({
            path: 'useDirectConnector',
            reason: 'v46 chỉ dùng ComfyUI adapter đã kiểm chứng, không nhập direct connector',
        });
    }
}

function buildPromptTemplates(source, existingTemplates) {
    const items = Array.isArray(existingTemplates)
        ? existingTemplates.map(deepClone)
        : [];
    let imported = 0;
    let activeId = null;

    const upsert = template => {
        const index = items.findIndex(item => item?.id === template.id);
        if (index >= 0) {
            items[index] = mergePreservingUnknown(items[index], template);
        } else {
            items.push(template);
            imported++;
        }
    };

    if (isObject(source.promptPresets)) {
        for (const [name, preset] of Object.entries(source.promptPresets)) {
            if (!isObject(preset)) continue;
            const id = deterministicTemplateId('preset', name);
            upsert({
                id,
                name: `v45 preset — ${safeName(name)}`,
                enginePrompt: '',
                globalPrefix: String(preset.prefix || ''),
                globalSuffix: String(preset.suffix || ''),
                negativePrefix: String(preset.negative || ''),
                migratedFrom: 'v45.promptPresets',
            });
            if (name === source.activePreset) activeId = id;
        }
    }

    if (isObject(source.customTemplates)) {
        for (const [name, template] of Object.entries(source.customTemplates)) {
            const enginePrompt = serializePromptTemplate(template);
            if (!enginePrompt) continue;
            const id = deterministicTemplateId('engine', name);
            upsert({
                id,
                name: safeName(name),
                enginePrompt,
                globalPrefix: String(source.globalPrefix || ''),
                globalSuffix: String(source.globalSuffix || ''),
                negativePrefix: String(source.globalNegative || ''),
                migratedFrom: 'v45.customTemplates',
            });
            if (name === source.selectedTemplate) activeId = id;
        }
    }

    return { items, imported, activeId };
}

function selectEnginePrompt(source) {
    const selected = isObject(source.customTemplates)
        ? serializePromptTemplate(source.customTemplates[source.selectedTemplate])
        : '';
    if (selected) return selected;
    if (typeof source.independentApiCustomPrompt === 'string' && source.independentApiCustomPrompt.trim()) {
        return source.independentApiCustomPrompt;
    }
    return serializePromptTemplate(source.indepGenTemplateV2);
}

function serializePromptTemplate(template) {
    if (typeof template === 'string') return template;
    if (!Array.isArray(template)) return '';
    return template
        .filter(item => item && typeof item.content === 'string')
        .map(item => `${String(item.role || 'system').toUpperCase()}:\n${item.content}`)
        .join('\n\n');
}

async function commitWithRollback(options) {
    await options.adapter.setCurrentSettings(deepClone(options.next));
    try {
        await options.adapter.persist();
        return options.success;
    } catch (cause) {
        let rollbackSucceeded = false;
        try {
            await options.adapter.setCurrentSettings(deepClone(options.previous));
            await options.adapter.persist();
            rollbackSucceeded = true;
        } catch {
            rollbackSucceeded = false;
        }
        throw new V45MigrationError(options.failureMessage, {
            code: options.failureCode,
            cause,
            rollbackSucceeded,
        });
    }
}

function restoreSensitiveValues(target, current) {
    if (!isObject(current) || !isObject(target)) return target;
    for (const [key, value] of Object.entries(current)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
            target[key] = deepClone(value);
            continue;
        }
        if (isObject(value)) {
            if (!isObject(target[key])) target[key] = {};
            restoreSensitiveValues(target[key], value);
        }
    }
    return target;
}

function validateAdapter(adapter) {
    if (
        typeof adapter?.getCurrentSettings !== 'function'
        || typeof adapter?.setCurrentSettings !== 'function'
        || typeof adapter?.persist !== 'function'
    ) {
        throw new TypeError('Migration adapter requires getCurrentSettings, setCurrentSettings and persist');
    }
}

function resolveCharacterByName(name, characters) {
    if (!Array.isArray(characters)) return null;
    const normalized = String(name || '').trim().toLocaleLowerCase();
    return characters.find(character => (
        character?.name
        && character.name.trim().toLocaleLowerCase() === normalized
    )) || null;
}

function selectionHasEntries(selection) {
    if (Array.isArray(selection)) return selection.length > 0;
    if (isObject(selection)) return Object.values(selection).some(Boolean);
    return Boolean(selection);
}

function uniqueNames(values) {
    const seen = new Set();
    const output = [];
    for (const value of values) {
        const name = typeof value === 'string'
            ? value.trim()
            : String(value?.name ?? value?.bookName ?? '').trim();
        const normalized = name.toLocaleLowerCase();
        if (!name || seen.has(normalized)) continue;
        seen.add(normalized);
        output.push(name);
    }
    return output;
}

function deterministicTemplateId(type, name) {
    return `v45_${type}_${fingerprintValue(String(name)).slice(0, 10)}`;
}

function summarizeValue(value) {
    if (value === undefined) return 'chưa có';
    if (value === null) return 'null';
    if (typeof value === 'string') return `chuỗi ${value.length} ký tự`;
    if (typeof value === 'boolean' || typeof value === 'number') return String(value);
    if (Array.isArray(value)) return `danh sách ${value.length} mục`;
    if (isObject(value)) return `object ${Object.keys(value).length} trường`;
    return typeof value;
}

function safeName(value) {
    return String(value || '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .slice(0, 120);
}

function redactForStableJson(value) {
    if (Array.isArray(value)) return value.map(redactForStableJson);
    if (!isObject(value)) return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map(key => [key, redactForStableJson(value[key])]),
    );
}

function fingerprintValue(value) {
    const text = JSON.stringify(redactForStableJson(value));
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index++) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function equivalent(left, right) {
    return JSON.stringify(redactForStableJson(left)) === JSON.stringify(redactForStableJson(right));
}

function getPath(object, path) {
    return path.split('.').reduce((value, key) => value?.[key], object);
}

function setPath(object, path, value) {
    const keys = path.split('.');
    let target = object;
    for (let index = 0; index < keys.length - 1; index++) {
        const key = keys[index];
        if (!isObject(target[key])) target[key] = {};
        target = target[key];
    }
    target[keys.at(-1)] = value;
}

function isObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
