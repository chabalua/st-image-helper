import { strict as assert } from 'assert';
import { resolveCharacterKey } from '../lib/character-resolver.js';
import { normalizeLorebook } from '../lib/lorebook-adapter.js';
import { checkConflicts, normalizeLoraFilename } from '../lib/lora-binding-service.js';
import { migrateV45ToV46 } from '../lib/migrations.js';
import { runPreflight } from '../lib/diagnostics.js';

async function runTests() {
    console.log('--- Testing character-resolver.js ---');
    const soloContext = { groupId: null, characterId: 0, characters: [{ avatar: 'avatar1.png' }] };
    assert.equal(resolveCharacterKey(soloContext), 'avatar1.png', 'Solo chat identity');

    const groupContext = { 
        groupId: 1, 
        chat: [
            { is_user: true },
            { is_user: false, original_avatar: 'avatar2.png' }
        ] 
    };
    const ambiguousGroupKey = resolveCharacterKey(groupContext);
    assert.equal(ambiguousGroupKey, null, 'Ambiguous group chat must fail closed');

    const explicitGroupContext = { 
        groupId: 1, 
        chat: [
            { is_user: true },
            { is_user: false, original_avatar: 'avatar3.png' }
        ] 
    };
    assert.equal(resolveCharacterKey(explicitGroupContext, 1), 'avatar3.png', 'Explicit group message identity');

    console.log('--- Testing lorebook-adapter.js ---');
    const wiWithFileId = { file_id: 'stable_id.json', name: 'My Book', entries: [] };
    const normBook = normalizeLorebook(wiWithFileId);
    assert.equal(normBook.bookId, 'stable_id.json', 'File ID takes precedence');

    const wiWithoutFileId = { uid: 'uid123', name: 'Other Book', entries: [] };
    const normBook2 = normalizeLorebook(wiWithoutFileId);
    assert.equal(normBook2.bookId, 'uid123', 'UID fallback');

    console.log('--- Testing lora-binding-service.js ---');
    assert.equal(normalizeLoraFilename(' C:\\My Models\\lora.safetensors '), 'c:/my models/lora', 'Path and extension normalization');

    console.log('--- Testing migrations.js ---');
    const oldConfig = {
        comfyuiConnection: { host: 'localhost', apiKey: 'secret' },
        defaultParams: { loras: [{ name: 'test.safetensors', strength: 0.8 }] },
        worldbookSelections: {
            'Aria': { selectedBooks: ['book1'], loras: [{ name: 'aria.safetensors', strength: 1.0 }] }
        }
    };
    const chars = [{ name: 'Aria', avatar: 'aria_avatar.png' }];
    const { settings, report } = migrateV45ToV46(oldConfig, chars);
    assert.equal(settings.comfyui.host, 'localhost', 'Host migrated');
    assert.equal(settings.comfyui.apiKey, undefined, 'API key redacted');
    assert.equal(settings.globalLoras.length, 1, 'Global LoRA migrated');
    assert.equal(settings.characterProfiles['character:aria_avatar.png'].promptLorebooks[0], 'book1', 'Profile book migrated');
    assert.equal(settings.characterProfiles['character:aria_avatar.png'].loraBindings[0].lora.name, 'aria.safetensors', 'Profile LoRA migrated');
    assert.equal(report.success, true, 'Migration successful');

    console.log('All tests passed successfully!');
}

runTests().catch(err => {
    console.error('Test failed:', err);
    process.exit(1);
});
