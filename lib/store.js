/**
 * Image Helper v46 — Settings Store
 * Manages settings persistence through SillyTavern's extension_settings system.
 * Provides reactive access with change notification.
 */

import { EXT_SETTINGS_KEY } from './constants.js';
import {
    createDefaultSettings,
    deepClone,
    normalizeGenerationSettings,
    normalizeWorkflowRegistry,
} from './schema.js';
import { normalizeCharacterLibrarySettings } from './character-library-migration.js';
import * as events from './events.js';
import { EVENTS } from './constants.js';

let _context = null;
let _settings = null;
let _saveDebounced = null;

/**
 * Initialize the store with SillyTavern context.
 * @param {object} context - from getContext()
 */
export function initStore(context) {
    _context = context;
    _saveDebounced = context.saveSettingsDebounced;
    const isFirstRun = !context.extensionSettings[EXT_SETTINGS_KEY];

    // Initialize extension settings namespace if missing
    if (isFirstRun) {
        context.extensionSettings[EXT_SETTINGS_KEY] = createDefaultSettings();
        console.log('[ih46] Created default settings');
    }

    _settings = context.extensionSettings[EXT_SETTINGS_KEY];

    // Ensure all default keys exist (forward-compat)
    const defaults = createDefaultSettings();
    _mergeDefaults(_settings, defaults);
    normalizeCharacterLibrarySettings(_settings);
    normalizeWorkflowRegistry(_settings);
    normalizeGenerationSettings(_settings);

    // A new install has no previous Image Helper state to overwrite. Persist
    // the created namespace so the first-run workflow survives a host reload.
    // Existing settings remain in-memory only until an explicit user save or
    // migration transaction owns persistence.
    if (isFirstRun && _saveDebounced) {
        _saveDebounced();
    }

    return { created: isFirstRun };
}

/**
 * Recursively merge missing keys from defaults into target.
 * Does not overwrite existing values.
 * @param {object} target
 * @param {object} defaults
 */
function _mergeDefaults(target, defaults) {
    for (const key of Object.keys(defaults)) {
        if (!(key in target)) {
            target[key] = deepClone(defaults[key]);
        } else if (
            target[key] !== null &&
            typeof target[key] === 'object' &&
            !Array.isArray(target[key]) &&
            typeof defaults[key] === 'object' &&
            !Array.isArray(defaults[key]) &&
            defaults[key] !== null
        ) {
            _mergeDefaults(target[key], defaults[key]);
        }
    }
}

/**
 * Get the current settings (live reference).
 * @returns {object}
 */
export function getSettings() {
    if (!_settings) {
        throw new Error('[ih46] Store not initialized. Call initStore() first.');
    }
    return _settings;
}

/**
 * Get a deep clone of current settings (safe for export/comparison).
 * @returns {object}
 */
export function getSettingsSnapshot() {
    return deepClone(getSettings());
}

/**
 * Update settings with partial data and persist.
 * @param {object} partial - Partial settings to merge
 * @param {boolean} [immediate=false] - If true, use immediate save instead of debounced
 */
export function updateSettings(partial, immediate = false) {
    const settings = getSettings();
    _deepMerge(settings, partial);
    normalizeCharacterLibrarySettings(settings);
    normalizeGenerationSettings(settings);
    events.emit(EVENTS.SETTINGS_CHANGED, settings);

    if (immediate && _context && _context.saveMetadata) {
        // For critical saves, try immediate
        try {
            _saveDebounced();
        } catch (e) {
            console.error('[ih46] Immediate save failed:', e);
        }
    } else if (_saveDebounced) {
        _saveDebounced();
    }
}

/**
 * Replace the workflow registry so removed keys are actually deleted instead
 * of being retained by the normal deep-merge settings update.
 * @param {object} workflows
 * @param {string} activeWorkflowId
 */
export function replaceWorkflowRegistry(workflows, activeWorkflowId) {
    const settings = getSettings();
    settings.workflows = deepClone(workflows && typeof workflows === 'object' ? workflows : {});
    settings.activeWorkflowId = String(activeWorkflowId || '');
    normalizeWorkflowRegistry(settings);
    events.emit(EVENTS.SETTINGS_CHANGED, settings);
    if (_saveDebounced) _saveDebounced();
}

/**
 * Deep merge source into target, overwriting leaf values.
 * @param {object} target
 * @param {object} source
 */
function _deepMerge(target, source) {
    for (const key of Object.keys(source)) {
        if (
            source[key] !== null &&
            typeof source[key] === 'object' &&
            !Array.isArray(source[key]) &&
            typeof target[key] === 'object' &&
            target[key] !== null &&
            !Array.isArray(target[key])
        ) {
            _deepMerge(target[key], source[key]);
        } else {
            target[key] = source[key];
        }
    }
}

/**
 * Replace entire settings (for migration).
 * @param {object} newSettings - Complete new settings object
 * @param {{ persist?: boolean }} [options] - Set persist=false when an
 * external transaction already owns persistence and rollback.
 */
export function replaceSettings(newSettings, options = {}) {
    if (!_context) {
        throw new Error('[ih46] Store not initialized.');
    }
    normalizeCharacterLibrarySettings(newSettings);
    normalizeGenerationSettings(newSettings);
    _context.extensionSettings[EXT_SETTINGS_KEY] = newSettings;
    _settings = newSettings;
    events.emit(EVENTS.SETTINGS_CHANGED, _settings);
    if (options.persist !== false && _saveDebounced) {
        _saveDebounced();
    }
}

/**
 * Check if settings exist (i.e., not first run).
 * @returns {boolean}
 */
export function hasExistingSettings() {
    return _settings !== null && _settings.schemaVersion !== undefined;
}

/**
 * Reset to defaults (destructive).
 */
export function resetToDefaults() {
    replaceSettings(createDefaultSettings());
}

/**
 * Export settings with credential redaction.
 * @returns {object}
 */
export function exportSettings() {
    const snapshot = getSettingsSnapshot();
    // Redact sensitive fields
    if (snapshot.comfyui) {
        delete snapshot.comfyui.apiKey;
    }
    if (snapshot.llm) {
        delete snapshot.llm.apiKey;
    }
    return snapshot;
}

export default { initStore, getSettings, getSettingsSnapshot, updateSettings, replaceWorkflowRegistry, replaceSettings, hasExistingSettings, resetToDefaults, exportSettings };
