/**
 * Image Helper v46 — Workflow Patcher
 * Safe workflow modification for LoRA injection.
 *
 * Supports three strategies:
 * - EXISTING_SLOT: Fill existing LoRA nodes in the workflow
 * - AUTO_INSERT: Detect model path and insert LoRA chain nodes
 * - AUTO: Try existing slot first, fall back to auto-insert
 *
 * All operations deep-clone the workflow before mutation.
 */

import { KNOWN_NODE_CLASSES, LORA_STRATEGY } from './constants.js';
import { deepClone, validateStrength } from './schema.js';
import { analyzeWorkflowTopology, getMaxNodeId } from './workflow-service.js';

const LOG_TAG = '[ih46:patcher]';

/**
 * Starting offset for generated node IDs (added to max existing ID).
 * @type {number}
 */
const NODE_ID_OFFSET = 100;

// ---------------------------------------------------------------------------
// patchExistingSlots
// ---------------------------------------------------------------------------

/**
 * @typedef {object} ResolvedLora
 * @property {string} name       - LoRA filename (e.g. "my_lora.safetensors")
 * @property {number} modelStrength - Strength for model path (-10 to 10)
 * @property {number} [clipStrength] - Strength for CLIP path (-10 to 10)
 */

/**
 * @typedef {object} PatchResult
 * @property {object} patchedWorkflow - The modified workflow
 * @property {Array<{nodeId: string, loraName: string}>} applied - Successfully applied LoRAs
 * @property {ResolvedLora[]} overflow - LoRAs that couldn't fit in existing slots
 * @property {string[]} warnings
 * @property {Array<{nodeId: string, classType: string}>} [insertedNodes] - Nodes added (auto-insert)
 * @property {Array<{nodeId: string, inputName: string}>} [rewiredConsumers] - Rewired connections
 */

/**
 * Fill existing LoRA nodes already present in the workflow.
 *
 * - Assigns lora_name, strength_model, strength_clip from resolved LoRAs
 * - If more slots than LoRAs, disables unused slots (strength → 0, name → "none")
 * - If more LoRAs than slots, returns overflow with a warning
 *
 * @param {object} workflow - Parsed workflow (will be deep-cloned)
 * @param {ResolvedLora[]} loras - Resolved LoRA list, ordered by priority
 * @param {TopologyInfo} [topology] - Pre-computed topology (optional, computed if missing)
 * @returns {PatchResult}
 */
export function patchExistingSlots(workflow, loras, topology = null) {
    const patched = deepClone(workflow);
    const topo = topology || analyzeWorkflowTopology(patched);

    /** @type {PatchResult['applied']} */
    const applied = [];
    /** @type {ResolvedLora[]} */
    const overflow = [];
    /** @type {string[]} */
    const warnings = [];

    // Get existing LoRA nodes sorted by node ID for deterministic ordering
    const loraNodes = [...topo.existingLoras].sort((a, b) => {
        const na = parseInt(a.nodeId, 10);
        const nb = parseInt(b.nodeId, 10);
        return na - nb;
    });

    if (loraNodes.length === 0) {
        // No existing LoRA slots — everything overflows
        overflow.push(...loras);
        if (loras.length > 0) {
            warnings.push(`No existing LoRA nodes in workflow. ${loras.length} LoRA(s) could not be applied.`);
        }
        return { patchedWorkflow: patched, applied, overflow, warnings };
    }

    const assignment = _assignLorasToExistingSlots(loras, loraNodes);

    // Fill slots
    for (let i = 0; i < loraNodes.length; i++) {
        const slotInfo = loraNodes[i];
        const node = patched[slotInfo.nodeId];
        if (!node) continue;

        if (assignment.slots[i]) {
            // Assign LoRA to this slot
            const lora = assignment.slots[i];
            node.inputs.lora_name = lora.name;
            node.inputs.strength_model = validateStrength(lora.modelStrength);
            if (node.class_type === KNOWN_NODE_CLASSES.LORA_LOADER && lora.clipStrength !== undefined) {
                node.inputs.strength_clip = validateStrength(lora.clipStrength);
            }
            // Update meta title for visibility
            if (node._meta) {
                node._meta.title = `LoRA: ${lora.name}`;
            }
            applied.push({ nodeId: slotInfo.nodeId, loraName: lora.name });
        } else {
            // Disable unused slot
            node.inputs.lora_name = 'none';
            node.inputs.strength_model = 0;
            if (node.class_type === KNOWN_NODE_CLASSES.LORA_LOADER) {
                node.inputs.strength_clip = 0;
            }
            if (node._meta) {
                node._meta.title = 'LoRA: (disabled)';
            }
            warnings.push(`LoRA slot node "${slotInfo.nodeId}" disabled — no LoRA assigned.`);
        }
    }

    // Overflow
    overflow.push(...assignment.overflow);
    warnings.push(...assignment.warnings);
    if (overflow.length > 0) {
        warnings.push(
            `${overflow.length} LoRA(s) exceeded available slots (${loraNodes.length}). ` +
            `Overflow: ${overflow.map(lora => lora.name).join(', ')}`,
        );
    }

    return { patchedWorkflow: patched, applied, overflow, warnings };
}

// ---------------------------------------------------------------------------
// insertLoraChainModelOnly
// ---------------------------------------------------------------------------

/**
 * Insert a chain of LoraLoaderModelOnly nodes between the model source
 * and all model consumers.
 *
 * Strategy for Krea2-style workflows (UNETLoader → model-only path):
 * 1. Find the primary model source node (UNETLoader)
 * 2. Find all nodes consuming model from that source (KSampler, FaceDetailer)
 * 3. Generate collision-free node IDs starting from (maxNodeId + 100)
 * 4. Create LoraLoaderModelOnly chain: source → LoRA₁ → LoRA₂ → ... → LoRAₙ
 * 5. Rewire all original consumers to take model from the last LoRA node
 *
 * @param {object} workflow - Parsed workflow (will be deep-cloned)
 * @param {ResolvedLora[]} loras - Resolved LoRA list
 * @param {TopologyInfo} [topology] - Pre-computed topology
 * @returns {PatchResult}
 */
export function insertLoraChainModelOnly(workflow, loras, topology = null) {
    const patched = deepClone(workflow);
    const topo = topology || analyzeWorkflowTopology(patched);

    /** @type {PatchResult['applied']} */
    const applied = [];
    /** @type {string[]} */
    const warnings = [];
    /** @type {Array<{nodeId: string, classType: string}>} */
    const insertedNodes = [];
    /** @type {Array<{nodeId: string, inputName: string}>} */
    const rewiredConsumers = [];

    if (loras.length === 0) {
        return { patchedWorkflow: patched, applied, overflow: [], warnings, insertedNodes, rewiredConsumers };
    }

    // Find the primary model source (prefer UNETLoader, fall back to CheckpointLoader)
    const primarySource = _findPrimaryModelSource(topo);
    if (!primarySource) {
        warnings.push('No model source node found (UNETLoader or CheckpointLoaderSimple). Cannot auto-insert LoRAs.');
        return { patchedWorkflow: patched, applied, overflow: [...loras], warnings, insertedNodes, rewiredConsumers };
    }

    // Find all direct model consumers of the primary source
    // These are nodes whose `model` input references the primary source
    const directConsumers = _findDirectModelConsumers(patched, primarySource.nodeId);

    if (directConsumers.length === 0) {
        warnings.push(`Model source node "${primarySource.nodeId}" has no model consumers. Cannot insert LoRA chain.`);
        return { patchedWorkflow: patched, applied, overflow: [...loras], warnings, insertedNodes, rewiredConsumers };
    }

    // Generate node IDs for the LoRA chain
    let nextId = getMaxNodeId(patched) + NODE_ID_OFFSET;

    // Build the chain: source → LoRA₁ → LoRA₂ → ... → LoRAₙ
    let previousNodeId = primarySource.nodeId;
    let previousSlot = primarySource.outputSlot;

    for (const lora of loras) {
        const newNodeId = String(nextId++);

        patched[newNodeId] = {
            inputs: {
                model: [previousNodeId, previousSlot],
                lora_name: lora.name,
                strength_model: validateStrength(lora.modelStrength),
            },
            class_type: KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY,
            _meta: { title: `LoRA: ${lora.name}` },
        };

        insertedNodes.push({ nodeId: newNodeId, classType: KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY });
        applied.push({ nodeId: newNodeId, loraName: lora.name });

        // Next LoRA in chain takes model from this one (output slot 0)
        previousNodeId = newNodeId;
        previousSlot = 0;
    }

    // Rewire all original consumers to point to the last LoRA node
    const lastLoraNodeId = previousNodeId;
    for (const consumer of directConsumers) {
        const consumerNode = patched[consumer.nodeId];
        if (!consumerNode || !consumerNode.inputs) continue;

        consumerNode.inputs[consumer.inputName] = [lastLoraNodeId, 0];
        rewiredConsumers.push({ nodeId: consumer.nodeId, inputName: consumer.inputName });
    }

    console.log(
        `${LOG_TAG} Inserted ${loras.length} LoraLoaderModelOnly node(s) between ` +
        `"${primarySource.nodeId}" and ${directConsumers.length} consumer(s)`,
    );

    return { patchedWorkflow: patched, applied, overflow: [], warnings, insertedNodes, rewiredConsumers };
}

// ---------------------------------------------------------------------------
// insertLoraChainFull
// ---------------------------------------------------------------------------

/**
 * Insert a chain of LoraLoader (model + clip) nodes.
 *
 * For CheckpointLoaderSimple workflows where both model and CLIP come
 * from the same source node.
 *
 * @param {object} workflow - Parsed workflow (will be deep-cloned)
 * @param {ResolvedLora[]} loras - Resolved LoRA list
 * @param {TopologyInfo} [topology] - Pre-computed topology
 * @returns {PatchResult}
 */
export function insertLoraChainFull(workflow, loras, topology = null) {
    const patched = deepClone(workflow);
    const topo = topology || analyzeWorkflowTopology(patched);

    /** @type {PatchResult['applied']} */
    const applied = [];
    /** @type {string[]} */
    const warnings = [];
    /** @type {Array<{nodeId: string, classType: string}>} */
    const insertedNodes = [];
    /** @type {Array<{nodeId: string, inputName: string}>} */
    const rewiredConsumers = [];

    if (loras.length === 0) {
        return { patchedWorkflow: patched, applied, overflow: [], warnings, insertedNodes, rewiredConsumers };
    }

    // Find the checkpoint source
    const checkpointSource = topo.modelSources.find(
        s => s.classType === KNOWN_NODE_CLASSES.CHECKPOINT_LOADER,
    );
    if (!checkpointSource) {
        warnings.push('No CheckpointLoaderSimple found. Cannot insert full LoRA chain.');
        return { patchedWorkflow: patched, applied, overflow: [...loras], warnings, insertedNodes, rewiredConsumers };
    }

    const directModelConsumers = _findDirectModelConsumers(patched, checkpointSource.nodeId);
    const directClipConsumers = _findDirectClipConsumers(patched, checkpointSource.nodeId);

    let nextId = getMaxNodeId(patched) + NODE_ID_OFFSET;

    // CheckpointLoaderSimple outputs: slot 0 = model, slot 1 = clip
    let prevModelNodeId = checkpointSource.nodeId;
    let prevModelSlot = 0;
    let prevClipNodeId = checkpointSource.nodeId;
    let prevClipSlot = 1;

    for (const lora of loras) {
        const newNodeId = String(nextId++);

        patched[newNodeId] = {
            inputs: {
                model: [prevModelNodeId, prevModelSlot],
                clip: [prevClipNodeId, prevClipSlot],
                lora_name: lora.name,
                strength_model: validateStrength(lora.modelStrength),
                strength_clip: validateStrength(lora.clipStrength ?? lora.modelStrength),
            },
            class_type: KNOWN_NODE_CLASSES.LORA_LOADER,
            _meta: { title: `LoRA: ${lora.name}` },
        };

        insertedNodes.push({ nodeId: newNodeId, classType: KNOWN_NODE_CLASSES.LORA_LOADER });
        applied.push({ nodeId: newNodeId, loraName: lora.name });

        // LoraLoader outputs: slot 0 = model, slot 1 = clip
        prevModelNodeId = newNodeId;
        prevModelSlot = 0;
        prevClipNodeId = newNodeId;
        prevClipSlot = 1;
    }

    // Rewire model consumers
    const lastNodeId = prevModelNodeId;
    for (const consumer of directModelConsumers) {
        const node = patched[consumer.nodeId];
        if (!node || !node.inputs) continue;
        node.inputs[consumer.inputName] = [lastNodeId, 0];
        rewiredConsumers.push({ nodeId: consumer.nodeId, inputName: consumer.inputName });
    }

    // Rewire CLIP consumers
    for (const consumer of directClipConsumers) {
        const node = patched[consumer.nodeId];
        if (!node || !node.inputs) continue;
        node.inputs[consumer.inputName] = [lastNodeId, 1];
        rewiredConsumers.push({ nodeId: consumer.nodeId, inputName: consumer.inputName });
    }

    return { patchedWorkflow: patched, applied, overflow: [], warnings, insertedNodes, rewiredConsumers };
}

// ---------------------------------------------------------------------------
// patchWorkflow — main entry point
// ---------------------------------------------------------------------------

/**
 * @typedef {object} PatchOptions
 * @property {string} [strategy='auto'] - 'existing-slot', 'auto-insert', or 'auto'
 * @property {boolean} [forceModelOnly=false] - Force LoraLoaderModelOnly even for checkpoint workflows
 */

/**
 * Main entry point for workflow LoRA patching.
 *
 * Strategy selection:
 * - 'existing-slot': Only fill existing LoRA slots, overflow if not enough
 * - 'auto-insert': Skip existing slots, always insert new nodes
 * - 'auto': Try existing slots first; if overflow remains, auto-insert the rest
 *
 * @param {object} workflow - Parsed ComfyUI workflow
 * @param {ResolvedLora[]} loras - Resolved LoRAs ordered by priority
 * @param {PatchOptions} [options={}]
 * @returns {PatchResult}
 */
export function patchWorkflow(workflow, loras, options = {}) {
    const strategy = options.strategy || LORA_STRATEGY.AUTO;
    const forceModelOnly = options.forceModelOnly || false;

    if (!loras || loras.length === 0) {
        return {
            patchedWorkflow: deepClone(workflow),
            applied: [],
            overflow: [],
            warnings: [],
            insertedNodes: [],
            rewiredConsumers: [],
        };
    }

    // Pre-compute topology once
    const topology = analyzeWorkflowTopology(workflow);
    const hasPerLoraStrategy = loras.some(lora => {
        const targetStrategy = lora?.target?.strategy;
        return targetStrategy === LORA_STRATEGY.EXISTING_SLOT ||
            targetStrategy === LORA_STRATEGY.AUTO_INSERT;
    });

    if (hasPerLoraStrategy && strategy === LORA_STRATEGY.AUTO) {
        return _patchByPerLoraStrategy(workflow, loras, topology, forceModelOnly);
    }

    // Strategy: existing-slot only
    if (strategy === LORA_STRATEGY.EXISTING_SLOT) {
        return patchExistingSlots(workflow, loras, topology);
    }

    // Strategy: auto-insert only
    if (strategy === LORA_STRATEGY.AUTO_INSERT) {
        return _autoInsert(workflow, loras, topology, forceModelOnly);
    }

    // Strategy: auto (existing slot first, then auto-insert overflow)
    const slotResult = patchExistingSlots(workflow, loras, topology);

    if (slotResult.overflow.length === 0) {
        // All LoRAs fit in existing slots
        return slotResult;
    }

    // Auto-insert the overflow LoRAs into the already-patched workflow
    const insertResult = _autoInsert(
        slotResult.patchedWorkflow,
        slotResult.overflow,
        null, // re-analyze the patched workflow
        forceModelOnly,
    );

    // Merge results
    return {
        patchedWorkflow: insertResult.patchedWorkflow,
        applied: [...slotResult.applied, ...insertResult.applied],
        overflow: insertResult.overflow,
        warnings: [...slotResult.warnings, ...insertResult.warnings],
        insertedNodes: insertResult.insertedNodes || [],
        rewiredConsumers: insertResult.rewiredConsumers || [],
    };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Auto-insert LoRA chain based on detected model path type.
 * @param {object} workflow
 * @param {ResolvedLora[]} loras
 * @param {TopologyInfo|null} topology
 * @param {boolean} forceModelOnly
 * @returns {PatchResult}
 * @private
 */
function _autoInsert(workflow, loras, topology, forceModelOnly) {
    const topo = topology || analyzeWorkflowTopology(workflow);

    if (forceModelOnly || topo.modelPathType === 'unet-separate') {
        return insertLoraChainModelOnly(workflow, loras, topo);
    }

    if (topo.modelPathType === 'checkpoint-combined') {
        return insertLoraChainFull(workflow, loras, topo);
    }

    // Unknown path type — try model-only as it's safer (doesn't touch CLIP path)
    const warnings = [
        'Could not determine model path type (neither UNETLoader nor CheckpointLoaderSimple found). ' +
        'Using LoraLoaderModelOnly as fallback.',
    ];
    const result = insertLoraChainModelOnly(workflow, loras, topo);
    result.warnings.unshift(...warnings);
    return result;
}

/**
 * Respect strategy on each resolved LoRA while preserving the resolver's
 * priority order. Explicit existing-slot bindings never fall back to inserted
 * nodes; explicit auto-insert bindings never consume existing slots.
 */
function _patchByPerLoraStrategy(workflow, loras, topology, forceModelOnly) {
    const existingCandidates = loras.filter(
        lora => lora?.target?.strategy !== LORA_STRATEGY.AUTO_INSERT,
    );
    const insertOnly = loras.filter(
        lora => lora?.target?.strategy === LORA_STRATEGY.AUTO_INSERT,
    );

    if (existingCandidates.length === 0) {
        return _autoInsert(workflow, insertOnly, topology, forceModelOnly);
    }

    const slotResult = patchExistingSlots(workflow, existingCandidates, topology);
    const strictOverflow = slotResult.overflow.filter(
        lora => lora?.target?.strategy === LORA_STRATEGY.EXISTING_SLOT,
    );
    const autoOverflow = slotResult.overflow.filter(
        lora => lora?.target?.strategy !== LORA_STRATEGY.EXISTING_SLOT,
    );
    const insertSet = new Set([...autoOverflow, ...insertOnly]);
    const insertCandidates = loras.filter(lora => insertSet.has(lora));

    if (insertCandidates.length === 0) {
        return {
            ...slotResult,
            overflow: strictOverflow,
        };
    }

    const insertResult = _autoInsert(
        slotResult.patchedWorkflow,
        insertCandidates,
        null,
        forceModelOnly,
    );
    const warnings = [...slotResult.warnings, ...insertResult.warnings];
    if (strictOverflow.length > 0) {
        warnings.push(
            `${strictOverflow.length} LoRA đặt strategy existing-slot không có slot phù hợp: ` +
            strictOverflow.map(lora => lora.name).join(', '),
        );
    }

    return {
        patchedWorkflow: insertResult.patchedWorkflow,
        applied: [...slotResult.applied, ...insertResult.applied],
        overflow: [...strictOverflow, ...insertResult.overflow],
        warnings,
        insertedNodes: insertResult.insertedNodes || [],
        rewiredConsumers: insertResult.rewiredConsumers || [],
    };
}

/**
 * Assign bindings to existing nodes. target.nodeId is strict. target.slot can
 * be either an existing LoRA node ID or a one-based slot number.
 */
function _assignLorasToExistingSlots(loras, loraNodes) {
    const slots = Array(loraNodes.length).fill(null);
    const overflow = [];
    const warnings = [];
    const sequential = [];

    for (const lora of loras) {
        const targetNodeId = lora?.target?.nodeId == null
            ? ''
            : String(lora.target.nodeId).trim();
        const targetSlot = lora?.target?.slot == null
            ? ''
            : String(lora.target.slot).trim();
        let requestedIndex = -1;
        let strictTarget = false;

        if (targetNodeId) {
            requestedIndex = loraNodes.findIndex(node => String(node.nodeId) === targetNodeId);
            strictTarget = true;
        } else if (targetSlot) {
            requestedIndex = loraNodes.findIndex(node => String(node.nodeId) === targetSlot);
            if (requestedIndex < 0 && /^\d+$/.test(targetSlot)) {
                const oneBasedIndex = Number(targetSlot) - 1;
                requestedIndex = oneBasedIndex >= 0 && oneBasedIndex < loraNodes.length
                    ? oneBasedIndex
                    : -1;
            }
            strictTarget = requestedIndex >= 0 || /^\d+$/.test(targetSlot);
        }

        if (strictTarget) {
            if (requestedIndex >= 0 && slots[requestedIndex] === null) {
                slots[requestedIndex] = lora;
            } else {
                overflow.push(lora);
                warnings.push(
                    requestedIndex < 0
                        ? `Không tìm thấy slot/node "${targetNodeId || targetSlot}" cho LoRA ${lora.name}.`
                        : `Slot/node "${targetNodeId || targetSlot}" đã được binding ưu tiên cao hơn sử dụng.`,
                );
            }
        } else {
            sequential.push(lora);
        }
    }

    for (const lora of sequential) {
        const freeIndex = slots.findIndex(slot => slot === null);
        if (freeIndex < 0) {
            overflow.push(lora);
        } else {
            slots[freeIndex] = lora;
        }
    }

    return { slots, overflow, warnings };
}

/**
 * Find the primary model source node from topology.
 * Prefers UNETLoader, falls back to CheckpointLoaderSimple.
 * Excludes existing LoRA nodes (they are pass-through, not original sources).
 *
 * @param {TopologyInfo} topology
 * @returns {{nodeId: string, classType: string, outputSlot: number}|null}
 * @private
 */
function _findPrimaryModelSource(topology) {
    // Prefer UNETLoader
    const unet = topology.modelSources.find(s => s.classType === KNOWN_NODE_CLASSES.UNET_LOADER);
    if (unet) return unet;

    // Fall back to CheckpointLoaderSimple
    const ckpt = topology.modelSources.find(s => s.classType === KNOWN_NODE_CLASSES.CHECKPOINT_LOADER);
    if (ckpt) return ckpt;

    return null;
}

/**
 * Find all nodes that directly consume `model` from a given source node.
 * @param {object} workflow
 * @param {string} sourceNodeId
 * @returns {Array<{nodeId: string, inputName: string}>}
 * @private
 */
function _findDirectModelConsumers(workflow, sourceNodeId) {
    /** @type {Array<{nodeId: string, inputName: string}>} */
    const consumers = [];

    for (const [nodeId, node] of Object.entries(workflow)) {
        if (nodeId === sourceNodeId) continue;
        const inputs = node.inputs || {};
        for (const [inputName, value] of Object.entries(inputs)) {
            if (!Array.isArray(value) || value.length < 2) continue;
            if (String(value[0]) === sourceNodeId && inputName === 'model') {
                consumers.push({ nodeId, inputName });
            }
        }
    }

    return consumers;
}

/**
 * Find all nodes that directly consume `clip` from a given source node.
 * @param {object} workflow
 * @param {string} sourceNodeId
 * @returns {Array<{nodeId: string, inputName: string}>}
 * @private
 */
function _findDirectClipConsumers(workflow, sourceNodeId) {
    /** @type {Array<{nodeId: string, inputName: string}>} */
    const consumers = [];

    for (const [nodeId, node] of Object.entries(workflow)) {
        if (nodeId === sourceNodeId) continue;
        const inputs = node.inputs || {};
        for (const [inputName, value] of Object.entries(inputs)) {
            if (!Array.isArray(value) || value.length < 2) continue;
            if (String(value[0]) === sourceNodeId && inputName === 'clip') {
                consumers.push({ nodeId, inputName });
            }
        }
    }

    return consumers;
}
