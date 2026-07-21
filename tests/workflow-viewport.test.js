import assert from 'node:assert/strict';
import test from 'node:test';

import {
    clampWorkflowZoom,
    fitWorkflowZoom,
    zoomWorkflowAroundPoint,
} from '../lib/workflow-viewport.js';
import { WORKFLOW_EDITOR_ROOT_ATTRIBUTES } from '../ui/workflow-editor.js';

test('workflow editor owns the Image Helper design-token scope', () => {
    assert.equal(WORKFLOW_EDITOR_ROOT_ATTRIBUTES['data-ih46'], 'true');
    assert.equal(WORKFLOW_EDITOR_ROOT_ATTRIBUTES.role, 'dialog');
    assert.equal(WORKFLOW_EDITOR_ROOT_ATTRIBUTES['aria-modal'], 'true');
});

test('workflow viewport clamps zoom to a usable range', () => {
    assert.equal(clampWorkflowZoom(0.05), 0.25);
    assert.equal(clampWorkflowZoom(1.4), 1.4);
    assert.equal(clampWorkflowZoom(9), 2.5);
    assert.equal(clampWorkflowZoom('bad'), 1);
});

test('workflow viewport fits graph inside available canvas without upscaling', () => {
    assert.equal(fitWorkflowZoom({
        viewportWidth: 1000,
        viewportHeight: 700,
        contentWidth: 1800,
        contentHeight: 900,
        padding: 50,
    }), 0.5);
    assert.equal(fitWorkflowZoom({
        viewportWidth: 1600,
        viewportHeight: 1000,
        contentWidth: 800,
        contentHeight: 500,
    }), 1);
});

test('workflow viewport keeps the cursor anchor stable while zooming', () => {
    assert.deepEqual(zoomWorkflowAroundPoint({
        scrollLeft: 300,
        scrollTop: 200,
        anchorX: 250,
        anchorY: 150,
        fromZoom: 1,
        toZoom: 2,
    }), {
        zoom: 2,
        scrollLeft: 850,
        scrollTop: 550,
    });
});
