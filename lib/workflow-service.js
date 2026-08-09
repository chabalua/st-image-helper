/**
 * Image Helper v46 — Workflow Service
 * Workflow loading, parsing, typed parameter materialization, topology analysis,
 * and validation for ComfyUI API-format workflows.
 *
 * All public functions operate on deep-cloned data — the original workflow JSON
 * is never mutated.
 */

import { PLACEHOLDER_RE, KNOWN_NODE_CLASSES, MAX_IMAGE_WIDTH, MAX_IMAGE_HEIGHT } from './constants.js';
import { deepClone } from './schema.js';

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const LOG_TAG = '[ih46:workflow]';

/**
 * Map of placeholder names to their expected JavaScript types.
 * 'int' → parseInt, 'float' → parseFloat, 'string' → as-is.
 * @type {Record<string, 'int'|'float'|'string'>}
 */
const PLACEHOLDER_TYPES = Object.freeze({
    prompt:    'string',
    negative:  'string',
    negative_prompt: 'string', // v45 workflow alias
    width:     'int',
    height:    'int',
    steps:     'int',
    seed:      'int',
    cfg:       'float',
    scale:     'float', // legacy alias for cfg
    cfg_scale: 'float', // v45 workflow alias
    sampler:   'string',
    sampler_name: 'string', // v45 workflow alias
    scheduler: 'string',
    // Additional common placeholders
    denoise:   'float',
    batch_size:'int',
    model:     'string',
    MODEL_NAME:'string', // v45 workflow alias
    vae:       'string',
    clip:      'string',
});

/**
 * Convert persisted generation settings to the canonical workflow placeholder map.
 * @param {object} generation
 * @param {string} prompt
 * @param {number} [seedOverride]
 * @returns {Record<string, any>}
 */
export function generationSettingsToParams(generation = {}, prompt = '', seedOverride) {
    const negative = generation.negativePrompt ?? '';
    const cfg = generation.cfg ?? 2;
    const sampler = generation.sampler ?? 'euler';
    const model = generation.model ?? 'anima-base-v1.0.safetensors';

    return {
        prompt,
        negative,
        negative_prompt: negative,
        width: generation.width ?? 512,
        height: generation.height ?? 704,
        steps: generation.steps ?? 8,
        cfg,
        scale: cfg,
        cfg_scale: cfg,
        seed: seedOverride ?? generation.seed ?? -1,
        sampler,
        sampler_name: sampler,
        scheduler: generation.scheduler ?? 'simple',
        // SillyTavern's current ComfyUI proxy exposes one returned output.
        // Keep this fail-safe even when persisted legacy settings request more.
        batch_size: 1,
        model,
        MODEL_NAME: model,
        vae: generation.vae ?? 'qwen_image_vae.safetensors',
        clip: generation.clip ?? 'qwen_3_06b_base.safetensors',
        denoise: generation.denoise ?? 1,
    };
}

/**
 * Set of class_types that produce `model` output on slot 0.
 * @type {ReadonlySet<string>}
 */
const MODEL_SOURCE_CLASSES = new Set([
    KNOWN_NODE_CLASSES.UNET_LOADER,
    KNOWN_NODE_CLASSES.CHECKPOINT_LOADER,
    KNOWN_NODE_CLASSES.LORA_LOADER,
    KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY,
]);

/**
 * Set of class_types that produce `clip` output.
 * CheckpointLoaderSimple → slot 1 = clip
 * CLIPLoader → slot 0 = clip
 * LoraLoader → slot 1 = clip
 * @type {ReadonlySet<string>}
 */
const CLIP_SOURCE_CLASSES = new Set([
    KNOWN_NODE_CLASSES.CHECKPOINT_LOADER,
    KNOWN_NODE_CLASSES.CLIP_LOADER,
    KNOWN_NODE_CLASSES.LORA_LOADER,
]);

// ---------------------------------------------------------------------------
// parseWorkflow
// ---------------------------------------------------------------------------

/**
 * Parse a ComfyUI API-format workflow from string or object.
 * Returns a deep-cloned workflow object.
 *
 * @param {string|object} input - JSON string or workflow object
 * @returns {object} Deep-cloned, validated workflow
 * @throws {Error} If the input is not a valid ComfyUI API-format workflow
 */
export function parseWorkflow(input) {
    let workflow;

    if (typeof input === 'string') {
        try {
            workflow = JSON.parse(input);
        } catch (e) {
            throw new Error(`${LOG_TAG} Invalid JSON: ${e.message}`);
        }
    } else if (input && typeof input === 'object') {
        workflow = input;
    } else {
        throw new Error(`${LOG_TAG} Workflow must be a JSON string or object, got ${typeof input}`);
    }

    // Validate: must be a plain object with numbered node keys
    if (Array.isArray(workflow) || workflow === null) {
        throw new Error(`${LOG_TAG} Workflow must be a plain object with node IDs as keys`);
    }

    const keys = Object.keys(workflow);
    if (keys.length === 0) {
        throw new Error(`${LOG_TAG} Workflow is empty — no nodes found`);
    }

    // Validate each node has class_type and inputs
    for (const nodeId of keys) {
        const node = workflow[nodeId];
        if (!node || typeof node !== 'object') {
            throw new Error(`${LOG_TAG} Node "${nodeId}" is not a valid object`);
        }
        if (typeof node.class_type !== 'string' || !node.class_type) {
            throw new Error(`${LOG_TAG} Node "${nodeId}" is missing class_type`);
        }
        if (!node.inputs || typeof node.inputs !== 'object') {
            throw new Error(`${LOG_TAG} Node "${nodeId}" is missing inputs object`);
        }
    }

    return deepClone(workflow);
}

// ---------------------------------------------------------------------------
// materializeParameters
// ---------------------------------------------------------------------------

/**
 * Replace placeholder strings in workflow node inputs with typed values.
 *
 * Placeholders use the format `%name%` (matched by PLACEHOLDER_RE).
 * Type coercion rules:
 * - %prompt%, %negative%, %sampler%, %scheduler% → string
 * - %width%, %height%, %steps%, %seed%, %batch_size% → integer
 * - %cfg%, %denoise% → float
 *
 * @param {object} workflow - ComfyUI API-format workflow (will be deep-cloned)
 * @param {Record<string, any>} params - Parameter values keyed by placeholder name
 * @returns {{ workflow: object, unresolvedPlaceholders: Array<{nodeId: string, input: string, placeholder: string}> }}
 */
export function materializeParameters(workflow, params = {}) {
    const cloned = deepClone(workflow);
    /** @type {Array<{nodeId: string, input: string, placeholder: string}>} */
    const unresolved = [];

    for (const [nodeId, node] of Object.entries(cloned)) {
        if (!node.inputs) continue;

        for (const [inputKey, value] of Object.entries(node.inputs)) {
            // Only process string values (node references are arrays)
            if (typeof value !== 'string') continue;

            const match = PLACEHOLDER_RE.exec(value);
            if (!match) continue;

            const placeholderName = match[1]; // e.g. 'prompt', 'width', 'cfg'

            // Check if we have a value for this placeholder
            if (!(placeholderName in params)) {
                unresolved.push({ nodeId, input: inputKey, placeholder: value });
                continue;
            }

            const rawValue = params[placeholderName];
            const expectedType = PLACEHOLDER_TYPES[placeholderName] || 'string';

            // Coerce to the correct JavaScript type
            node.inputs[inputKey] = _coerceValue(rawValue, expectedType, placeholderName);
        }
    }

    return { workflow: cloned, unresolvedPlaceholders: unresolved };
}

/**
 * Coerce a value to the expected JavaScript type.
 * @param {any} value
 * @param {'int'|'float'|'string'} type
 * @param {string} name - For error messages
 * @returns {number|string}
 * @private
 */
function _coerceValue(value, type, name) {
    switch (type) {
        case 'int': {
            const n = parseInt(value, 10);
            if (Number.isNaN(n)) {
                console.warn(`${LOG_TAG} Placeholder %${name}%: expected integer, got "${value}", using 0`);
                return 0;
            }
            return n;
        }
        case 'float': {
            const n = parseFloat(value);
            if (Number.isNaN(n)) {
                console.warn(`${LOG_TAG} Placeholder %${name}%: expected float, got "${value}", using 0`);
                return 0;
            }
            return n;
        }
        case 'string':
        default:
            return String(value ?? '');
    }
}

// ---------------------------------------------------------------------------
// analyzeWorkflowTopology
// ---------------------------------------------------------------------------

/**
 * @typedef {object} TopologyInfo
 * @property {Array<{nodeId: string, classType: string, outputSlot: number}>} modelSources
 *   Nodes that produce model output (UNETLoader, CheckpointLoaderSimple, LoraLoader*)
 * @property {Array<{nodeId: string, classType: string, inputName: string, sourceNodeId: string, sourceSlot: number}>} modelConsumers
 *   Nodes that consume model input from a source
 * @property {Array<{nodeId: string, classType: string}>} clipSources
 *   Nodes that produce CLIP output
 * @property {Array<{nodeId: string, classType: string, inputName: string}>} clipConsumers
 *   Nodes that consume CLIP input
 * @property {Array<{nodeId: string, classType: string, loraName: string, strengthModel: number, strengthClip?: number}>} existingLoras
 *   Existing LoRA nodes already in the workflow
 * @property {'unet-separate'|'checkpoint-combined'|'unknown'} modelPathType
 *   Whether model comes from UNETLoader (separate CLIP) or CheckpointLoaderSimple
 * @property {Record<string, Array<{consumerNodeId: string, inputName: string}>>} producerConsumerMap
 *   Maps producer nodeId → list of consumers that reference it
 * @property {number} maxNodeId - Highest numeric node ID in the workflow
 */

/**
 * Analyze the topology of a ComfyUI workflow to understand model/clip/vae
 * data flow and identify LoRA insertion points.
 *
 * @param {object} workflow - Parsed ComfyUI API-format workflow
 * @returns {TopologyInfo}
 */
export function analyzeWorkflowTopology(workflow) {
    /** @type {TopologyInfo['modelSources']} */
    const modelSources = [];
    /** @type {TopologyInfo['modelConsumers']} */
    const modelConsumers = [];
    /** @type {TopologyInfo['clipSources']} */
    const clipSources = [];
    /** @type {TopologyInfo['clipConsumers']} */
    const clipConsumers = [];
    /** @type {TopologyInfo['existingLoras']} */
    const existingLoras = [];
    /** @type {Record<string, Array<{consumerNodeId: string, inputName: string}>>} */
    const producerConsumerMap = {};

    let maxNodeId = 0;

    // First pass: identify sources and collect LoRA nodes
    for (const [nodeId, node] of Object.entries(workflow)) {
        const numId = parseInt(nodeId, 10);
        if (!isNaN(numId) && numId > maxNodeId) {
            maxNodeId = numId;
        }

        const ct = node.class_type;

        // Model sources
        if (ct === KNOWN_NODE_CLASSES.UNET_LOADER) {
            modelSources.push({ nodeId, classType: ct, outputSlot: 0 });
        } else if (ct === KNOWN_NODE_CLASSES.CHECKPOINT_LOADER) {
            // CheckpointLoaderSimple: slot 0 = model, slot 1 = clip, slot 2 = vae
            modelSources.push({ nodeId, classType: ct, outputSlot: 0 });
            clipSources.push({ nodeId, classType: ct });
        }

        // CLIP sources (separate loaders)
        if (ct === KNOWN_NODE_CLASSES.CLIP_LOADER) {
            clipSources.push({ nodeId, classType: ct });
        }

        // Existing LoRA nodes
        if (ct === KNOWN_NODE_CLASSES.LORA_LOADER || ct === KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY) {
            const inputs = node.inputs || {};
            const loraInfo = {
                nodeId,
                classType: ct,
                loraName: inputs.lora_name || '',
                strengthModel: typeof inputs.strength_model === 'number' ? inputs.strength_model : 1.0,
            };
            if (ct === KNOWN_NODE_CLASSES.LORA_LOADER) {
                loraInfo.strengthClip = typeof inputs.strength_clip === 'number' ? inputs.strength_clip : 1.0;
            }
            existingLoras.push(loraInfo);
            // LoRA loaders are also model sources (they pass through / modify model)
            modelSources.push({ nodeId, classType: ct, outputSlot: 0 });
            if (ct === KNOWN_NODE_CLASSES.LORA_LOADER) {
                clipSources.push({ nodeId, classType: ct });
            }
        }
    }

    // Second pass: build consumer maps from node input references
    for (const [nodeId, node] of Object.entries(workflow)) {
        const inputs = node.inputs || {};

        for (const [inputName, value] of Object.entries(inputs)) {
            // Node references are arrays: [sourceNodeId, slotIndex]
            if (!Array.isArray(value) || value.length < 2) continue;

            const sourceNodeId = String(value[0]);
            const sourceSlot = value[1];

            // Track producer → consumer relationships
            if (!producerConsumerMap[sourceNodeId]) {
                producerConsumerMap[sourceNodeId] = [];
            }
            producerConsumerMap[sourceNodeId].push({ consumerNodeId: nodeId, inputName });

            // Is this a model connection?
            if (inputName === 'model' || inputName === 'unet') {
                const sourceNode = workflow[sourceNodeId];
                if (sourceNode && MODEL_SOURCE_CLASSES.has(sourceNode.class_type)) {
                    modelConsumers.push({
                        nodeId,
                        classType: node.class_type,
                        inputName,
                        sourceNodeId,
                        sourceSlot,
                    });
                }
            }

            // Is this a CLIP connection?
            if (inputName === 'clip') {
                const sourceNode = workflow[sourceNodeId];
                if (sourceNode && CLIP_SOURCE_CLASSES.has(sourceNode.class_type)) {
                    clipConsumers.push({
                        nodeId,
                        classType: node.class_type,
                        inputName,
                    });
                }
            }
        }
    }

    // Determine model path type
    let modelPathType = 'unknown';
    const primarySources = modelSources.filter(s =>
        s.classType === KNOWN_NODE_CLASSES.UNET_LOADER ||
        s.classType === KNOWN_NODE_CLASSES.CHECKPOINT_LOADER,
    );
    if (primarySources.length > 0) {
        const hasUnet = primarySources.some(s => s.classType === KNOWN_NODE_CLASSES.UNET_LOADER);
        const hasCheckpoint = primarySources.some(s => s.classType === KNOWN_NODE_CLASSES.CHECKPOINT_LOADER);
        if (hasUnet && !hasCheckpoint) {
            modelPathType = 'unet-separate';
        } else if (hasCheckpoint && !hasUnet) {
            modelPathType = 'checkpoint-combined';
        }
        // If both exist, leave as 'unknown' — ambiguous
    }

    return {
        modelSources,
        modelConsumers,
        clipSources,
        clipConsumers,
        existingLoras,
        modelPathType,
        producerConsumerMap,
        maxNodeId,
    };
}

// ---------------------------------------------------------------------------
// validateWorkflow
// ---------------------------------------------------------------------------

/**
 * @typedef {object} ValidationResult
 * @property {boolean} valid
 * @property {string[]} errors
 * @property {string[]} warnings
 */

/**
 * Validate a materialized workflow before submission to ComfyUI.
 *
 * Checks:
 * 1. All node input references [nodeId, slot] point to existing nodes
 * 2. No unresolved %placeholder% values remain
 * 3. LoRA nodes have non-empty lora_name
 * 4. Image dimensions are within bounds
 * 5. Optionally validate class_types and literal inputs against live ComfyUI
 *    object_info. Unknown persisted inputs are preserved and are not rejected.
 *
 * @param {object} workflow - Materialized ComfyUI API-format workflow
 * @param {object} [objectInfo] - Optional object_info from ComfyUI for class_type validation
 * @returns {ValidationResult}
 */
export function validateWorkflow(workflow, objectInfo = null) {
    /** @type {string[]} */
    const errors = [];
    /** @type {string[]} */
    const warnings = [];
    const nodeIds = new Set(Object.keys(workflow));

    for (const [nodeId, node] of Object.entries(workflow)) {
        const ct = node.class_type;
        const nodeDefinition = objectInfo?.[ct] || null;

        // Validate class_type exists in object_info
        if (objectInfo && !nodeDefinition) {
            errors.push(`Node "${nodeId}": class_type "${ct}" not found in ComfyUI object_info. Is the node/custom-node installed?`);
        }

        const inputs = node.inputs || {};
        const requiredInputs = nodeDefinition?.input?.required || {};
        const optionalInputs = nodeDefinition?.input?.optional || {};

        // Required ComfyUI inputs must be present in the API-format workflow.
        // We deliberately do not reject unknown inputs so imported/custom-node
        // fields survive round trips unchanged.
        for (const inputName of Object.keys(requiredInputs)) {
            if (!Object.prototype.hasOwnProperty.call(inputs, inputName)) {
                errors.push(`Node "${nodeId}" (${ct}): required input "${inputName}" is missing`);
            }
        }

        for (const [inputName, value] of Object.entries(inputs)) {
            // Check node references
            if (Array.isArray(value) && value.length >= 2) {
                const refId = String(value[0]);
                if (!nodeIds.has(refId)) {
                    errors.push(`Node "${nodeId}".${inputName}: references non-existent node "${refId}"`);
                }
                continue;
            }

            // Check for unresolved placeholders
            if (typeof value === 'string' && PLACEHOLDER_RE.test(value)) {
                errors.push(`Node "${nodeId}".${inputName}: unresolved placeholder "${value}"`);
                continue;
            }

            const inputSpec = requiredInputs[inputName] || optionalInputs[inputName] || null;
            if (!inputSpec) continue;

            const inputType = inputSpec[0];
            const inputOptions = inputSpec[1] || {};

            // ComfyUI represents model, LoRA, VAE, CLIP, sampler, scheduler,
            // and several mode selectors as enum arrays in object_info.
            if (Array.isArray(inputType)) {
                const allowed = inputType.some(item => Object.is(item, value));
                if (!allowed) {
                    errors.push(
                        `Node "${nodeId}" (${ct}).${inputName}: value "${String(value)}" `
                        + 'is not available on the connected ComfyUI',
                    );
                }
                continue;
            }

            const normalizedType = String(inputType || '').toUpperCase();
            if (normalizedType === 'INT' || normalizedType === 'FLOAT' || normalizedType === 'NUMBER') {
                if (typeof value !== 'number' || !Number.isFinite(value)) {
                    errors.push(`Node "${nodeId}" (${ct}).${inputName}: expected a finite number`);
                    continue;
                }
                if (Number.isFinite(inputOptions.min) && value < inputOptions.min) {
                    errors.push(`Node "${nodeId}" (${ct}).${inputName}: ${value} is below live minimum ${inputOptions.min}`);
                }
                if (Number.isFinite(inputOptions.max) && value > inputOptions.max) {
                    errors.push(`Node "${nodeId}" (${ct}).${inputName}: ${value} exceeds live maximum ${inputOptions.max}`);
                }
            } else if (normalizedType === 'BOOLEAN' && typeof value !== 'boolean') {
                errors.push(`Node "${nodeId}" (${ct}).${inputName}: expected a boolean`);
            } else if (normalizedType === 'STRING' && typeof value !== 'string') {
                errors.push(`Node "${nodeId}" (${ct}).${inputName}: expected text`);
            }
        }

        // Validate LoRA nodes have filenames
        if (ct === KNOWN_NODE_CLASSES.LORA_LOADER || ct === KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY) {
            if (!inputs.lora_name || typeof inputs.lora_name !== 'string' || inputs.lora_name.trim() === '') {
                errors.push(`Node "${nodeId}" (${ct}): lora_name is empty`);
            }
            // Warn if strength is 0 (effectively disabled)
            if (inputs.strength_model === 0) {
                warnings.push(`Node "${nodeId}" (${ct}): strength_model is 0 — LoRA will have no effect`);
            }
        }

        // Validate image dimensions
        if (ct === KNOWN_NODE_CLASSES.EMPTY_LATENT) {
            const w = inputs.width;
            const h = inputs.height;
            if (typeof w === 'number') {
                if (w <= 0 || w > MAX_IMAGE_WIDTH) {
                    errors.push(`Node "${nodeId}": width ${w} out of bounds (1–${MAX_IMAGE_WIDTH})`);
                } else if (w % 8 !== 0) {
                    warnings.push(`Node "${nodeId}": width ${w} is not divisible by 8, may cause issues`);
                }
            }
            if (typeof h === 'number') {
                if (h <= 0 || h > MAX_IMAGE_HEIGHT) {
                    errors.push(`Node "${nodeId}": height ${h} out of bounds (1–${MAX_IMAGE_HEIGHT})`);
                } else if (h % 8 !== 0) {
                    warnings.push(`Node "${nodeId}": height ${h} is not divisible by 8, may cause issues`);
                }
            }
        }
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}

// ---------------------------------------------------------------------------
// Utility exports
// ---------------------------------------------------------------------------

/**
 * Get all unique class_types used in a workflow.
 * @param {object} workflow
 * @returns {string[]}
 */
export function getWorkflowClassTypes(workflow) {
    const types = new Set();
    for (const node of Object.values(workflow)) {
        if (node.class_type) types.add(node.class_type);
    }
    return [...types];
}

/**
 * Get the maximum numeric node ID in a workflow.
 * @param {object} workflow
 * @returns {number}
 */
export function getMaxNodeId(workflow) {
    let max = 0;
    for (const key of Object.keys(workflow)) {
        const n = parseInt(key, 10);
        if (!isNaN(n) && n > max) max = n;
    }
    return max;
}

/**
 * List all placeholders found in a workflow.
 * @param {object} workflow
 * @returns {Array<{nodeId: string, input: string, placeholder: string, expectedType: string}>}
 */
export function listPlaceholders(workflow) {
    /** @type {Array<{nodeId: string, input: string, placeholder: string, expectedType: string}>} */
    const results = [];
    for (const [nodeId, node] of Object.entries(workflow)) {
        if (!node.inputs) continue;
        for (const [inputKey, value] of Object.entries(node.inputs)) {
            if (typeof value !== 'string') continue;
            const match = PLACEHOLDER_RE.exec(value);
            if (match) {
                results.push({
                    nodeId,
                    input: inputKey,
                    placeholder: value,
                    expectedType: PLACEHOLDER_TYPES[match[1]] || 'string',
                });
            }
        }
    }
    return results;
}
