/**
 * Pure helpers for inspecting and editing ComfyUI API-format workflows.
 * A connection is encoded by ComfyUI as [sourceNodeId, outputIndex].
 */

export function cloneWorkflow(workflow) {
    return JSON.parse(JSON.stringify(workflow || {}));
}

export function isWorkflowLink(value, workflow = null) {
    if (!Array.isArray(value) || value.length !== 2) return false;
    const [sourceNodeId, outputIndex] = value;
    if (!['string', 'number'].includes(typeof sourceNodeId)) return false;
    if (!Number.isInteger(Number(outputIndex)) || Number(outputIndex) < 0) return false;
    return !workflow || Object.prototype.hasOwnProperty.call(workflow, String(sourceNodeId));
}

export function collectWorkflowEdges(workflow) {
    const edges = [];
    for (const [targetNodeId, node] of Object.entries(workflow || {})) {
        for (const [inputName, value] of Object.entries(node?.inputs || {})) {
            if (!isWorkflowLink(value, workflow)) continue;
            edges.push({
                id: `${String(value[0])}:${Number(value[1])}->${targetNodeId}:${inputName}`,
                sourceNodeId: String(value[0]),
                sourceOutput: Number(value[1]),
                targetNodeId: String(targetNodeId),
                targetInput: inputName,
            });
        }
    }
    return edges;
}

export function createWorkflowLayout(workflow, savedPositions = {}) {
    const nodeIds = Object.keys(workflow || {});
    const edges = collectWorkflowEdges(workflow);
    const indegree = new Map(nodeIds.map(id => [id, 0]));
    const outgoing = new Map(nodeIds.map(id => [id, []]));
    for (const edge of edges) {
        indegree.set(edge.targetNodeId, (indegree.get(edge.targetNodeId) || 0) + 1);
        outgoing.get(edge.sourceNodeId)?.push(edge.targetNodeId);
    }

    const levels = new Map();
    const queue = nodeIds.filter(id => (indegree.get(id) || 0) === 0);
    for (const id of queue) levels.set(id, 0);
    while (queue.length > 0) {
        const id = queue.shift();
        const level = levels.get(id) || 0;
        for (const target of outgoing.get(id) || []) {
            levels.set(target, Math.max(levels.get(target) || 0, level + 1));
            indegree.set(target, (indegree.get(target) || 0) - 1);
            if (indegree.get(target) === 0) queue.push(target);
        }
    }

    let fallbackLevel = Math.max(0, ...levels.values());
    for (const id of nodeIds) {
        if (!levels.has(id)) levels.set(id, fallbackLevel++);
    }

    const rowsByLevel = new Map();
    const positions = {};
    for (const id of nodeIds) {
        const saved = savedPositions?.[id];
        if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
            positions[id] = { x: Number(saved.x), y: Number(saved.y) };
            continue;
        }
        const level = levels.get(id) || 0;
        const row = rowsByLevel.get(level) || 0;
        rowsByLevel.set(level, row + 1);
        positions[id] = {
            x: 48 + level * 310,
            y: 48 + row * 158,
        };
    }
    return positions;
}

export function getNextWorkflowNodeId(workflow) {
    const numericIds = Object.keys(workflow || {})
        .map(id => Number(id))
        .filter(Number.isInteger);
    let id = numericIds.length ? Math.max(...numericIds) + 1 : 1;
    while (Object.prototype.hasOwnProperty.call(workflow || {}, String(id))) id += 1;
    return String(id);
}

export function addWorkflowNode(workflow, node = {}) {
    const next = cloneWorkflow(workflow);
    const nodeId = getNextWorkflowNodeId(next);
    next[nodeId] = {
        inputs: cloneWorkflow(node.inputs || {}),
        class_type: String(node.class_type || 'NewNode'),
        _meta: {
            ...(node._meta || {}),
            title: String(node._meta?.title || node.class_type || 'Node mới'),
        },
    };
    return { workflow: next, nodeId };
}

export function duplicateWorkflowNode(workflow, nodeId) {
    const source = workflow?.[String(nodeId)];
    if (!source) return { workflow: cloneWorkflow(workflow), nodeId: null };
    return addWorkflowNode(workflow, {
        ...cloneWorkflow(source),
        _meta: {
            ...(source._meta || {}),
            title: `${source._meta?.title || source.class_type || 'Node'} (bản sao)`,
        },
    });
}

export function removeWorkflowNode(workflow, nodeId) {
    const removedId = String(nodeId);
    const next = cloneWorkflow(workflow);
    delete next[removedId];
    for (const node of Object.values(next)) {
        for (const [inputName, value] of Object.entries(node.inputs || {})) {
            if (isWorkflowLink(value) && String(value[0]) === removedId) {
                delete node.inputs[inputName];
            }
        }
    }
    return next;
}

export function setWorkflowNodeProperty(workflow, nodeId, property, value) {
    const next = cloneWorkflow(workflow);
    const node = next[String(nodeId)];
    if (!node) return next;
    if (property === 'title') {
        node._meta = { ...(node._meta || {}), title: String(value || '') };
    } else if (property === 'class_type') {
        node.class_type = String(value || 'Unknown');
    }
    return next;
}

export function setWorkflowNodeInput(workflow, nodeId, inputName, value) {
    const next = cloneWorkflow(workflow);
    const node = next[String(nodeId)];
    if (!node) return next;
    node.inputs = { ...(node.inputs || {}), [String(inputName)]: cloneWorkflow(value) };
    return next;
}

export function removeWorkflowNodeInput(workflow, nodeId, inputName) {
    const next = cloneWorkflow(workflow);
    const node = next[String(nodeId)];
    if (!node?.inputs) return next;
    delete node.inputs[String(inputName)];
    return next;
}

export function parseWorkflowInputValue(value) {
    const text = String(value ?? '').trim();
    if (text === '') return '';
    try {
        return JSON.parse(text);
    } catch {
        return String(value ?? '');
    }
}

export function formatWorkflowInputValue(value) {
    return typeof value === 'string' ? value : JSON.stringify(value);
}
