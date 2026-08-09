import assert from 'node:assert/strict';
import test from 'node:test';

import { collectCharacterMemorySources } from '../lib/character-memory-sources.js';
import { createDefaultSettings } from '../lib/schema.js';

test('CM-01B collects card, Lorebook and bounded chat sources in deterministic order', async () => {
    const settings = createDefaultSettings();
    const context = {
        characterId: 0,
        characters: [{
            name: 'Aria',
            avatar: 'aria.png',
            data: {
                description: 'A woman with black hair and blue eyes.',
                personality: 'Calm and observant.',
            },
        }],
        chat: [
            { is_user: true, name: 'User', mes: 'Aria enters the room.' },
            {
                is_user: false,
                name: 'Aria',
                mes: 'She smiles.\n[IMG_GEN]\nold generated prompt\n[/IMG_GEN]',
            },
        ],
    };
    const lorebookResolver = async () => ({
        selectedEntries: [{
            bookId: 'aria-book',
            bookName: 'Aria Book',
            uid: 7,
            sources: ['character'],
            content: 'Aria has a small beauty mark under her left eye.',
        }],
        warnings: [],
    });

    const result = await collectCharacterMemorySources(context, {
        settings,
        characterKey: 'aria.png',
        mesId: 1,
        lorebookResolver,
    });

    assert.equal(result.characterKey, 'aria.png');
    assert.equal(result.profileKey, 'character:aria.png');
    assert.deepEqual(
        result.sources.map(source => source.kind),
        ['character-card', 'character-card', 'lorebook-entry', 'chat-message', 'chat-message'],
    );
    assert.match(result.sources[0].id, /^character-card:aria.png:description$/);
    assert.equal(result.sources.some(source => source.content.includes('old generated prompt')), false);
    assert.equal(result.sources.every(source => /^[a-f0-9]{8}$/.test(source.contentHash)), true);
    assert.match(result.sourceFingerprint, /^[a-f0-9]{8}$/);
});

test('CM-01B enforces source budgets and reports unresolved characters without throwing', async () => {
    const settings = createDefaultSettings();
    const result = await collectCharacterMemorySources({
        characters: [],
        chat: [{ is_user: true, mes: 'x'.repeat(100) }],
    }, {
        settings,
        characterKey: null,
        maxSourceChars: 20,
        maxTotalChars: 20,
        lorebookResolver: async () => {
            throw new Error('must not run');
        },
    });

    assert.equal(result.characterKey, '');
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].content.length, 20);
    assert.match(result.sources[0].content, /…$/);
    assert.equal(result.warnings.some(warning => /character key/i.test(warning)), true);
    assert.equal(result.warnings.some(warning => /rút gọn/i.test(warning)), true);
});
