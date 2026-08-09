import { parseIndependentLlmResponse } from './independent-llm-response.js';
import { OpenAICompatibleLlmAdapter } from './openai-compatible-llm.js';
import { resolveLorebookContext } from './lorebook-context-resolver.js';
import { resolveSceneCharacterMemoryContext } from './character-memory-context.js';
import { resolveSceneCharacters } from './scene-character-resolver.js';
import {
    PROMPT_AUTHORING_MODE,
    compilePromptAuthoringMessages,
    createPromptPresetLibrary,
    numberLatestParagraphs,
} from './prompt-authoring.js';

export class IndependentPromptEngine {
    constructor({
        adapter = new OpenAICompatibleLlmAdapter(),
        lorebookResolver = resolveLorebookContext,
    } = {}) {
        this.adapter = adapter;
        this.lorebookResolver = lorebookResolver;
    }

    /**
     * Compile story text into normalized v45.1-compatible insertions.
     * P1-05 consumes the complete `insertions` collection and binds every item
     * to its requested paragraph; `prompt` remains as a legacy convenience.
     */
    async compile({
        settings,
        chat,
        currentMesId,
        fallbackText,
        context,
        signal,
        runtimePromptOptions = {},
        sceneCharacters: suppliedSceneCharacters = null,
        characterMemoryContext: suppliedCharacterMemoryContext = null,
    }) {
        const llm = settings?.llm || {};
        const promptSettings = settings?.promptInjection || {};
        const effectivePromptSettings = {
            ...promptSettings,
            ...normalizeRuntimePromptOptions(runtimePromptOptions),
        };
        if (!llm.enabled || !promptSettings.enabled) {
            const prompt = String(fallbackText || '').trim();
            return {
                source: 'fallback',
                prompt,
                insertions: [{
                    afterParagraph: null,
                    prompt,
                    negativePrompt: '',
                    overrides: {},
                }],
                warnings: [],
                usage: null,
            };
        }

        let lorebookDiagnostics = null;
        const lorebookWarnings = [];
        if (context && typeof this.lorebookResolver === 'function') {
            try {
                lorebookDiagnostics = await this.lorebookResolver(context, {
                    settings,
                    mesId: currentMesId,
                });
                lorebookWarnings.push(...(lorebookDiagnostics.warnings || []));
            } catch (error) {
                lorebookWarnings.push(`Không phân giải được Lorebook: ${error?.message || String(error)}`);
            }
        }

        const sceneCharacters = Array.isArray(suppliedSceneCharacters)
            ? suppliedSceneCharacters
            : resolveSceneCharacters(context, currentMesId, {
                settings,
                text: fallbackText,
            });
        const characterMemoryContext = suppliedCharacterMemoryContext
            || resolveSceneCharacterMemoryContext({
                settings,
                context,
                mesId: currentMesId,
                sceneCharacters,
            });

        const messages = buildIndependentLlmMessages({
            chat,
            currentMesId,
            latestMessage: fallbackText,
            lorebookContext: lorebookDiagnostics?.contextText || '',
            characterMemoryContext,
            promptSettings: {
                ...effectivePromptSettings,
                startTag: settings?.automation?.triggerTag,
                endTag: settings?.automation?.endTag,
            },
        });
        const compilerWarnings = Array.isArray(messages.warnings) ? messages.warnings : [];
        const response = await this.adapter.complete({
            baseUrl: llm.baseUrl,
            apiKey: llm.apiKey,
            model: llm.model,
            messages,
            maxTokens: llm.maxTokens,
            temperature: llm.temperature,
            topP: llm.topP,
            timeout: llm.timeout,
            signal,
        });
        const activePreset = effectivePromptSettings.authoringMode === PROMPT_AUTHORING_MODE.PRESET
            ? createPromptPresetLibrary(effectivePromptSettings).activePreset
            : null;
        const parsed = parseIndependentLlmResponse(response.content, {
            contract: effectivePromptSettings.outputContract,
            allowPlainTextFallback: true,
            startTag: settings?.automation?.triggerTag,
            endTag: settings?.automation?.endTag,
            responseDialect: activePreset?.responseDialect || '',
            sourceText: fallbackText,
        });

        return {
            source: 'independent-llm',
            prompt: parsed.insertions[0].prompt,
            insertions: parsed.insertions,
            rawResponse: String(response.content || ''),
            warnings: [...lorebookWarnings, ...compilerWarnings, ...parsed.warnings],
            lorebookDiagnostics,
            responseFormat: parsed.format,
            responseId: response.id || null,
            model: response.model || llm.model,
            usage: response.usage || null,
        };
    }
}

export function buildIndependentLlmMessages({
    chat,
    currentMesId,
    latestMessage,
    lorebookContext = '',
    characterMemoryContext = null,
    promptSettings = {},
}) {
    return compilePromptAuthoringMessages({
        chat,
        currentMesId,
        latestMessage,
        lorebookContext,
        characterMemoryContext,
        promptSettings,
    });
}

export { numberLatestParagraphs };

function normalizeRuntimePromptOptions(value) {
    if (!value || typeof value !== 'object') return {};
    const normalized = {};
    if (Object.prototype.hasOwnProperty.call(value, 'targetImageCount')) {
        const count = Number(value.targetImageCount);
        normalized.targetImageCount = Number.isFinite(count)
            ? Math.max(1, Math.min(8, Math.round(count)))
            : 1;
    }
    if (Object.prototype.hasOwnProperty.call(value, 'viewpointRequirement')) {
        normalized.viewpointRequirement = String(value.viewpointRequirement || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(value, 'additionalRequirement')) {
        normalized.additionalRequirement = String(value.additionalRequirement || '').trim();
    }
    return normalized;
}
