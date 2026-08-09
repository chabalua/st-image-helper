import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('P2-04D.6C settings shell provides mobile navigation and modal focus management', async () => {
    const [shell, focusManager] = await Promise.all([
        readFile(new URL('../ui/app-shell.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/dialog-focus.js', import.meta.url), 'utf8'),
    ]);

    assert.match(shell, /ih46-section-switcher/);
    assert.match(shell, /role:\s*'tablist'/);
    assert.match(shell, /aria-labelledby/);
    assert.match(shell, /aria-selected/);
    assert.match(shell, /aria-current/);
    assert.match(focusManager, /event\.key === 'Escape'/);
    assert.match(focusManager, /event\.key !== 'Tab'/);
    assert.match(focusManager, /previousFocus\?\.focus\?\.\(\)/);
});

test('P2-04D.6C ComfyUI tabs expose keyboard and screen-reader semantics', async () => {
    const source = await readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8');

    assert.match(source, /role:\s*'tablist'/);
    assert.match(source, /role:\s*'tab'/);
    assert.match(source, /role:\s*'tabpanel'/);
    assert.match(source, /aria-selected/);
    assert.match(source, /aria-controls/);
    assert.match(source, /ArrowLeft/);
    assert.match(source, /ArrowRight/);
    assert.match(source, /\.hidden = id !== tabId/);
});

test('P2-04D.6D Workflow Builder controls expose stable accessible names', async () => {
    const [source, comfyui, helpers] = await Promise.all([
        readFile(new URL('../ui/pages/workflow-builder.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/pages/comfyui.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/dom-helpers.js', import.meta.url), 'utf8'),
    ]);

    assert.match(source, /'aria-label': nodeDef\.label/);
    assert.match(source, /'aria-label': param\.label/);
    assert.match(source, /`\$\{nodeDef\.label\} \$\{param\.label\}`/);
    assert.match(comfyui, /workflowSaveStatusContainer\.appendChild\(banner\(/);
    assert.doesNotMatch(comfyui, /alert\('Đã lưu workflow từ Builder/);
    assert.match(helpers, /labelEl\.htmlFor = controlId/);
    assert.match(helpers, /control\.id = controlId/);
});

test('P2-04D.6C visual tokens avoid remote fonts and keep primary text contrast', async () => {
    const [css, editor] = await Promise.all([
        readFile(new URL('../style.css', import.meta.url), 'utf8'),
        readFile(new URL('../ui/workflow-editor.js', import.meta.url), 'utf8'),
    ]);

    assert.doesNotMatch(css, /fontshare\.com/);
    assert.match(css, /\.ih46-overlay\s*\{[^}]*width:\s*100vw;[^}]*height:\s*100dvh;/s);
    assert.match(css, /\.ih46-btn-primary\s*\{[^}]*color:\s*var\(--ih46-text-inverse\)/s);
    assert.match(css, /\.ih46-section-switcher\s*\{[^}]*overflow-x:\s*auto/s);
    assert.match(css, /\.ih46-tab-bar\s*\{[^}]*overflow-x:\s*auto/s);
    assert.doesNotMatch(css, /#6f7ee8|#8d99ff|#7f8cff|#9ba7ff/);
    assert.match(editor, /aria-labelledby/);
    assert.match(editor, /createDialogFocusManager/);
});
