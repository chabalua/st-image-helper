import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
    PROMPT_AUTHORING_MODE,
    PROMPT_CONTEXT_SLOT,
    compilePromptAuthoringMessages,
    createPromptPresetLibrary,
    exportSillyTavernPromptPreset,
    exportPromptPresetDocument,
    importPromptPresetDocuments,
    importSillyTavernPromptPreset,
    normalizePromptPreset,
    removePromptPresetFromLibrary,
} from '../lib/prompt-authoring.js';
import { IndependentPromptEngine } from '../lib/independent-prompt-engine.js';

const CHAT = [
    { is_user: true, mes: 'Old user message' },
    { is_user: false, mes: 'Recent assistant message' },
];

test('P2-04D.5 General Prompt mode preserves the legacy enginePrompt request contract', () => {
    const messages = compilePromptAuthoringMessages({
        chat: CHAT,
        currentMesId: 1,
        latestMessage: 'Scene one.\n\nScene two.',
        lorebookContext: '[Aria#1] blue eyes',
        promptSettings: {
            enginePrompt: 'Legacy system prompt',
            historyCount: 1,
            outputContract: 'json-insertions',
        },
    });

    assert.equal(messages[0].role, 'system');
    assert.equal(messages[0].content, 'Legacy system prompt');
    assert.match(messages[1].content, /Context Lorebook/);
    assert.deepEqual(messages[2], { role: 'user', content: 'Old user message' });
    assert.match(messages.at(-1).content, /\[P1\] Scene one\./);
    assert.match(messages.at(-1).content, /after_paragraph/);
});

test('P2-04D.5 Preset mode keeps ordered roles/enabled flags and resolves dynamic context slots', () => {
    const preset = normalizePromptPreset({
        name: 'Fixture preset',
        vendorFlag: 'keep-me',
        blocks: [
            { id: 'system', role: 'system', enabled: true, content: 'Preset system' },
            { id: 'disabled', role: 'assistant', enabled: false, content: 'Never send this' },
            { id: 'history', role: 'user', enabled: true, slot: PROMPT_CONTEXT_SLOT.CHAT_HISTORY, content: '' },
            { id: 'lore', role: 'system', enabled: true, slot: PROMPT_CONTEXT_SLOT.LOREBOOK, content: '' },
            { id: 'scene', role: 'user', enabled: true, slot: PROMPT_CONTEXT_SLOT.LATEST_SCENE, content: '' },
        ],
    });
    const reloaded = normalizePromptPreset(JSON.parse(JSON.stringify(preset)));
    const messages = compilePromptAuthoringMessages({
        chat: CHAT,
        currentMesId: 1,
        latestMessage: 'Latest scene',
        lorebookContext: 'Lorebook payload',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            outputContract: 'raw-prompt',
            historyCount: 2,
            preset: reloaded,
        },
    });

    assert.deepEqual(reloaded.blocks.map(item => [item.id, item.role, item.enabled]), [
        ['system', 'system', true],
        ['disabled', 'assistant', false],
        ['history', 'user', true],
        ['lore', 'system', true],
        ['scene', 'user', true],
    ]);
    assert.equal(reloaded.vendorFlag, 'keep-me');
    assert.deepEqual(messages.map(item => item.role), ['system', 'user', 'system', 'user']);
    assert.ok(messages.every(item => !item.content.includes('Never send this')));
    assert.match(messages[2].content, /Lorebook payload/);
    assert.match(messages[3].content, /Latest scene/);
    assert.ok(messages.every(item => !/Positive:|Negative:/i.test(item.content)));
});

test('preset mode automatically carries the latest completed visual state into a new chat turn', () => {
    const messages = compilePromptAuthoringMessages({
        chat: [{
            is_user: false,
            mes: 'Previous story [IMG_GEN]planned prompt hidden from history[/IMG_GEN]',
            extra: {
                ih46_generations: [{
                    state: 'ready',
                    insertionIndex: 0,
                    generationSnapshot: {
                        scene: {
                            positivePrompt: 'Aria in the same blue dress, holding a silver key',
                        },
                    },
                }, {
                    state: 'idle',
                    insertionIndex: 1,
                    prompt: 'unrendered future outfit',
                }],
            },
        }, {
            is_user: true,
            mes: 'Continue the story',
        }],
        currentMesId: 2,
        latestMessage: 'Aria enters the next room.',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            historyCount: 1,
            preset: {
                sourceFormat: 'st-chatu8-context',
                blocks: [{
                    id: 'context',
                    role: 'system',
                    enabled: true,
                    content: 'HISTORY={{上下文}}\nSCENE={{正文}}',
                }],
            },
        },
    });

    const payload = messages.map(message => message.content).join('\n');
    assert.match(payload, /<visual_continuity>/);
    assert.match(payload, /Aria in the same blue dress, holding a silver key/);
    assert.doesNotMatch(payload, /unrendered future outfit/);
    assert.doesNotMatch(payload, /planned prompt hidden from history/);
    assert.match(payload, /Aria enters the next room\./);
});

test('preset visual-continuity macro controls placement without duplicating automatic context', () => {
    const messages = compilePromptAuthoringMessages({
        chat: [{
            mes: 'Previous generated turn',
            extra: {
                ih46_generation: {
                    state: 'ready',
                    prompt: 'latest completed state',
                },
            },
        }],
        currentMesId: 1,
        latestMessage: 'Current scene',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            preset: {
                blocks: [{
                    id: 'continuity',
                    role: 'system',
                    content: 'STATE={{image_continuity}}',
                }],
            },
        },
    });

    const payload = messages.map(message => message.content).join('\n');
    assert.match(payload, /STATE=<visual_continuity>/);
    assert.equal(payload.match(/<visual_continuity>/g)?.length, 1);
    assert.doesNotMatch(payload, /\{\{image_continuity\}\}/);
});

test('P2-04D.5 SillyTavern preset import/export retains unknown fields, prompt order and enabled state', () => {
    const source = {
        temperature: 0.75,
        vendor_extension: { untouched: true },
        prompts: [
            {
                identifier: 'main',
                name: 'Main',
                role: 'system',
                content: 'Main content',
                system_prompt: true,
                unknown_prompt_field: 'keep-main',
            },
            {
                identifier: 'custom-1',
                name: 'Custom',
                role: 'assistant',
                content: 'Custom content',
                injection_depth: 7,
                unknown_prompt_field: 'keep-custom',
            },
        ],
        prompt_order: [{
            character_id: 100001,
            custom_order_field: 'keep-order',
            order: [
                { identifier: 'custom-1', enabled: false, order_note: 'keep-custom-order' },
                { identifier: 'main', enabled: true, order_note: 'keep-main-order' },
            ],
        }],
    };

    const imported = importSillyTavernPromptPreset(source, { name: 'Imported fixture' });
    assert.deepEqual(imported.blocks.slice(0, 2).map(item => [item.id, item.role, item.enabled]), [
        ['custom-1', 'assistant', false],
        ['main', 'system', true],
    ]);

    const exported = exportSillyTavernPromptPreset(imported);
    assert.equal(exported.vendor_extension.untouched, true);
    assert.equal(exported.prompts[0].unknown_prompt_field, 'keep-main');
    assert.equal(exported.prompts[1].injection_depth, 7);
    assert.equal(exported.prompt_order[0].custom_order_field, 'keep-order');
    assert.deepEqual(exported.prompt_order[0].order.map(item => [item.identifier, item.enabled]), [
        ['custom-1', false],
        ['main', true],
    ]);
    assert.equal(exported.prompt_order[0].order[0].order_note, 'keep-custom-order');
});

test('P2-04D.5 a new Image Helper preset exports static messages and round-trips dynamic slots', () => {
    const preset = normalizePromptPreset({
        name: 'New preset',
        blocks: [
            { id: 'rules', name: 'Rules', role: 'system', enabled: true, content: 'Write image tags.' },
            { id: 'scene', name: 'Scene', role: 'user', enabled: true, slot: PROMPT_CONTEXT_SLOT.LATEST_SCENE },
        ],
    });

    const document = exportSillyTavernPromptPreset(preset);
    assert.equal(document.prompts.length, 1);
    assert.equal(document.prompts[0].content, 'Write image tags.');
    assert.equal(document.prompt_order[0].order[0].identifier, 'rules');
    assert.equal(document.extensions.imageHelperV46.contextBlocks[0].slot, PROMPT_CONTEXT_SLOT.LATEST_SCENE);

    const imported = importSillyTavernPromptPreset(document);
    assert.equal(imported.blocks.filter(block => block.slot === PROMPT_CONTEXT_SLOT.LATEST_SCENE).length, 1);
});

test('P2-04D.5 SillyTavern before/after world-info markers do not duplicate one resolved Lorebook payload', () => {
    const imported = importSillyTavernPromptPreset({
        prompts: [
            { identifier: 'worldInfoBefore', name: 'World before', marker: true },
            { identifier: 'worldInfoAfter', name: 'World after', marker: true },
        ],
        prompt_order: [{
            character_id: 100001,
            order: [
                { identifier: 'worldInfoBefore', enabled: true },
                { identifier: 'worldInfoAfter', enabled: true },
            ],
        }],
    });

    assert.equal(imported.blocks.filter(block => block.slot === PROMPT_CONTEXT_SLOT.LOREBOOK).length, 1);
});

test('P2-04D.5b imports a named st-chatu8 context profile and preserves its raw wrapper', () => {
    const source = {
        vendor_root: 'keep-root',
        'Krea2 named profile': {
            profile_note: 'keep-profile',
            entries: [
                {
                    id: 'always-rules',
                    name: 'Always rules',
                    role: 'system',
                    content: 'Rules before {{正文}}',
                    enabled: true,
                    triggerMode: 'always',
                    triggerWords: '',
                    andTriggerWords: '',
                    vendor_entry: 'keep-entry',
                },
                {
                    id: 'triggered-style',
                    name: 'Triggered style',
                    role: 'assistant',
                    content: 'Triggered content',
                    enabled: true,
                    triggerMode: 'trigger',
                    triggerWords: 'swimsuit,bikini',
                    andTriggerWords: 'beach,pool',
                },
            ],
        },
    };

    const imported = importPromptPresetDocuments(source, { sourceFileName: 'krea2.json' });
    assert.equal(imported.length, 1);
    assert.equal(imported[0].name, 'Krea2 named profile');
    assert.equal(imported[0].sourceFormat, 'st-chatu8-context');
    assert.equal(imported[0].sourceFileName, 'krea2.json');
    assert.deepEqual(imported[0].blocks.map(block => [block.id, block.role, block.triggerMode]), [
        ['always-rules', 'system', 'always'],
        ['triggered-style', 'assistant', 'trigger'],
    ]);

    imported[0].blocks[0].content = 'Edited {{正文}}';
    const exported = exportPromptPresetDocument(imported[0]);
    assert.equal(exported.vendor_root, 'keep-root');
    assert.equal(exported['Krea2 named profile'].profile_note, 'keep-profile');
    assert.equal(exported['Krea2 named profile'].entries[0].vendor_entry, 'keep-entry');
    assert.equal(exported['Krea2 named profile'].entries[0].content, 'Edited {{正文}}');
});

test('P2-04D.5b st-chatu8 triggers and known context variables compile like the source extension', () => {
    const [preset] = importPromptPresetDocuments({
        Krea2: {
            entries: [
                {
                    id: 'context',
                    role: 'system',
                    enabled: true,
                    triggerMode: 'always',
                    content: 'CTX={{上下文}}\nBOOK={{世界书触发}}\nBODY={{正文}}\nASK={{用户需求}}',
                },
                {
                    id: 'matched',
                    role: 'system',
                    enabled: true,
                    triggerMode: 'trigger',
                    triggerWords: 'swimsuit,bikini',
                    andTriggerWords: 'beach,pool',
                    content: 'MATCHED',
                },
                {
                    id: 'missing-and',
                    role: 'system',
                    enabled: true,
                    triggerMode: 'trigger',
                    triggerWords: 'swimsuit',
                    andTriggerWords: 'snow',
                    content: 'MISSING',
                },
            ],
        },
    });
    const messages = compilePromptAuthoringMessages({
        chat: [
            { is_user: true, mes: 'Make the scene cinematic' },
            { is_user: false, mes: 'Older assistant context' },
        ],
        currentMesId: 2,
        latestMessage: 'A swimsuit scene beside the beach.',
        lorebookContext: 'Character has brown hair.',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            historyCount: 4,
            outputContract: 'raw-prompt',
            preset,
        },
    });

    assert.equal(messages.length, 1);
    assert.match(messages[0].content, /BODY=A swimsuit scene beside the beach\./);
    assert.match(messages[0].content, /BOOK=Character has brown hair\./);
    assert.match(messages[0].content, /ASK=Make the scene cinematic/);
    assert.match(messages[0].content, /Older assistant context/);
    assert.match(messages[0].content, /MATCHED/);
    assert.ok(messages.every(message => !message.content.includes('MISSING')));
});

test('P2-04D.5e st-chatu8 image count and unavailable macro lists resolve deterministically', () => {
    const [preset] = importPromptPresetDocuments({
        Krea2: {
            entries: [{
                id: 'variables',
                role: 'system',
                enabled: true,
                triggerMode: 'always',
                content: [
                    'COUNT={@getvar::生图数量@}',
                    'CHARACTERS={{角色启用列表}}',
                    'COMMON={{通用角色启用列表}}',
                    'OUTFITS={{通用服装启用列表}}',
                    'BODY={{正文}}',
                    '<images><image><prompts>output</prompts></image></images>',
                ].join('\n'),
            }],
        },
    });
    const messages = compilePromptAuthoringMessages({
        latestMessage: 'Current body.',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            targetImageCount: 3,
            preset,
        },
    });

    assert.equal(preset.responseDialect, 'st-chatu8-images');
    assert.match(messages[0].content, /COUNT=3/);
    assert.match(messages[0].content, /BODY=Current body\./);
    assert.doesNotMatch(messages[0].content, /\{\{(?:角色启用列表|通用角色启用列表|通用服装启用列表)\}\}/);
});

test('P2-04D.5b preset library keeps imported resources addressable and deletable', () => {
    const first = normalizePromptPreset({ id: 'first', name: 'First', blocks: [] });
    const second = normalizePromptPreset({ id: 'second', name: 'Second', blocks: [] });
    const library = createPromptPresetLibrary({
        preset: first,
        presetLibrary: [first, second],
        activePresetId: 'second',
    });
    assert.equal(library.activePreset.id, 'second');

    const removed = removePromptPresetFromLibrary(library, 'second');
    assert.equal(removed.presets.length, 1);
    assert.equal(removed.activePreset.id, 'first');
});

test('P2-04D.5f st-chatu8 runtime fields resolve quantity, viewpoint and user request variables', () => {
    const messages = compilePromptAuthoringMessages({
        chat: [{ is_user: true, mes: 'Yêu cầu gốc trong lượt chat.' }],
        currentMesId: 1,
        latestMessage: 'Đoạn chính văn cần minh họa.',
        promptSettings: {
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            targetImageCount: 4,
            viewpointRequirement: 'góc nhìn từ trên cao',
            additionalRequirement: 'ưu tiên khoảnh khắc cuối đoạn',
            preset: {
                sourceFormat: 'st-chatu8-context',
                blocks: [{
                    id: 'runtime-variables',
                    role: 'system',
                    content: [
                        'COUNT={@getvar::生图数量@}|{{getvar::生图数量}}|{{生图数量}}',
                        'VIEW={@getvar::视角@}|{{getvar::视角}}|{{视角}}',
                        'REQUEST={@getvar::用户需求@}|{{getvar::用户需求}}|{{用户需求}}',
                    ].join('\n'),
                }],
            },
        },
    });

    assert.match(messages[0].content, /COUNT=4\|4\|4/);
    assert.match(messages[0].content, /VIEW=góc nhìn từ trên cao\|góc nhìn từ trên cao\|góc nhìn từ trên cao/);
    assert.match(messages[0].content, /Yêu cầu gốc trong lượt chat\./);
    assert.match(messages[0].content, /Góc nhìn: góc nhìn từ trên cao/);
    assert.match(messages[0].content, /Yêu cầu phụ: ưu tiên khoảnh khắc cuối đoạn/);
    assert.doesNotMatch(messages[0].content, /(?:getvar::|\{\{(?:生图数量|视角|用户需求))/);
});

test('P2-04D.5 compiled preview is byte-for-byte equal to the messages sent to the LLM adapter', async () => {
    const settings = {
        llm: {
            enabled: true,
            baseUrl: 'https://llm.example/v1',
            apiKey: 'secret',
            model: 'fixture',
            maxTokens: 100,
            temperature: 0,
            topP: 1,
            timeout: 1000,
        },
        promptInjection: {
            enabled: true,
            authoringMode: PROMPT_AUTHORING_MODE.PRESET,
            outputContract: 'raw-prompt',
            historyCount: 2,
            preset: {
                blocks: [
                    { id: 'system', role: 'system', enabled: true, content: 'System raw contract' },
                    { id: 'scene', role: 'user', enabled: true, slot: PROMPT_CONTEXT_SLOT.LATEST_SCENE },
                ],
            },
        },
    };
    const preview = compilePromptAuthoringMessages({
        chat: CHAT,
        currentMesId: 1,
        latestMessage: 'Latest scene',
        promptSettings: settings.promptInjection,
    });
    let request;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async payload => {
                request = payload;
                return { content: 'raw image prompt' };
            },
        },
    });
    await engine.compile({
        settings,
        chat: CHAT,
        currentMesId: 1,
        fallbackText: 'Latest scene',
    });

    assert.deepEqual(request.messages, preview);
});

test('P2-04D.5 page contract separates authoring, context sources and LLM connection', async () => {
    const [pageSource, shellSource] = await Promise.all([
        readFile(new URL('../ui/pages/prompt.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/app-shell.js', import.meta.url), 'utf8'),
    ]);

    assert.match(shellSource, /'AI tạo mô tả ảnh'/);
    assert.match(pageSource, /Prompt tổng/);
    assert.match(pageSource, /Preset/);
    assert.match(pageSource, /Nguồn dữ liệu/);
    assert.match(pageSource, /Bản xem trước nội dung gửi đi/);
    assert.match(pageSource, /Kết nối AI/);
    assert.match(pageSource, /role: 'tablist'/);
    assert.match(pageSource, /role: 'tabpanel'/);
    assert.match(pageSource, /Số prompt ảnh/);
    assert.match(pageSource, /Góc nhìn mặc định/);
    assert.match(pageSource, /Yêu cầu phụ mặc định/);
    assert.match(pageSource, /XML <images>\/<image>\/<prompts>/);
    assert.match(pageSource, /importPromptPresetDocuments/);
    assert.match(pageSource, /exportPromptPresetDocument/);
    assert.match(pageSource, /iconButton\('Tạo preset mới'/);
    assert.match(pageSource, /button\('Chỉnh nội dung preset'/);
    assert.match(pageSource, /iconButton\('Xóa preset'/);
    assert.doesNotMatch(pageSource, /Tiền tố positive/);
    assert.doesNotMatch(pageSource, /Negative prefix/);
});
