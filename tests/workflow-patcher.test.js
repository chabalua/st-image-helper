import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mock browser global
global.console = { ...console, warn: () => {}, error: () => {} };

import { parseWorkflow, materializeParameters, analyzeWorkflowTopology } from '../lib/workflow-service.js';
import { patchWorkflow, insertLoraChainModelOnly } from '../lib/workflow-patcher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper to load fixtures
function loadFixture(name) {
    const p = path.resolve(__dirname, 'fixtures', name);
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

test('workflow-service: parse and materialize parameters', (t) => {
    const raw = {
        "1": { class_type: "EmptyLatentImage", inputs: { width: "%width%", height: "%height%" } },
        "2": { class_type: "KSamplerAdvanced", inputs: { cfg: "%cfg%", steps: "%steps%", sampler_name: "%sampler%" } },
        "3": { class_type: "CLIPTextEncode", inputs: { text: "%prompt%" } }
    };
    const parsed = parseWorkflow(raw);
    const { workflow: materialized, unresolvedPlaceholders } = materializeParameters(parsed, {
        width: 1024,
        height: 1024,
        cfg: 4.5,
        steps: "30", // should be coerced to int
        sampler: "er_sde",
        prompt: "A beautiful scenery"
    });

    assert.strictEqual(unresolvedPlaceholders.length, 0);
    assert.strictEqual(materialized["1"].inputs.width, 1024);
    assert.strictEqual(materialized["1"].inputs.height, 1024);
    assert.strictEqual(materialized["2"].inputs.cfg, 4.5);
    assert.strictEqual(materialized["2"].inputs.steps, 30);
    assert.strictEqual(materialized["2"].inputs.sampler_name, "er_sde");
    assert.strictEqual(materialized["3"].inputs.text, "A beautiful scenery");
});

test('workflow-service: unresolved placeholders fail closed', (t) => {
    const raw = {
        "1": { class_type: "EmptyLatentImage", inputs: { width: "%width%", height: "%height%" } },
    };
    const { unresolvedPlaceholders } = materializeParameters(raw, { width: 1024 }); // missing height
    assert.strictEqual(unresolvedPlaceholders.length, 1);
    assert.strictEqual(unresolvedPlaceholders[0].placeholder, "%height%");
});

test('workflow-patcher: topology detects Krea2 model path', (t) => {
    const krea2 = loadFixture('krea2.json');
    const topo = analyzeWorkflowTopology(krea2);
    
    assert.strictEqual(topo.modelPathType, 'unet-separate');
    assert.ok(topo.modelSources.find(s => s.classType === 'UNETLoader' && s.nodeId === '1'));
    assert.ok(topo.modelConsumers.find(c => c.nodeId === '7' && c.classType === 'KSamplerAdvanced'));
    assert.ok(topo.modelConsumers.find(c => c.nodeId === '11' && c.classType === 'FaceDetailer'));
});

test('workflow-patcher: insertLoraChainModelOnly safely rewires KSampler and FaceDetailer', (t) => {
    const krea2 = loadFixture('krea2.json');
    
    const loras = [
        { name: "lora1.safetensors", modelStrength: 0.8 },
        { name: "lora2.safetensors", modelStrength: 0.5 }
    ];

    const result = patchWorkflow(krea2, loras, { strategy: 'auto-insert' });
    
    assert.strictEqual(result.applied.length, 2);
    assert.strictEqual(result.overflow.length, 0);
    assert.strictEqual(result.insertedNodes.length, 2);

    const patched = result.patchedWorkflow;
    
    // Find inserted nodes
    const loraNodes = Object.values(patched).filter(n => n.class_type === 'LoraLoaderModelOnly');
    assert.strictEqual(loraNodes.length, 2);

    // KSampler (7) and FaceDetailer (11) should now reference the LAST LoRA node instead of UNETLoader (1)
    const lastLoraNodeId = result.insertedNodes[1].nodeId;
    
    assert.strictEqual(patched["7"].inputs.model[0], lastLoraNodeId);
    assert.strictEqual(patched["11"].inputs.model[0], lastLoraNodeId);
});

test('workflow-patcher: rejects ambiguous or malformed graphs gracefully', (t) => {
    const ambiguous = {
        "1": { class_type: "UNETLoader", inputs: {} },
        "2": { class_type: "CheckpointLoaderSimple", inputs: {} }, // Both UNET and Checkpoint
        "3": { class_type: "KSampler", inputs: { model: ["1", 0] } }
    };
    
    const loras = [{ name: "lora.safetensors", modelStrength: 1.0 }];
    const result = patchWorkflow(ambiguous, loras, { strategy: 'auto-insert' });
    
    // Should fallback to ModelOnly with warning
    assert.ok(result.warnings.some(w => w.includes('fallback')));
    assert.strictEqual(result.insertedNodes.length, 1);
});
