import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createLoraCatalogControlState } from '../lib/lora-catalog-controls.js';

test('P2-04D.4 offline LoRA control keeps the stored filename visible and locked', () => {
    const state = createLoraCatalogControlState([], 'legacy/aria.safetensors', 'unknown');

    assert.equal(state.connected, false);
    assert.equal(state.disabled, true);
    assert.equal(state.canAdd, false);
    assert.equal(state.missingFromCatalog, false);
    assert.deepEqual(state.options, [
        { value: 'legacy/aria.safetensors', label: 'legacy/aria.safetensors (đã lưu)' },
        { value: '', label: '-- Chọn LoRA --' },
    ]);
});

test('P2-04D.4 live LoRA catalog permits adding and retains a missing legacy filename', () => {
    const state = createLoraCatalogControlState(
        ['styles/live.safetensors', 'characters/aria.safetensors'],
        'legacy/aria.safetensors',
        'ready',
    );

    assert.equal(state.connected, true);
    assert.equal(state.disabled, false);
    assert.equal(state.canAdd, true);
    assert.equal(state.missingFromCatalog, true);
    assert.deepEqual(state.options, [
        { value: 'legacy/aria.safetensors', label: 'legacy/aria.safetensors (không có trong catalog)' },
        { value: '', label: '-- Chọn LoRA --' },
        { value: 'styles/live.safetensors', label: 'styles/live.safetensors' },
        { value: 'characters/aria.safetensors', label: 'characters/aria.safetensors' },
    ]);
});

test('P2-04D.4 an empty connected catalog does not invent selectable LoRAs', () => {
    const state = createLoraCatalogControlState([], '', 'ready');

    assert.equal(state.connected, true);
    assert.equal(state.canAdd, false);
    assert.deepEqual(state.options, [{ value: '', label: '-- Chọn LoRA --' }]);
});

test('G4 character details use the shared catalog and keep technical targets behind Sửa', async () => {
    const source = await readFile(new URL('../ui/pages/characters.js', import.meta.url), 'utf8');

    assert.match(source, /getSharedComfyUIConnectionSession/);
    assert.match(source, /createComfyUIConnectionStatus/);
    assert.match(source, /createLoraCatalogControlState/);
    assert.match(source, /Bật hoặc tắt bằng một lần bấm/);
    assert.match(source, /Đóng sửa/);
    assert.match(source, /Tệp LoRA/);
    assert.match(source, /Thêm LoRA/);
    assert.match(source, /Vai trò LoRA/);
    assert.match(source, /Nhận dạng nhân vật/);
    assert.match(source, /Phong cách/);
    assert.match(source, /Chi tiết/);
    assert.match(source, /createLoraBinding\(\{\s*role:\s*LORA_ROLE\.CHARACTER/s);
    assert.doesNotMatch(source, /globalLoras/);
    assert.doesNotMatch(source, /LoRA toàn cục/);
});
