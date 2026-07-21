import assert from 'node:assert/strict';
import test from 'node:test';

import { IndependentPromptEngine } from '../lib/independent-prompt-engine.js';
import { createDefaultSettings } from '../lib/schema.js';

test('P2-02 injects resolved Lorebook context into the Independent LLM request', async () => {
    const settings = createDefaultSettings();
    settings.llm = {
        enabled: true,
        baseUrl: 'http://example.test/v1',
        apiKey: '',
        model: 'fixture-model',
        maxTokens: 100,
        temperature: 0,
        topP: 1,
        timeout: 1000,
    };
    settings.promptInjection.enabled = true;
    settings.promptInjection.enginePrompt = 'Compile image prompts.';

    let request = null;
    let resolverOptions = null;
    const engine = new IndependentPromptEngine({
        adapter: {
            complete: async payload => {
                request = payload;
                return {
                    content: '{"insertions":[{"after_paragraph":1,"prompt":"portrait"}]}',
                    id: 'response-1',
                    model: 'fixture-model',
                };
            },
        },
        lorebookResolver: async (_context, options) => {
            resolverOptions = options;
            return {
                contextText: '[LOREBOOK_CONTEXT]\n[Aria#1]\nBlue eyes\n[/LOREBOOK_CONTEXT]',
                warnings: ['Fixture Lorebook warning'],
                books: [{ bookName: 'Aria' }],
                selectedEntries: [{ uid: 1 }],
            };
        },
    });

    const result = await engine.compile({
        settings,
        context: { chat: [] },
        chat: [{ is_user: false, mes: 'Aria enters.' }],
        currentMesId: 0,
        fallbackText: 'Aria enters.',
    });

    assert.equal(resolverOptions.settings, settings);
    assert.equal(resolverOptions.mesId, 0);
    assert.ok(request.messages.some(message =>
        message.role === 'system' &&
        message.content.includes('[LOREBOOK_CONTEXT]') &&
        message.content.includes('Blue eyes'),
    ));
    assert.deepEqual(result.warnings, ['Fixture Lorebook warning']);
    assert.equal(result.lorebookDiagnostics.books[0].bookName, 'Aria');
});
