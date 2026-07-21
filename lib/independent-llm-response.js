/**
 * Parse Independent LLM output into the v45.1 insertion contract.
 *
 * Canonical input:
 * {
 *   "insertions": [
 *     { "after_paragraph": 1, "prompt": "stable diffusion tags" }
 *   ]
 * }
 */

import { parseImgGenBlocks } from './img-gen-parser.js';
import { parseStChatu8ImageResponse } from './st-chatu8-image-response.js';

export class IndependentLlmResponseError extends Error {
    constructor(message, code, details = {}) {
        super(message);
        this.name = 'IndependentLlmResponseError';
        this.code = code;
        this.details = details;
    }
}

/**
 * @param {string|object} rawContent
 * @param {{
 *   contract?: 'json-insertions'|'raw-prompt',
 *   allowPlainTextFallback?: boolean,
 *   startTag?: string,
 *   endTag?: string,
 *   responseDialect?: string,
 *   sourceText?: string,
 * }} [options]
 * @returns {{
 *   format: string,
 *   insertions: Array,
 *   warnings: Array,
 * }}
 */
export function parseIndependentLlmResponse(rawContent, options = {}) {
    const contract = options.contract || 'json-insertions';
    const allowPlainTextFallback = options.allowPlainTextFallback !== false;
    const content = normalizeRawContent(rawContent);

    if (!content) {
        throw new IndependentLlmResponseError(
            'LLM trả về nội dung rỗng',
            'IH46_LLM_EMPTY_RESPONSE',
        );
    }

    const expectsChatu8Images = options.responseDialect === 'st-chatu8-images';
    const chatu8 = parseStChatu8ImageResponse(content, {
        sourceText: options.sourceText,
    });
    if (chatu8.found) {
        if (chatu8.insertions.length === 0) {
            throw new IndependentLlmResponseError(
                'LLM trả về <images> nhưng không có <image>/<prompts> hợp lệ',
                'IH46_LLM_INVALID_CHATU8_IMAGES',
                { warnings: chatu8.warnings },
            );
        }
        return {
            format: 'st-chatu8-xml',
            insertions: chatu8.insertions,
            warnings: chatu8.warnings,
        };
    }
    if (expectsChatu8Images) {
        throw new IndependentLlmResponseError(
            'Preset st-chatu8 chưa trả về khối <images> hoàn chỉnh. Phản hồi có thể đã bị cắt; hãy tăng Max tokens hoặc giảm số ảnh.',
            'IH46_LLM_MISSING_CHATU8_IMAGES',
        );
    }

    if (contract === 'raw-prompt') {
        return createPlainPromptResult(content, 'raw-prompt', options, []);
    }

    const fenced = extractJsonFence(content);
    const jsonSource = fenced?.content || content;
    let parsed;
    try {
        parsed = JSON.parse(jsonSource);
    } catch (error) {
        if (allowPlainTextFallback && !looksLikeJson(jsonSource)) {
            return createPlainPromptResult(content, 'plain-text', options, [{
                code: 'PLAIN_TEXT_FALLBACK',
                message: 'API không trả JSON; đã dùng toàn bộ nội dung như một prompt duy nhất',
            }]);
        }
        throw new IndependentLlmResponseError(
            `Không thể đọc JSON insertions từ LLM: ${error.message}`,
            'IH46_LLM_INVALID_JSON',
        );
    }

    const sourceInsertions = normalizeInsertionContainer(parsed);
    if (sourceInsertions.length === 0) {
        throw new IndependentLlmResponseError(
            'LLM trả về mảng insertions rỗng',
            'IH46_LLM_EMPTY_INSERTIONS',
        );
    }

    const insertions = [];
    const invalid = [];
    for (let index = 0; index < sourceInsertions.length; index += 1) {
        const source = sourceInsertions[index];
        const afterParagraph = normalizeParagraphIndex(
            source?.after_paragraph ?? source?.afterParagraph,
        );
        const prompt = source?.prompt ?? source?.image_prompt ?? source?.content;

        if (afterParagraph === undefined || typeof prompt !== 'string' || !prompt.trim()) {
            invalid.push({
                index,
                reason: afterParagraph === undefined
                    ? 'after_paragraph phải là số nguyên không âm'
                    : 'prompt phải là chuỗi không rỗng',
            });
            continue;
        }

        const extracted = extractPrompts(prompt, options);
        if (extracted.length === 0) {
            invalid.push({ index, reason: 'prompt không chứa nội dung có thể tạo ảnh' });
            continue;
        }

        for (const item of extracted) {
            insertions.push({
                afterParagraph,
                prompt: item.prompt,
                negativePrompt: item.negativePrompt,
                overrides: item.overrides,
            });
        }
    }

    if (invalid.length > 0) {
        throw new IndependentLlmResponseError(
            'Một hoặc nhiều insertion từ LLM không hợp lệ',
            'IH46_LLM_INVALID_INSERTIONS',
            { invalid },
        );
    }

    return {
        format: fenced ? 'fenced-json' : 'json',
        insertions,
        warnings: [],
    };
}

function normalizeRawContent(rawContent) {
    if (typeof rawContent === 'string') return rawContent.trim();
    if (rawContent && typeof rawContent === 'object') return JSON.stringify(rawContent);
    return '';
}

function extractJsonFence(content) {
    const match = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (!match) return null;
    return { content: match[1].trim() };
}

function looksLikeJson(content) {
    const trimmed = content.trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function normalizeInsertionContainer(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.insertions)) return parsed.insertions;
    if (parsed && typeof parsed === 'object') {
        const prompt = parsed.prompt ?? parsed.image_prompt ?? parsed.content;
        if (typeof prompt === 'string') {
            return [{
                after_paragraph: parsed.after_paragraph ?? parsed.afterParagraph ?? 0,
                prompt,
            }];
        }
    }
    throw new IndependentLlmResponseError(
        'Định dạng LLM thiếu mảng insertions',
        'IH46_LLM_MISSING_INSERTIONS',
    );
}

function normalizeParagraphIndex(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0) return undefined;
    return number;
}

function createPlainPromptResult(content, format, options, warnings) {
    const extracted = extractPrompts(content, options);
    if (extracted.length === 0) {
        throw new IndependentLlmResponseError(
            'LLM không trả về prompt có thể tạo ảnh',
            'IH46_LLM_EMPTY_PROMPT',
        );
    }

    return {
        format,
        insertions: extracted.map(item => ({
            afterParagraph: null,
            prompt: item.prompt,
            negativePrompt: item.negativePrompt,
            overrides: item.overrides,
        })),
        warnings,
    };
}

function extractPrompts(content, options) {
    const parsed = parseImgGenBlocks(content, {
        startTag: options.startTag,
        endTag: options.endTag,
    });
    const usableBlocks = parsed.blocks.filter(block => block.valid && block.shouldGenerate);
    if (usableBlocks.length > 0) {
        return usableBlocks.map(block => ({
            // Preserve the engine-owned block body verbatim. The IMG_GEN
            // parser can still interpret optional legacy structure later when
            // the user explicitly asks to generate an image.
            prompt: block.content.trim(),
            negativePrompt: '',
            overrides: {},
        }));
    }

    const prompt = content.trim();
    if (!prompt) return [];
    return [{ prompt, negativePrompt: '', overrides: {} }];
}
