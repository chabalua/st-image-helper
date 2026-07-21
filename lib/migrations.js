/**
 * Image Helper v46 — Migrations
 * Pure migration functions from v45 settings to v46 schema.
 *
 * Design principles:
 * - All functions are pure: input → output, no mutations
 * - Deep-clone inputs before any transformation
 * - Never log or export credentials/API keys
 * - Unresolvable name-keyed profiles → legacyUnresolvedProfiles
 * - Migration report tracks every transformation for debugging
 */

import { SCHEMA_VERSION, V45_SETTINGS_KEY, V45_SCRIPT_NAME, LORA_TRIGGER } from './constants.js';
import {
    createDefaultSettings, createCharacterProfile, createLoraBinding,
    deepClone, validateStrength, validatePriority, generateId,
} from './schema.js';
import { readV45Settings } from './v45-migration-service.js';

/**
 * @typedef {object} MigrationReport
 * @property {boolean} success - Whether migration completed without fatal errors
 * @property {string} fromVersion - Source version identifier
 * @property {string} toVersion - Target version identifier
 * @property {string[]} steps - List of migration steps performed
 * @property {string[]} warnings - Non-fatal issues encountered
 * @property {string[]} errors - Fatal errors encountered
 * @property {number} profilesMigrated - Count of character profiles migrated
 * @property {number} profilesUnresolved - Count of profiles that couldn't be keyed by avatar
 * @property {number} lorasMigrated - Count of LoRA bindings migrated
 * @property {number} workflowsMigrated - Count of workflows migrated
 * @property {string} migratedAt - ISO timestamp
 */

/**
 * Migrate v45 settings to v46 schema.
 *
 * This is a pure function: it deep-clones the input and returns a new
 * settings object without mutating the original.
 *
 * @param {object} oldConfig - The v45 settings object
 * @param {Array} [characters] - Optional characters array from context for avatar resolution
 * @returns {{ settings: object, report: MigrationReport }}
 */
export function migrateV45ToV46(oldConfig, characters) {
    const report = _createReport();

    if (!oldConfig || typeof oldConfig !== 'object') {
        report.errors.push('Dữ liệu cấu hình v45 không hợp lệ hoặc rỗng');
        report.success = false;
        return { settings: createDefaultSettings(), report };
    }

    // Step 1: Start from defaults, deep-clone old config
    const source = deepClone(oldConfig);
    const settings = createDefaultSettings();
    report.steps.push('Khởi tạo cấu hình v46 mặc định');

    // Step 2: Migrate ComfyUI connection settings
    _migrateComfyUI(source, settings, report);

    // Step 3: Migrate character profiles (worldbookSelections → characterProfiles)
    _migrateCharacterProfiles(source, settings, characters || [], report);

    // Step 4: Migrate global LoRAs (defaultParams.loras)
    _migrateGlobalLoras(source, settings, report);

    // Step 5: Migrate saved workflows
    _migrateWorkflows(source, settings, report);

    // Step 6: Migrate generation defaults
    _migrateGenerationDefaults(source, settings, report);

    // Step 7: Migrate custom templates
    _migrateCustomTemplates(source, settings, report);

    // Step 8: Set migration metadata
    settings.schemaVersion = SCHEMA_VERSION;
    settings.migration = {
        migratedFrom: 'v45',
        migratedAt: new Date().toISOString(),
        legacyUnresolvedProfiles: settings.migration?.legacyUnresolvedProfiles || {},
        v45BackupKey: `${V45_SETTINGS_KEY}_backup_${Date.now()}`,
    };
    report.steps.push('Đã ghi metadata migration');

    report.migratedAt = settings.migration.migratedAt;
    report.success = report.errors.length === 0;

    return { settings, report };
}

/**
 * Detect v45 settings in SillyTavern's extension_settings.
 *
 * Looks for the known v45 key in the provided extensionSettings object.
 * Returns the v45 config object if found, null otherwise.
 *
 * @param {object} extensionSettings - SillyTavern's extension_settings object
 * @returns {object|null} The v45 configuration, or null
 */
export function detectV45Settings(extensionSettings) {
    if (!extensionSettings || typeof extensionSettings !== 'object') return null;

    // Compatibility with early standalone builds.
    if (extensionSettings[V45_SETTINGS_KEY] && typeof extensionSettings[V45_SETTINGS_KEY] === 'object') {
        return extensionSettings[V45_SETTINGS_KEY];
    }

    // Fallback: check by script name (some installations use this)
    if (extensionSettings[V45_SCRIPT_NAME] && typeof extensionSettings[V45_SCRIPT_NAME] === 'object') {
        return extensionSettings[V45_SCRIPT_NAME];
    }

    // Authoritative installed v45.1 is a Tavern Helper script whose persisted
    // settings live in script.data.config.
    return readV45Settings(extensionSettings).config;
}

/**
 * Check whether migration is needed for the given settings.
 *
 * @param {object} settings - Current settings object (may be v45, v46, or absent)
 * @returns {boolean} True if settings are missing schemaVersion or it's < 46
 */
export function isMigrationNeeded(settings) {
    if (!settings || typeof settings !== 'object') return true;

    const version = settings.schemaVersion;
    if (version == null || typeof version !== 'number') return true;

    return version < SCHEMA_VERSION;
}

// ─── Private migration steps ─────────────────────────────────────────

/**
 * Create a blank migration report.
 * @returns {MigrationReport}
 */
function _createReport() {
    return {
        success: true,
        fromVersion: 'v45',
        toVersion: `v${SCHEMA_VERSION}`,
        steps: [],
        warnings: [],
        errors: [],
        profilesMigrated: 0,
        profilesUnresolved: 0,
        lorasMigrated: 0,
        workflowsMigrated: 0,
        migratedAt: '',
    };
}

/**
 * Migrate ComfyUI connection settings.
 * Credentials are NOT copied — they must be re-entered.
 */
function _migrateComfyUI(source, settings, report) {
    const conn = source.comfyuiConnection || source.comfyui || source.connection || {};

    if (conn.host && typeof conn.host === 'string') settings.comfyui.host = conn.host;
    if (typeof conn.port === 'number') settings.comfyui.port = conn.port;
    if (conn.protocol && typeof conn.protocol === 'string') settings.comfyui.protocol = conn.protocol;
    if (typeof conn.timeout === 'number' && conn.timeout > 0) settings.comfyui.timeout = conn.timeout;

    // SECURITY: Explicitly do not copy API keys or credentials
    report.steps.push('Di chuyển cài đặt kết nối ComfyUI (đã lược bỏ thông tin xác thực)');
}

/**
 * Migrate worldbookSelections (name-keyed) → characterProfiles (avatar-keyed).
 * Names that cannot be resolved to an avatar go to legacyUnresolvedProfiles.
 */
function _migrateCharacterProfiles(source, settings, characters, report) {
    const selections = source.worldbookSelections || source.characterWorldbooks || {};

    if (typeof selections !== 'object' || Object.keys(selections).length === 0) {
        report.steps.push('Không tìm thấy dữ liệu worldbookSelections để di chuyển');
        return;
    }

    const charArray = Array.isArray(characters) ? characters : [];
    const unresolved = {};

    for (const [nameKey, profileData] of Object.entries(selections)) {
        if (!profileData) continue;

        // Try to resolve name to avatar key
        const avatar = _resolveNameToAvatar(nameKey, charArray);

        if (avatar) {
            const profileKey = `character:${avatar}`;
            const profile = createCharacterProfile(nameKey);

            // Migrate lorebook selections
            if (Array.isArray(profileData.selectedBooks)) {
                profile.promptLorebooks = profileData.selectedBooks.filter(
                    b => b && typeof b === 'string',
                );
            } else if (profileData.selectedBooks && typeof profileData.selectedBooks === 'object') {
                profile.promptLorebooks = Object.keys(profileData.selectedBooks).filter(
                    k => profileData.selectedBooks[k],
                );
            }

            // Migrate character-specific LoRA bindings (if any in v45)
            if (Array.isArray(profileData.loras)) {
                for (const oldLora of profileData.loras) {
                    if (!oldLora) continue;
                    const binding = _migrateLoraBinding(oldLora);
                    if (binding) {
                        profile.loraBindings.push(binding);
                        report.lorasMigrated++;
                    }
                }
            }

            settings.characterProfiles[profileKey] = profile;
            report.profilesMigrated++;
        } else {
            // Cannot resolve — store in legacy unresolved
            unresolved[nameKey] = deepClone(profileData);
            report.profilesUnresolved++;
            report.warnings.push(`Không thể xác định avatar cho nhân vật "${_sanitizeName(nameKey)}" — lưu vào legacyUnresolvedProfiles`);
        }
    }

    settings.migration.legacyUnresolvedProfiles = unresolved;
    report.steps.push(`Di chuyển ${report.profilesMigrated} hồ sơ nhân vật, ${report.profilesUnresolved} chưa xác định`);
}

/**
 * Migrate defaultParams.loras → globalLoras.
 * v45 global LoRAs become global LoRAs in v46 (NOT character-specific).
 */
function _migrateGlobalLoras(source, settings, report) {
    const defaultParams = source.defaultParams || source.generationDefaults || {};
    const oldLoras = defaultParams.loras || source.globalLoras || [];

    if (!Array.isArray(oldLoras) || oldLoras.length === 0) {
        report.steps.push('Không có LoRA toàn cục để di chuyển');
        return;
    }

    for (const oldLora of oldLoras) {
        if (!oldLora) continue;
        const binding = _migrateLoraBinding(oldLora);
        if (binding) {
            settings.globalLoras.push(binding);
            report.lorasMigrated++;
        }
    }

    report.steps.push(`Di chuyển ${settings.globalLoras.length} LoRA toàn cục`);
}

/**
 * Migrate saved workflows.
 */
function _migrateWorkflows(source, settings, report) {
    const workflows = source.savedWorkflows || source.workflows || {};

    if (typeof workflows !== 'object') {
        report.steps.push('Không có workflow để di chuyển');
        return;
    }

    let count = 0;
    for (const [key, wf] of Object.entries(workflows)) {
        if (!wf) continue;

        const id = generateId();
        settings.workflows[id] = {
            id,
            name: wf.name || wf.displayName || key,
            workflow: wf.workflow || wf.json || wf,
            parameterMap: wf.parameterMap || wf.mappings || {},
            loraSlots: Array.isArray(wf.loraSlots) ? wf.loraSlots : [],
            createdAt: wf.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        count++;
    }

    // Preserve active workflow reference
    if (source.activeWorkflow || source.selectedWorkflow) {
        const activeName = source.activeWorkflow || source.selectedWorkflow;
        // Try to find the migrated workflow by name
        const match = Object.values(settings.workflows).find(w => w.name === activeName);
        if (match) settings.activeWorkflowId = match.id;
    }

    report.workflowsMigrated = count;
    report.steps.push(`Di chuyển ${count} workflow`);
}

/**
 * Migrate generation defaults (prompt, dimensions, sampler, etc.).
 */
function _migrateGenerationDefaults(source, settings, report) {
    const defaults = source.defaultParams || source.generationDefaults || {};

    if (typeof defaults.prompt === 'string') settings.generation.prompt = defaults.prompt;
    if (typeof defaults.negativePrompt === 'string') settings.generation.negativePrompt = defaults.negativePrompt;
    if (typeof defaults.negative_prompt === 'string') settings.generation.negativePrompt = defaults.negative_prompt;
    if (typeof defaults.width === 'number') settings.generation.width = defaults.width;
    if (typeof defaults.height === 'number') settings.generation.height = defaults.height;
    if (typeof defaults.steps === 'number') settings.generation.steps = defaults.steps;
    if (typeof defaults.cfg === 'number') settings.generation.cfg = defaults.cfg;
    if (typeof defaults.cfg_scale === 'number') settings.generation.cfg = defaults.cfg_scale;
    if (typeof defaults.seed === 'number') settings.generation.seed = defaults.seed;
    if (typeof defaults.sampler === 'string') settings.generation.sampler = defaults.sampler;
    if (typeof defaults.sampler_name === 'string') settings.generation.sampler = defaults.sampler_name;
    if (typeof defaults.scheduler === 'string') settings.generation.scheduler = defaults.scheduler;
    if (typeof defaults.batchSize === 'number') settings.generation.batchSize = defaults.batchSize;
    if (typeof defaults.batch_size === 'number') settings.generation.batchSize = defaults.batch_size;
    if (typeof source.startTag === 'string' && source.startTag) {
        settings.automation.triggerTag = source.startTag;
    }
    if (typeof source.endTag === 'string' && source.endTag) {
        settings.automation.endTag = source.endTag;
    }
    if (typeof source.streamingGeneration === 'boolean') {
        settings.automation.streamingGeneration = source.streamingGeneration;
    }
    if (Number.isFinite(Number(source.generateIntervalSeconds))) {
        settings.automation.queueDelay = Math.max(0, Number(source.generateIntervalSeconds) * 1000);
    }

    report.steps.push('Di chuyển tham số tạo ảnh mặc định');
}

/**
 * Migrate custom templates (prompt templates, etc.).
 */
function _migrateCustomTemplates(source, settings, report) {
    // v45 might store custom prompt templates
    const templates = source.customTemplates || source.promptTemplates;
    if (!templates) {
        report.steps.push('Không có template tùy chỉnh để di chuyển');
        return;
    }

    // Store in promptInjection.template if it's a string
    if (typeof templates === 'string') {
        settings.promptInjection.template = templates;
    } else if (typeof templates === 'object' && templates.default) {
        settings.promptInjection.template = String(templates.default);
    }

    report.steps.push('Di chuyển template tùy chỉnh');
}

// ─── Utility helpers ─────────────────────────────────────────────────

/**
 * Try to resolve a character display name to an avatar key.
 * @param {string} name - Character display name from v45
 * @param {Array} characters - Characters array from context
 * @returns {string|null} Avatar key or null
 */
function _resolveNameToAvatar(name, characters) {
    if (!name || !Array.isArray(characters)) return null;

    // Exact match first
    const exact = characters.find(c => c && c.name === name);
    if (exact?.avatar) return exact.avatar;

    // Case-insensitive match
    const lower = name.toLowerCase();
    const ci = characters.find(c => c && c.name && c.name.toLowerCase() === lower);
    if (ci?.avatar) return ci.avatar;

    return null;
}

/**
 * Migrate a single v45 LoRA entry to a v46 binding.
 * @param {object} oldLora - v45 LoRA object
 * @returns {object|null} v46 LoRA binding or null
 */
function _migrateLoraBinding(oldLora) {
    const name = oldLora.name || oldLora.filename || oldLora.file || '';
    if (!name) return null;

    return createLoraBinding({
        triggerType: oldLora.triggerType || LORA_TRIGGER.CHARACTER,
        loraName: name,
        modelStrength: validateStrength(oldLora.modelStrength ?? oldLora.model_strength ?? oldLora.strength ?? 1.0),
        clipStrength: validateStrength(oldLora.clipStrength ?? oldLora.clip_strength ?? 1.0),
        priority: validatePriority(oldLora.priority ?? 100),
        strategy: oldLora.strategy || undefined,
        bookId: oldLora.bookId || oldLora.book_id || null,
        entryUid: oldLora.entryUid || oldLora.entry_uid || null,
    });
}

/**
 * Sanitize a name for log output (prevent injection).
 * @param {string} name
 * @returns {string}
 */
function _sanitizeName(name) {
    if (!name || typeof name !== 'string') return '(empty)';
    // Remove control characters and limit length
    return name.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 100);
}
