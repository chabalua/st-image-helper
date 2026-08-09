import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function source(path) {
    return readFile(new URL(path, import.meta.url), 'utf8');
}

test('manual, automatic, streaming, panel and retry entry points converge on one generation worker', async () => {
    const [index, orchestrator, insertion, panel] = await Promise.all([
        source('../index.js'),
        source('../lib/generation-orchestrator.js'),
        source('../lib/insertion-coordinator.js'),
        source('../lib/panel-coordinator.js'),
    ]);

    assert.match(index, /worker:\s*\(task, signal\)\s*=>\s*triggerGeneration/);
    assert.match(index, /function runGeneration\(mesId, options = \{\}\)[\s\S]*triggerGeneration\(mesId/);
    assert.match(index, /EVENTS\.GENERATION_RETRY[\s\S]*queueMessageBlocks\(data\.mesId/);
    assert.match(orchestrator, /handleStreamingBlocksReady[\s\S]*queueMessageBlocks\(ownership\.mesId/);
    assert.match(insertion, /applyIndependentInsertions[\s\S]*queueMessageBlocks\(ownership\.mesId/);
    assert.match(panel, /handlePanelGenerate[\s\S]*queueMessageBlocks\(ownership\.mesId/);

    const productionSources = [index, orchestrator, insertion, panel];
    assert.equal(
        productionSources.reduce((count, text) => (
            count + (text.match(/generationService\.generate\(/g) || []).length
        ), 0),
        1,
    );
});

test('retry starts a new owned job so fixes to the active workflow can take effect', async () => {
    const index = await source('../index.js');

    assert.match(index, /GENERATION_RETRY[\s\S]*targetsCurrentGeneration/);
    assert.match(index, /GENERATION_RETRY[\s\S]*(?:queueMessageBlocks|runGeneration)/);
    assert.match(index, /retryOfJobId:\s*data\.jobId/);
    assert.doesNotMatch(index, /GENERATION_RETRY[\s\S]{0,1200}generationSnapshot\s*:/);
});

test('in-flight jobs persist their immutable snapshot before ComfyUI submission', async () => {
    const orchestrator = await readFile(
        new URL('../lib/generation-orchestrator.js', import.meta.url),
        'utf8',
    );
    const snapshotIndex = orchestrator.indexOf('generationSnapshot = createGenerationContextSnapshot');
    const generatingPersistIndex = orchestrator.indexOf('state: GEN_STATE.GENERATING', snapshotIndex);
    const submitIndex = orchestrator.indexOf('generationService.generate(request)', snapshotIndex);

    assert.ok(snapshotIndex >= 0);
    assert.ok(generatingPersistIndex > snapshotIndex);
    assert.ok(submitIndex > generatingPersistIndex);
    assert.match(
        orchestrator.slice(generatingPersistIndex, submitIndex),
        /generationSnapshot/,
    );
});

test('inline panels can reconcile queue state after a late DOM mount', async () => {
    const index = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const panel = await readFile(
        new URL('../ui/components/inline-image-panel.js', import.meta.url),
        'utf8',
    );

    assert.match(index, /getQueueTask:\s*getPanelQueueTask/);
    assert.match(index, /getRuntimeJob:\s*getPanelRuntimeJob/);
    assert.match(index, /function\s+getPanelQueueTask\s*\(/);
    assert.match(index, /function\s+getPanelRuntimeJob\s*\(/);
    assert.match(panel, /_actions\.getQueueTask/);
    assert.match(panel, /_actions\.getRuntimeJob/);
    assert.match(panel, /resolveStoredGenerationForSession\(generation,/);
    assert.match(panel, /getQueuePanelUpdate\(liveQueueTask\)/);
    assert.match(panel, /isCurrentQueuePayload\(queued\)/);
    assert.match(panel, /targetsCurrentMessageOwnership\(data, _context\)/);
    assert.match(panel, /if\s*\(panel\.state\s*!==\s*state\)\s*panel\.setState\(state\)/);
});
