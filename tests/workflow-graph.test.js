import assert from 'node:assert/strict';
import test from 'node:test';

import {
    addWorkflowNode,
    collectWorkflowEdges,
    createWorkflowLayout,
    duplicateWorkflowNode,
    parseWorkflowInputValue,
    removeWorkflowNode,
    setWorkflowNodeInput,
} from '../lib/workflow-graph.js';

const workflow = {
    1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    2: { class_type: 'KSampler', inputs: { model: ['1', 0], steps: 20 } },
    3: { class_type: 'SaveImage', inputs: { images: ['2', 0] } },
};

test('workflow graph reads real ComfyUI links and creates topology layout', () => {
    assert.deepEqual(collectWorkflowEdges(workflow).map(edge => [edge.sourceNodeId, edge.targetNodeId]), [
        ['1', '2'],
        ['2', '3'],
    ]);
    const layout = createWorkflowLayout(workflow);
    assert.ok(layout['1'].x < layout['2'].x);
    assert.ok(layout['2'].x < layout['3'].x);
});

test('workflow graph edits, adds, duplicates and removes nodes without mutating source', () => {
    const edited = setWorkflowNodeInput(workflow, '2', 'steps', 30);
    assert.equal(edited['2'].inputs.steps, 30);
    assert.equal(workflow['2'].inputs.steps, 20);

    const added = addWorkflowNode(edited, { class_type: 'PreviewImage' });
    assert.ok(added.workflow[added.nodeId]);
    const duplicated = duplicateWorkflowNode(added.workflow, '2');
    assert.equal(duplicated.workflow[duplicated.nodeId].class_type, 'KSampler');

    const removed = removeWorkflowNode(workflow, '2');
    assert.equal(removed['2'], undefined);
    assert.equal(removed['3'].inputs.images, undefined);
});

test('workflow graph parses input values as JSON when valid and raw strings otherwise', () => {
    assert.equal(parseWorkflowInputValue('42'), 42);
    assert.deepEqual(parseWorkflowInputValue('["1", 0]'), ['1', 0]);
    assert.equal(parseWorkflowInputValue('euler'), 'euler');
});

test('workflow graph lays out cyclic workflows without looping forever', () => {
    const cyclic = {
        1: { class_type: 'A', inputs: { fromB: ['2', 0] } },
        2: { class_type: 'B', inputs: { fromA: ['1', 0] } },
    };
    const layout = createWorkflowLayout(cyclic);
    assert.deepEqual(Object.keys(layout), ['1', '2']);
    assert.ok(Number.isFinite(layout['1'].x));
    assert.ok(Number.isFinite(layout['2'].y));
});
