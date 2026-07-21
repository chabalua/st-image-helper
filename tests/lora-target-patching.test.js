import assert from 'node:assert/strict';
import test from 'node:test';

import { LORA_STRATEGY } from '../lib/constants.js';
import { patchExistingSlots, patchWorkflow } from '../lib/workflow-patcher.js';

test('P2-01 assigns explicit node and one-based slot targets before sequential bindings', () => {
    const workflow = {
        1: { class_type: 'UNETLoader', inputs: { unet_name: 'model.safetensors' } },
        10: {
            class_type: 'LoraLoaderModelOnly',
            inputs: { model: ['1', 0], lora_name: 'none', strength_model: 0 },
        },
        20: {
            class_type: 'LoraLoaderModelOnly',
            inputs: { model: ['10', 0], lora_name: 'none', strength_model: 0 },
        },
        30: { class_type: 'KSampler', inputs: { model: ['20', 0] } },
    };
    const result = patchExistingSlots(workflow, [
        lora('explicit-node.safetensors', LORA_STRATEGY.EXISTING_SLOT, { nodeId: '20' }),
        lora('first-free.safetensors', LORA_STRATEGY.EXISTING_SLOT),
    ]);

    assert.equal(result.patchedWorkflow[20].inputs.lora_name, 'explicit-node.safetensors');
    assert.equal(result.patchedWorkflow[10].inputs.lora_name, 'first-free.safetensors');
    assert.equal(result.overflow.length, 0);
});

test('P2-01 honors mixed per-binding strategies and keeps strict slot overflow visible', () => {
    const workflow = {
        1: { class_type: 'UNETLoader', inputs: { unet_name: 'model.safetensors' } },
        10: {
            class_type: 'LoraLoaderModelOnly',
            inputs: { model: ['1', 0], lora_name: 'none', strength_model: 0 },
        },
        30: { class_type: 'KSampler', inputs: { model: ['10', 0] } },
    };
    const result = patchWorkflow(workflow, [
        lora('slot.safetensors', LORA_STRATEGY.EXISTING_SLOT, { nodeId: '10' }),
        lora('insert.safetensors', LORA_STRATEGY.AUTO_INSERT),
        lora('missing-slot.safetensors', LORA_STRATEGY.EXISTING_SLOT, { nodeId: '999' }),
    ], { strategy: LORA_STRATEGY.AUTO });

    assert.equal(result.patchedWorkflow[10].inputs.lora_name, 'slot.safetensors');
    assert.deepEqual(result.overflow.map(item => item.name), ['missing-slot.safetensors']);
    assert.equal(result.insertedNodes.length, 1);
    assert.deepEqual(
        result.applied.map(item => item.loraName),
        ['slot.safetensors', 'insert.safetensors'],
    );
    assert.ok(result.warnings.some(message => message.includes('existing-slot')));
});

function lora(name, strategy, targetPatch = {}) {
    return {
        name,
        modelStrength: 0.8,
        clipStrength: 0.7,
        target: {
            strategy,
            slot: null,
            nodeId: null,
            ...targetPatch,
        },
    };
}
