import assert from 'node:assert/strict';
import test from 'node:test';

import { EXT_SETTINGS_KEY } from '../lib/constants.js';
import { runPreflight } from '../lib/diagnostics.js';
import { summarizePreflight } from '../lib/preflight-summary.js';
import { createDefaultSettings } from '../lib/schema.js';
import { initStore } from '../lib/store.js';

test('P2-02 preflight exposes selected and skipped Lorebook entries without raw content in summary', async () => {
    const settings = createDefaultSettings();
    settings.lorebooks.global = ['Diagnostic Book'];
    const context = {
        extensionSettings: { [EXT_SETTINGS_KEY]: settings },
        saveSettingsDebounced: () => {},
        groupId: null,
        characterId: -1,
        characters: [],
        chat: [{ mes: 'portrait keyword' }],
        loadWorldInfo: async name => ({
            name,
            entries: {
                1: { uid: 1, key: ['portrait'], content: 'PRIVATE_SELECTED_CONTENT' },
                2: { uid: 2, disable: true, constant: true, content: 'PRIVATE_DISABLED_CONTENT' },
            },
        }),
    };
    initStore(context);

    const report = await runPreflight(context);
    const summary = summarizePreflight(report);

    assert.equal(report.matchedLorebooks.length, 1);
    assert.deepEqual(report.lorebookEntries.map(entry => entry.uid), [1]);
    assert.deepEqual(report.skippedLorebookEntries.map(entry => entry.uid), [2]);
    assert.equal(summary.details.lorebookCount, 1);
    assert.equal(summary.details.lorebookEntryCount, 1);
    assert.equal(summary.details.skippedLorebookEntryCount, 1);
    assert.doesNotMatch(report.sanitizedSummary, /PRIVATE_SELECTED_CONTENT|PRIVATE_DISABLED_CONTENT/);
});
