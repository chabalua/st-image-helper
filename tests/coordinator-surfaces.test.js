import assert from 'node:assert/strict';
import test from 'node:test';

import { createGenerationOrchestrator } from '../lib/generation-orchestrator.js';
import { createInsertionCoordinator } from '../lib/insertion-coordinator.js';
import { createPanelCoordinator } from '../lib/panel-coordinator.js';

test('P2-04D.6B coordinators expose only bootstrap-owned handlers', () => {
    const generation = createGenerationOrchestrator({});
    const insertion = createInsertionCoordinator({});
    const panel = createPanelCoordinator({});

    assert.deepEqual(sortedKeys(generation), sorted([
        'beginStreamingGeneration',
        'ingestStreamingSnapshot',
        'resetStreamingGeneration',
        'handleStreamingBlocksReady',
        'cancelOwnedJobsForBlocks',
        'cancelAllOwnedJobs',
        'invalidateOwnedJobsForMessage',
        'emitStoredGenerationPanels',
        'handleGenerationCancel',
        'triggerGeneration',
    ]));
    assert.deepEqual(sortedKeys(insertion), sorted([
        'processIndependentInsertions',
        'handleManualPromptRequest',
        'cancelManualPromptRequest',
        'cancelAllManualPromptRequests',
        'getCurrentSwipeText',
        'setCurrentSwipeText',
        'restoreCurrentSwipeText',
    ]));
    assert.deepEqual(sortedKeys(panel), sorted([
        'getPanelRawPrompt',
        'handlePanelGenerate',
        'handlePanelEditPrompt',
        'handlePanelCopyPrompt',
        'handlePanelActiveImageChange',
        'handlePanelDeleteActiveImage',
        'handlePanelDeleteAllImages',
        'handlePanelDeleteBlock',
        'cleanupRemovedMedia',
        'notifyUser',
    ]));
});

function sortedKeys(value) {
    return sorted(Object.keys(value));
}

function sorted(values) {
    return [...values].sort();
}
