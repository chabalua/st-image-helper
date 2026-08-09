import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    createCharacterMemoryVariables,
    resolveCharacterMemoryContext,
    resolveSceneCharacterMemoryContext,
} from '../lib/character-memory-context.js';
import {
    PROMPT_AUTHORING_MODE,
    PROMPT_CONTEXT_SLOT,
    compilePromptAuthoringMessages,
} from '../lib/prompt-authoring.js';
import { IndependentPromptEngine } from '../lib/independent-prompt-engine.js';

function createSettings() {
    return {
        characterProfiles: {
            'character:aria.png': {
                displayName: 'Aria',
                enabled: true,
                characterMemory: {
                    version: 1,
                    revision: 7,
                    draft: {
                        appearance: { hair: 'draft red hair' },
                        dynamicObservations: [{
                            type: 'outfit',
                            value: 'red dress',
                        }],
                    },
                    approved: {
                        identity: {
                            species: 'human',
                            aliases: ['Aria', 'Ari'],
                        },
                        appearance: {
                            hair: 'long black hair',
                            eyes: 'blue eyes',
                        },
                        promptAnchors: ['beauty mark'],
                        negativeAnchors: ['wrong eye color'],
                    },
                    lockedPaths: ['appearance.eyes'],
                    provenance: [{ id: 'card:aria' }],
                },
            },
        },
    };
}

function createContext() {
    return {
        characterId: 0,
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
        chat: [{ is_user: false, mes: 'Current scene' }],
    };
}

test('CM-01D resolves only approved Character Memory for the active character', () => {
    const resolved = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });

    assert.equal(resolved.available, true);
    assert.equal(resolved.characterKey, 'aria.png');
    assert.equal(resolved.displayName, 'Aria');
    assert.equal(resolved.revision, 7);
    assert.equal(resolved.approved.appearance.hair, 'long black hair');
    assert.equal(resolved.text.includes('red dress'), false);
    assert.equal(resolved.text.includes('draft red hair'), false);
    assert.equal(resolved.json.includes('"draft"'), false);
    assert.equal(resolved.json.includes('"dynamicObservations"'), false);
});

test('CM-01D emits deterministic English and Krea 2 compatible variables', () => {
    const resolved = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });
    const variables = createCharacterMemoryVariables(resolved);

    assert.equal(variables['{{character_memory_revision}}'], '7');
    assert.match(variables['{{character_identity}}'], /species: human/);
    assert.match(variables['{{character_appearance}}'], /hair: long black hair/);
    assert.equal(variables['{{character_prompt_anchors}}'], 'beauty mark');
    assert.equal(variables['{{character_negative_anchors}}'], 'wrong eye color');
    assert.equal(variables['{{角色记忆}}'], variables['{{character_memory}}']);
    assert.equal(variables['{@getvar::角色记忆@}'], variables['{{character_memory}}']);
    assert.match(variables['{{角色启用列表}}'], /Aria/);
});

test('CM-01D Krea 2 preset receives Character Memory variables without draft leakage', () => {
    const characterMemoryContext = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });
    const messages = compilePromptAuthoringMessages({
        latestMessage: 'Aria stands beside a window.',
        characterMemoryContext,
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                sourceFormat: 'st-chatu8-context',
                blocks: [{
                    id: 'krea-memory',
                    role: 'system',
                    content: [
                        'MEM={{character_memory}}',
                        'REV={{character_memory_revision}}',
                        'LIST={{角色启用列表}}',
                        'SCENE={{正文}}',
                    ].join('\n'),
                }],
            },
        },
    });

    assert.match(messages[0].content, /hair: long black hair/);
    assert.match(messages[0].content, /REV=7/);
    assert.match(messages[0].content, /LIST=Aria/);
    assert.match(messages[0].content, /SCENE=Aria stands beside a window\./);
    assert.doesNotMatch(messages[0].content, /red dress|draft red hair/);
    assert.doesNotMatch(messages[0].content, /\{\{character_memory/);
});

test('CM-01D disabled profiles and profiles without approved facts expose empty variables', () => {
    const settings = createSettings();
    settings.characterProfiles['character:aria.png'].enabled = false;
    const resolved = resolveCharacterMemoryContext({
        settings,
        context: createContext(),
        mesId: 0,
    });
    const variables = createCharacterMemoryVariables(resolved);

    assert.equal(resolved.available, false);
    assert.equal(variables['{{character_memory}}'], '');
    assert.equal(variables['{{角色启用列表}}'], '');
});

test('CM-01D resolves a group speaker when the generation message id is persisted as a string', () => {
    const context = {
        groupId: 'group-1',
        characters: [{ name: 'Aria', avatar: 'aria.png' }],
        chat: [{
            is_user: false,
            original_avatar: 'aria.png',
            mes: 'Current scene',
        }],
    };

    const resolved = resolveCharacterMemoryContext({
        settings: createSettings(),
        context,
        mesId: '0',
    });

    assert.equal(resolved.available, true);
    assert.equal(resolved.characterKey, 'aria.png');
});

test('CM-01D runtime LLM request resolves the active approved memory automatically', async () => {
    let request;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async payload => {
                request = payload;
                return { content: 'one final image prompt' };
            },
        },
        lorebookResolver: async () => ({ contextText: '', warnings: [] }),
    });
    const settings = {
        ...createSettings(),
        llm: {
            enabled: true,
            baseUrl: 'https://llm.example/v1',
            model: 'fixture',
        },
        promptInjection: {
            enabled: true,
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            outputContract: 'raw-prompt',
            preset: {
                sourceFormat: 'st-chatu8-context',
                blocks: [{
                    id: 'runtime-memory',
                    role: 'system',
                    content: 'CHAR={{角色启用列表}}\nSCENE={{正文}}',
                }],
            },
        },
    };

    await engine.compile({
        settings,
        chat: createContext().chat,
        currentMesId: 0,
        fallbackText: 'Current scene',
        context: createContext(),
    });

    assert.match(request.messages[0].content, /Aria/);
    assert.match(request.messages[0].content, /long black hair/);
    assert.match(request.messages[0].content, /Current scene/);
    assert.doesNotMatch(request.messages[0].content, /red dress|draft red hair/);
});

test('multi-character scene combines approved memory without exposing drafts', () => {
    const settings = createSettings();
    settings.characterProfiles['character:luna.png'] = {
        displayName: 'Luna',
        enabled: true,
        characterMemory: {
            version: 1,
            revision: 3,
            draft: { appearance: { hair: 'draft green hair' } },
            approved: {
                identity: { species: 'elf' },
                appearance: { hair: 'silver hair' },
                promptAnchors: ['moon tiara'],
                negativeAnchors: ['green hair'],
            },
            lockedPaths: [],
        },
    };
    const context = {
        characterId: 0,
        characters: [
            { name: 'Aria', avatar: 'aria.png' },
            { name: 'Luna', avatar: 'luna.png' },
        ],
    };

    const result = resolveSceneCharacterMemoryContext({
        settings,
        context,
        mesId: 0,
        sceneCharacters: [
            { characterKey: 'aria.png' },
            { characterKey: 'luna.png' },
        ],
    });

    assert.equal(result.available, true);
    assert.equal(result.characters.length, 2);
    assert.match(result.text, /silver hair/);
    assert.doesNotMatch(result.text, /draft green hair/);
    assert.deepEqual(result.approved.promptAnchors.includes('moon tiara'), true);
});

test('CM-01D prompt page documents Krea 2 variables and uses the runtime resolver in preview', async () => {
    const source = await readFile(
        new URL('../ui/pages/prompt.js', import.meta.url),
        'utf8',
    );

    assert.match(source, /Biến Character Memory cho Krea 2/);
    assert.match(source, /\{\{character_memory\}\}/);
    assert.match(source, /\{\{角色启用列表\}\}/);
    assert.match(source, /resolveCharacterMemoryContext/);
    assert.match(source, /characterMemoryContext:\s*resolveCharacterMemoryContext/);
});

test('Milestone A: inserts character context system message exactly once when preset has no macro', () => {
    const characterMemoryContext = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });
    const messages = compilePromptAuthoringMessages({
        latestMessage: 'Aria looks around.',
        characterMemoryContext,
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                blocks: [{
                    id: 'no-macro-block',
                    role: 'user',
                    content: 'Generate image for scene.',
                }],
            },
        },
    });

    // Should have 1 system message with characterMemoryContext.text and 1 user message
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'system');
    assert.match(messages[0].content, /Character: Aria/);
    assert.match(messages[0].content, /long black hair/);
    assert.equal(messages[1].role, 'user');
});

test('Milestone A: prevents double insertion when preset contains character macro', () => {
    const characterMemoryContext = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });
    const messages = compilePromptAuthoringMessages({
        latestMessage: 'Aria looks around.',
        characterMemoryContext,
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                blocks: [{
                    id: 'macro-block',
                    role: 'system',
                    content: 'CHAR={{character_memory}}',
                }],
            },
        },
    });

    // Should have only 1 system message (macro replaced in place, no extra inserted message)
    assert.equal(messages.length, 1);
    assert.equal(messages[0].role, 'system');
    assert.match(messages[0].content, /^CHAR=Character: Aria/);
});

test('Milestone E: a discarded chat-history block macro does not suppress automatic character context', () => {
    const characterMemoryContext = resolveCharacterMemoryContext({
        settings: createSettings(),
        context: createContext(),
        mesId: 0,
    });
    const messages = compilePromptAuthoringMessages({
        chat: [],
        currentMesId: -1,
        latestMessage: 'Aria looks around.',
        characterMemoryContext,
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                blocks: [
                    {
                        id: 'history-slot',
                        role: 'system',
                        slot: PROMPT_CONTEXT_SLOT.CHAT_HISTORY,
                        content: '{{character_memory}}',
                    },
                    {
                        id: 'scene-block',
                        role: 'user',
                        content: 'Generate the current scene.',
                    },
                ],
            },
        },
    });

    assert.equal(messages[0].role, 'system');
    assert.match(messages[0].content, /Character: Aria/);
    assert.equal(messages.filter(message => message.content.includes('Character: Aria')).length, 1);
});

test('Milestone A: warns when unsupported macro or macro lacking approved data is used', () => {
    const messages = compilePromptAuthoringMessages({
        latestMessage: 'Aria looks around.',
        characterMemoryContext: null, // No memory context available
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                blocks: [{
                    id: 'warn-block',
                    role: 'system',
                    content: 'CHAR={{character_memory}}\nCOMMON={{通用角色启用列表}}',
                }],
            },
        },
    });

    assert.ok(Array.isArray(messages.warnings));
    assert.ok(messages.warnings.some(w => w.includes('{{character_memory}}')));
    assert.ok(messages.warnings.some(w => w.includes('{{通用角色启用列表}}')));
});
