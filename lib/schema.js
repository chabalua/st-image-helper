/**
 * Image Helper v46 — Settings Schema
 * Defines the canonical v46 settings structure with defaults.
 * Used for validation, initialization, and migration target.
 */

import {
    CHARACTER_MEMORY_VERSION,
    COMFYUI_DEFAULTS,
    LORA_ROLE,
    LORA_STRATEGY,
    MAX_LORAS_DEFAULT,
    SCHEMA_VERSION,
} from './constants.js';
import { createDefaultPromptPreset } from './prompt-authoring.js';
import { BUNDLED_WORKFLOW_ID, markBundledWorkflowProfile } from './workflow-registry.js';
import { createDefaultCharacterLibrary } from './character-library-schema.js';

/**
 * Generate a unique ID for bindings and profiles.
 * @returns {string}
 */
export function generateId() {
    return `ih46_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createDefaultSettings() {
    const wfId = BUNDLED_WORKFLOW_ID;
    const minimalWorkflow = {
        '1': { 'class_type': 'UNETLoader', 'inputs': { 'unet_name': '%model%', 'weight_dtype': 'default' } },
        '2': { 'class_type': 'CLIPLoader', 'inputs': { 'clip_name': '%clip%', 'type': 'stable_diffusion', 'device': 'default' } },
        '3': { 'class_type': 'CLIPTextEncode', 'inputs': { 'text': '%prompt%', 'clip': ['2', 0] } },
        '4': { 'class_type': 'CLIPTextEncode', 'inputs': { 'text': '%negative%', 'clip': ['2', 0] } },
        '5': { 'class_type': 'VAELoader', 'inputs': { 'vae_name': '%vae%' } },
        '6': { 'class_type': 'EmptyLatentImage', 'inputs': { 'width': '%width%', 'height': '%height%', 'batch_size': '%batch_size%' } },
        '7': { 'class_type': 'KSampler', 'inputs': { 'model': ['1', 0], 'positive': ['3', 0], 'negative': ['4', 0], 'latent_image': ['6', 0], 'seed': '%seed%', 'steps': '%steps%', 'cfg': '%cfg%', 'sampler_name': '%sampler%', 'scheduler': '%scheduler%', 'denoise': '%denoise%' } },
        '8': { 'class_type': 'VAEDecode', 'inputs': { 'samples': ['7', 0], 'vae': ['5', 0] } },
        '9': { 'class_type': 'SaveImage', 'inputs': { 'filename_prefix': 'ComfyUI', 'images': ['8', 0] } },
    };

    return {
        schemaVersion: SCHEMA_VERSION,
        enabled: true,

        // ComfyUI connection
        comfyui: {
            host: COMFYUI_DEFAULTS.host,
            port: COMFYUI_DEFAULTS.port,
            protocol: COMFYUI_DEFAULTS.protocol,
            timeout: COMFYUI_DEFAULTS.timeout,
            maxRetries: COMFYUI_DEFAULTS.maxRetries,
            // No API key stored by default
        },

        // Active workflow
        activeWorkflowId: wfId,
        workflows: {
            [wfId]: markBundledWorkflowProfile(createWorkflowProfile('Anima API Minimal', minimalWorkflow, wfId)),
        },

        // Generation defaults
        generation: {
            prompt: '',
            negativePrompt: '',
            positivePromptAddition: '',
            negativePromptAddition: '',
            width: 512,
            height: 704,
            steps: 8,
            cfg: 2.0,
            seed: -1,
            sampler: 'euler',
            scheduler: 'simple',
            batchSize: 1,
            model: 'anima-base-v1.0.safetensors',
            vae: 'qwen_image_vae.safetensors',
            clip: 'qwen_3_06b_base.safetensors',
            weightDtype: 'default',
            denoise: 1.0,
        },

        // Legacy character profiles remain authoritative during the additive
        // multi-character migration.
        characterProfiles: {},

        // Reference-based libraries for characters, outfits, poses, and scene
        // presets. Runtime scene resolution is introduced in a later milestone.
        characterLibrary: createDefaultCharacterLibrary(),

        // Lorebooks selected by Image Helper. Character-card linked books and
        // profile.promptLorebooks are resolved alongside these global books.
        lorebooks: {
            global: [],
            scanMessages: 20,
            maxEntries: 50,
        },

        // Global LoRAs (applied to all generations)
        globalLoras: [],

        // LoRA limits
        maxLoras: MAX_LORAS_DEFAULT,
        defaultLoraStrategy: LORA_STRATEGY.AUTO,

        // Automation
        automation: {
            enabled: false,
            triggerTag: '[IMG_GEN]',
            endTag: '[/IMG_GEN]',
            streamingGeneration: false,
            streamingDebounceMs: 350,
            queueDelay: 1000,
            retryOnError: false,
            retryCount: 1,
            retryDelay: 3000,
        },

        // Prompt injection
        promptInjection: {
            enabled: false,
            authoringMode: 'general',
            depth: 1,
            role: 'system',
            template: '',
            enginePrompt: '',
            globalPrefix: '',
            globalSuffix: '',
            negativePrefix: '',
            historyCount: 4,
            targetImageCount: 1,
            viewpointRequirement: '',
            additionalRequirement: '',
            outputContract: 'json-insertions',
            templates: [],
            activeTemplateId: null,
            preset: createDefaultPromptPreset(),
            // Saved preset resources. `preset` remains as an active mirror for
            // backward compatibility with settings written before P2-04D.5b.
            presetLibrary: [],
            activePresetId: null,
        },

        // Optional OpenAI-compatible LLM used to compile story text into image prompts.
        // The key remains inside SillyTavern extension settings and is redacted on export.
        llm: {
            enabled: false,
            baseUrl: 'https://api.openai.com/v1',
            apiKey: '',
            model: '',
            maxTokens: 4096,
            temperature: 0.7,
            topP: 1,
            timeout: 120000,
        },

        // Deprecated LoRA Manager preferences retained for backward-compatible
        // settings round-trips. ComfyUI itself owns and scans this directory.
        loraManager: {
            directoryHint: '',
            managerPath: '/loras',
        },

        // UI preferences
        ui: {
            autoCollapse: false,
            showPreflight: true,
            darkMode: true, // always dark to match ST
        },

        // Migration tracking
        migration: {
            migratedFrom: null,
            migratedAt: null,
            legacyUnresolvedProfiles: {},
            v45BackupKey: null,
            v45Source: null,
            appliedV45Fingerprints: [],
            v45Backups: [],
            lastRollbackAt: null,
        },
    };
}

/**
 * Create a default character profile.
 * @param {string} displayName
 * @returns {CharacterProfile}
 */
export function createCharacterProfile(displayName) {
    return {
        displayName: displayName || '',
        enabled: true,
        promptLorebooks: [],
        loraBindings: [],
        characterMemory: createCharacterMemory(),
    };
}

/**
 * Create the additive Character Memory contract stored inside a character
 * profile. AI extraction writes to `draft`; only reviewed data belongs in
 * `approved`. `lockedPaths` and `provenance` are intentionally data-only so
 * later milestones can implement review/locking without another schema change.
 *
 * Stable identity/appearance anchors live here. Scene-dynamic clothing, pose,
 * expression, action, and camera remain outside Character Memory.
 *
 * @returns {object}
 */
export function createCharacterMemory() {
    return {
        version: CHARACTER_MEMORY_VERSION,
        revision: 0,
        draft: null,
        approved: {
            identity: {},
            appearance: {},
            promptAnchors: [],
            negativeAnchors: [],
        },
        lockedPaths: [],
        provenance: [],
    };
}

/**
 * Create a default LoRA binding.
 * @param {object} opts
 * @returns {LoraBinding}
 */
export function createLoraBinding(opts = {}) {
    return {
        id: generateId(),
        enabled: true,
        role: opts.role || LORA_ROLE.UNSPECIFIED,
        trigger: {
            type: opts.triggerType || 'character',
            bookId: opts.bookId || null,
            entryUid: opts.entryUid || null,
        },
        lora: {
            name: opts.loraName || '',
            modelStrength: typeof opts.modelStrength === 'number' ? opts.modelStrength : 1.0,
            clipStrength: typeof opts.clipStrength === 'number' ? opts.clipStrength : 1.0,
        },
        target: {
            strategy: opts.strategy || LORA_STRATEGY.AUTO,
            slot: opts.slot || null,
            nodeId: opts.nodeId || null,
        },
        priority: typeof opts.priority === 'number' ? opts.priority : 100,
    };
}

/**
 * Create a workflow profile entry.
 * @param {string} name
 * @param {object} workflowJson
 * @returns {WorkflowProfile}
 */
export function createWorkflowProfile(name, workflowJson, id = generateId()) {
    return {
        id,
        name: name || 'Unnamed Workflow',
        workflow: workflowJson || {},
        parameterMap: {},
        loraSlots: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
}

/**
 * Repair workflow registry identity drift produced by older v46 builds.
 * Existing workflow objects are preserved; only the active key is reconciled.
 * @param {object} settings
 * @returns {object}
 */
export function normalizeWorkflowRegistry(settings) {
    if (!settings || typeof settings !== 'object' || !settings.workflows || typeof settings.workflows !== 'object') {
        return settings;
    }

    const entries = Object.entries(settings.workflows);
    for (const [key, profile] of entries) {
        if (!profile || typeof profile !== 'object') continue;
        if (!profile.id) profile.id = key;
        if (settings.activeWorkflowId === profile.id && settings.activeWorkflowId !== key) {
            settings.activeWorkflowId = key;
        }
    }

    if (!settings.workflows[settings.activeWorkflowId] && entries.length === 1) {
        settings.activeWorkflowId = entries[0][0];
    }

    return settings;
}

/**
 * Enforce generation invariants supported by the current SillyTavern proxy.
 * The proxy returns a single image payload, so accepting a larger batch would
 * silently discard outputs and mislead the user.
 * @param {object} settings
 * @returns {object}
 */
export function normalizeGenerationSettings(settings) {
    if (!settings || typeof settings !== 'object') return settings;
    if (!settings.generation || typeof settings.generation !== 'object') return settings;

    settings.generation.batchSize = 1;
    return settings;
}

/**
 * Validate that a value is a finite number within bounds.
 * @param {any} val
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
export function validateNumber(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

/**
 * Validate a LoRA strength value.
 * @param {any} val
 * @returns {number}
 */
export function validateStrength(val) {
    return validateNumber(val, -10, 10, 1.0);
}

/**
 * Validate a priority value.
 * @param {any} val
 * @returns {number}
 */
export function validatePriority(val) {
    return validateNumber(val, 0, 10000, 100);
}

/**
 * Deep-clone a plain object (settings-safe).
 * @param {any} obj
 * @returns {any}
 */
export function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(deepClone);
    const clone = {};
    for (const key of Object.keys(obj)) {
        clone[key] = deepClone(obj[key]);
    }
    return clone;
}
