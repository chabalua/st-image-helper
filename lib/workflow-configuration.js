/**
 * Read and update the user-facing configuration of a ComfyUI API workflow.
 *
 * The workflow remains the source of truth. Unknown nodes and unknown input
 * fields are preserved because updates only touch recognized inputs.
 */

const MODEL_LOADERS = new Set([
    'CheckpointLoaderSimple',
    'UNETLoader',
    'UnetLoaderGGUF',
    'UnetLoaderGGUFDynamicVRAM',
]);
const SAMPLERS = new Set(['KSampler', 'KSamplerAdvanced']);
const LORA_LOADERS = new Set(['LoraLoader', 'LoraLoaderModelOnly']);

export function cloneWorkflow(workflow) {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) return {};
    return JSON.parse(JSON.stringify(workflow));
}

export function isWorkflowLink(value) {
    return Array.isArray(value)
        && value.length === 2
        && (typeof value[0] === 'string' || typeof value[0] === 'number')
        && Number.isInteger(Number(value[1]));
}

export function extractWorkflowConfiguration(workflow, fallback = {}) {
    const source = workflow && typeof workflow === 'object' ? workflow : {};
    const configuration = { ...fallback };
    const loras = [];
    const structure = {
        negativeMode: 'encode',
        samplers: [],
        upscaleModes: [],
        faceDetailerCount: 0,
    };
    let primarySamplerFound = false;

    for (const [nodeId, node] of Object.entries(source)) {
        if (!node || typeof node !== 'object') continue;
        const type = String(node.class_type || '');
        const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};

        if (MODEL_LOADERS.has(type)) {
            assignLiteral(configuration, 'model', inputs.ckpt_name ?? inputs.unet_name);
        } else if (type === 'CLIPLoader') {
            assignLiteral(configuration, 'clip', inputs.clip_name);
            assignLiteral(configuration, 'clipType', inputs.type);
        } else if (type === 'VAELoader') {
            assignLiteral(configuration, 'vae', inputs.vae_name);
        } else if (type === 'EmptyLatentImage') {
            assignLiteral(configuration, 'width', inputs.width);
            assignLiteral(configuration, 'height', inputs.height);
        }

        if (SAMPLERS.has(type)) {
            structure.samplers.push({
                nodeId,
                classType: type,
                title: String(node?._meta?.title || `Lượt lấy mẫu ${structure.samplers.length + 1}`),
                steps: literalOrNull(inputs.steps),
                sampler: literalOrEmpty(inputs.sampler_name),
                scheduler: literalOrEmpty(inputs.scheduler),
                denoise: literalOrNull(inputs.denoise),
            });
            if (!primarySamplerFound) {
                primarySamplerFound = true;
                assignLiteral(configuration, 'steps', inputs.steps);
                assignLiteral(configuration, 'cfg', inputs.cfg);
                assignLiteral(configuration, 'sampler', inputs.sampler_name);
                assignLiteral(configuration, 'scheduler', inputs.scheduler);
                assignLiteral(configuration, 'denoise', inputs.denoise);
                assignLiteral(configuration, 'seed', inputs.seed ?? inputs.noise_seed);
            }
        }

        if (type === 'ConditioningZeroOut') {
            structure.negativeMode = 'zero';
        } else if (type === 'LatentUpscaleBy') {
            structure.upscaleModes.push('latent');
        } else if (type === 'ImageScaleBy' || type === 'SeedVR2VideoUpscaler') {
            structure.upscaleModes.push('pixel');
        } else if (type === 'FaceDetailer' || type.startsWith('FaceDetailer')) {
            structure.faceDetailerCount += 1;
        }

        if (LORA_LOADERS.has(type)) {
            loras.push({
                nodeId,
                classType: type,
                name: literalOrEmpty(inputs.lora_name),
                modelStrength: finiteOr(inputs.strength_model, 1),
                clipStrength: type === 'LoraLoader'
                    ? finiteOr(inputs.strength_clip, 1)
                    : null,
                title: String(node?._meta?.title || `LoRA ${loras.length + 1}`),
            });
        }
    }

    structure.upscaleModes = [...new Set(structure.upscaleModes)];
    return { generation: configuration, loras, structure };
}

export function updateWorkflowConfiguration(workflow, changes = {}) {
    const next = cloneWorkflow(workflow);
    let primarySamplerFound = false;

    for (const node of Object.values(next)) {
        if (!node || typeof node !== 'object') continue;
        const type = String(node.class_type || '');
        const inputs = node.inputs && typeof node.inputs === 'object'
            ? node.inputs
            : (node.inputs = {});

        if (MODEL_LOADERS.has(type) && has(changes, 'model')) {
            if (type === 'CheckpointLoaderSimple') inputs.ckpt_name = changes.model;
            else inputs.unet_name = changes.model;
        } else if (type === 'CLIPLoader') {
            setIfPresent(inputs, 'clip_name', changes, 'clip');
            setIfPresent(inputs, 'type', changes, 'clipType');
        } else if (type === 'VAELoader') {
            setIfPresent(inputs, 'vae_name', changes, 'vae');
        } else if (type === 'EmptyLatentImage') {
            setIfPresent(inputs, 'width', changes, 'width');
            setIfPresent(inputs, 'height', changes, 'height');
        }

        if (SAMPLERS.has(type) && !primarySamplerFound) {
            primarySamplerFound = true;
            setIfPresent(inputs, 'steps', changes, 'steps');
            setIfPresent(inputs, 'cfg', changes, 'cfg');
            setIfPresent(inputs, 'sampler_name', changes, 'sampler');
            setIfPresent(inputs, 'scheduler', changes, 'scheduler');
            setIfPresent(inputs, 'denoise', changes, 'denoise');
            if (has(changes, 'seed')) {
                if (type === 'KSamplerAdvanced' && has(inputs, 'noise_seed')) inputs.noise_seed = changes.seed;
                else inputs.seed = changes.seed;
            }
        }
    }

    return next;
}

/**
 * Apply one IMG_GEN block's explicit runtime overrides to a detached workflow.
 *
 * The active workflow remains the persisted source of truth. This projection is
 * intentionally narrow: it touches only the primary sampler/base latent and a
 * recognized linked SeedNode, while preserving every unknown node, field, and
 * connection. Placeholder materialization still handles the same values later;
 * this layer exists for saved workflows whose user-facing inputs are literals.
 */
export function applyRuntimeGenerationOverrides(workflow, overrides = {}) {
    const next = cloneWorkflow(workflow);
    if (!overrides || typeof overrides !== 'object') return next;

    let primarySampler = null;
    let primaryLatent = null;
    for (const node of Object.values(next)) {
        if (!node || typeof node !== 'object') continue;
        const type = String(node.class_type || '');
        if (!primarySampler && SAMPLERS.has(type)) primarySampler = node;
        if (!primaryLatent && type === 'EmptyLatentImage') primaryLatent = node;
    }

    if (primaryLatent) {
        const inputs = primaryLatent.inputs && typeof primaryLatent.inputs === 'object'
            ? primaryLatent.inputs
            : (primaryLatent.inputs = {});
        setIfPresent(inputs, 'width', overrides, 'width');
        setIfPresent(inputs, 'height', overrides, 'height');
    }

    if (primarySampler) {
        const inputs = primarySampler.inputs && typeof primarySampler.inputs === 'object'
            ? primarySampler.inputs
            : (primarySampler.inputs = {});
        setIfPresent(inputs, 'steps', overrides, 'steps');
        setIfPresent(inputs, 'cfg', overrides, 'cfg');
        setIfPresent(inputs, 'sampler_name', overrides, 'sampler');
        setIfPresent(inputs, 'scheduler', overrides, 'scheduler');
        applyRuntimeSeedOverride(next, inputs, overrides);
    }

    return next;
}

function applyRuntimeSeedOverride(workflow, samplerInputs, overrides) {
    if (!has(overrides, 'seed')) return;
    const inputKey = has(samplerInputs, 'noise_seed') ? 'noise_seed' : 'seed';
    const current = samplerInputs[inputKey];
    if (!isWorkflowLink(current)) {
        samplerInputs[inputKey] = overrides.seed;
        return;
    }

    const source = workflow[String(current[0])];
    if (String(source?.class_type || '') !== 'SeedNode') return;
    const sourceInputs = source.inputs && typeof source.inputs === 'object'
        ? source.inputs
        : (source.inputs = {});
    if (has(sourceInputs, 'seed')) sourceInputs.seed = overrides.seed;
}

export function updateWorkflowLora(workflow, nodeId, changes = {}) {
    const next = cloneWorkflow(workflow);
    const node = next[String(nodeId)];
    if (!node || !LORA_LOADERS.has(String(node.class_type || ''))) {
        throw new Error(`Không tìm thấy node LoRA ${nodeId}`);
    }
    const inputs = node.inputs && typeof node.inputs === 'object'
        ? node.inputs
        : (node.inputs = {});
    setIfPresent(inputs, 'lora_name', changes, 'name');
    setIfPresent(inputs, 'strength_model', changes, 'modelStrength');
    if (node.class_type === 'LoraLoader') {
        setIfPresent(inputs, 'strength_clip', changes, 'clipStrength');
    }
    return next;
}

export function listWorkflowNodeInputs(workflow) {
    const source = workflow && typeof workflow === 'object' ? workflow : {};
    return Object.entries(source).map(([nodeId, node]) => ({
        nodeId,
        classType: String(node?.class_type || 'Unknown'),
        title: String(node?._meta?.title || node?.class_type || `Node ${nodeId}`),
        inputs: Object.entries(node?.inputs || {}).map(([name, value]) => ({
            name,
            value,
            linked: isWorkflowLink(value),
        })),
    }));
}

function assignLiteral(target, key, value) {
    if (value === undefined || value === null || isWorkflowLink(value)) return;
    if (typeof value === 'string' && /^%[^%]+%$/.test(value.trim())) return;
    target[key] = value;
}

function literalOrEmpty(value) {
    if (value === undefined || value === null || isWorkflowLink(value)) return '';
    return String(value);
}

function literalOrNull(value) {
    if (value === undefined || value === null || isWorkflowLink(value)) return null;
    return value;
}

function finiteOr(value, fallback) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
}

function setIfPresent(target, targetKey, source, sourceKey) {
    if (has(source, sourceKey)) target[targetKey] = source[sourceKey];
}

function has(object, key) {
    return Object.prototype.hasOwnProperty.call(object || {}, key);
}
