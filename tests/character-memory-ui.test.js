import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const charactersUrl = new URL('../ui/pages/characters.js', import.meta.url);

test('CM-01C detail panel keeps extraction, explicit review and lock controls', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /new CharacterMemoryExtractor\(\)/);
    assert.match(source, /setCharacterMemoryDraft/);
    assert.match(source, /AI (?:lấy|cập nhật) dữ liệu/);
    assert.match(source, /Duyệt & khóa/);
    assert.match(source, /Từ chối/);
    assert.match(source, /Mở khóa/);
    assert.match(source, /dynamicObservations/);
    assert.match(source, /không ghi vào bộ nhớ ổn định/);
});

test('CM-01C extraction still saves only draft and never copies it into approved', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(
        source,
        /characterMemory:\s*setCharacterMemoryDraft\(\s*current\.characterMemory,\s*result\.draft/s,
    );
    assert.doesNotMatch(source, /approved:\s*result\.draft/);
});

test('G4.2 renders card-first embedded characters, external prompt library and per-character LoRA', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /Bộ đang dùng/);
    assert.match(source, /CARD ĐANG CHƠI/);
    assert.match(source, /Nhân vật trong Lorebook của card/);
    assert.match(source, /Thư viện prompt ngoài/);
    assert.match(source, /Đưa .* vào bảng nhân vật/);
    assert.match(source, /Chọn tất cả/);
    assert.match(source, /Bỏ tất cả/);
    assert.match(source, /Xem thử/);
    assert.match(source, /buildSceneWorkspace/);
    assert.match(source, /patchSceneCharacterBinding/);
    assert.match(source, /upsertLorebookEntryCharacter/);
    assert.match(source, /patchSceneLorebookEntry/);
    assert.match(source, /Lorebook gốc không bị sửa/);
    assert.doesNotMatch(source, /Tư thế chung/);
    assert.doesNotMatch(source, /renderAssetCell\('Quần áo'/);
});

test('G4.2 row changes stay card-scoped, keep assets on removal and mark settings dirty', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /activateScenePreset\(current\.library, presetId, current\.cardId\)/);
    assert.match(source, /removeSceneCharacterBinding/);
    assert.match(source, /saveScenePreset\(nextLibrary, scene\)/);
    assert.match(source, /characterLibrary:\s*library/);
    assert.match(source, /shell\?\.setDirty\?\.\(true\)/);
    assert.match(source, /Dữ liệu tách riêng theo card/);
    assert.match(source, /dữ liệu và LoRA riêng vẫn được giữ/);
});

test('G4.2 search fields debounce rerender and restore the caret instead of reversing input', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /scheduleSearchRender/);
    assert.match(source, /selectionStart/);
    assert.match(source, /setSelectionRange/);
    assert.doesNotMatch(source, /characterSearch/);
});

test('G4.2.2 rerenders preserve modal and Lorebook list scroll positions', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /captureWorkspaceScroll/);
    assert.match(source, /restoreWorkspaceScroll/);
    assert.match(source, /mainTop:\s*Number\(scrollHost\?\.scrollTop\)/);
    assert.match(source, /dataset:\s*\{ scrollKey: 'card-lorebook-entries' \}/);
    assert.match(source, /dataset:\s*\{ scrollKey: 'prompt-lorebook-sources' \}/);
    assert.match(source, /requestAnimationFrame\(restore\)/);
    assert.match(source, /focus\?\.\(\{ preventScroll: true \}\)/);
});

test('G4 removes the old tabbed manager and payload editor instead of hiding it', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.doesNotMatch(source, /activeCharactersTab/);
    assert.doesNotMatch(source, /createCharacterTabs/);
    assert.doesNotMatch(source, /ih46-character-tab/);
    assert.doesNotMatch(source, /ih46-character-manager/);
    assert.doesNotMatch(source, /Hồ sơ đang làm việc/);
    assert.doesNotMatch(source, /LoRA toàn cục/);
    assert.doesNotMatch(source, /Kiểm tra gửi AI/);
    assert.doesNotMatch(source, /compilePromptAuthoringMessages/);
    assert.doesNotMatch(source, /Messages cuối cùng gửi AI/);
});

test('G4 keeps details closed until the user opens a character or LoRA', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /selectedCharacterId = null/);
    assert.match(source, /detailMode = 'facts'/);
    assert.match(source, /detailMode = 'loras'/);
    assert.match(source, /if \(selectedCharacterId\)/);
    assert.match(source, /aria-labelledby': 'ih46-character-detail-title'/);
});

test('G4 LoRA list exposes one-click toggles and technical fields only after Sửa', async () => {
    const source = await readFile(charactersUrl, 'utf8');

    assert.match(source, /Bật hoặc tắt bằng một lần bấm/);
    assert.match(source, /openLoraBindingId === binding\.id/);
    assert.match(source, /Tệp LoRA/);
    assert.match(source, /Độ mạnh model/);
    assert.match(source, /Vai trò LoRA/);
    assert.match(source, /createLoraBinding\(\{\s*role:\s*LORA_ROLE\.CHARACTER/s);
    assert.doesNotMatch(source, /saveGlobalLoras/);
    assert.doesNotMatch(source, /globalLoras/);
});

test('G4 CSS contains responsive rows and no legacy character manager selectors', async () => {
    const css = await readFile(new URL('../style.css', import.meta.url), 'utf8');

    assert.match(css, /\.ih46-scene-character-row/);
    assert.match(css, /@media \(max-width: 760px\)/);
    assert.match(css, /\.ih46-scene-mobile-label/);
    assert.match(css, /\.ih46-character-detail-panel/);
    assert.match(css, /\.ih46-lorebook-picker/);
    assert.match(css, /\.ih46-entry-row/);
    assert.doesNotMatch(css, /\.ih46-character-tab-bar/);
    assert.doesNotMatch(css, /\.ih46-character-manager/);
    assert.doesNotMatch(css, /\.ih46-character-data-table/);
});
