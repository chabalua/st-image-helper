/**
 * Exact, offset-based IMG_GEN block mutations.
 *
 * The block body is intentionally opaque: Image Helper owns only the wrapper
 * tags. Engine prompts may emit natural language, tags, or their own optional
 * positive/negative structure.
 */

import { parseImgGenBlocks } from './img-gen-parser.js';

export class PromptBlockMutationError extends Error {
    constructor(message, code = 'IH46_PROMPT_BLOCK_MUTATION_FAILED') {
        super(message);
        this.name = 'PromptBlockMutationError';
        this.code = code;
    }
}

export function findImgGenBlock(source, blockId, options = {}) {
    const parsed = parseImgGenBlocks(String(source || ''), options);
    return parsed.blocks.find(block => String(block.blockId) === String(blockId)) || null;
}

export function replaceImgGenBlockPrompt(source, blockId, rawPrompt, options = {}) {
    const text = String(source || '');
    const prompt = normalizeRawPrompt(rawPrompt, options);
    const block = findRequiredBlock(text, blockId, options);
    const nextText = [
        text.slice(0, block.contentStart),
        `\n${prompt}\n`,
        text.slice(block.contentEnd),
    ].join('');
    const nextBlock = parseImgGenBlocks(nextText, options).blocks.find(
        candidate => candidate.start === block.start,
    );
    if (!nextBlock) {
        throw new PromptBlockMutationError(
            'Không thể xác nhận IMG_GEN block sau khi sửa',
            'IH46_PROMPT_BLOCK_REPARSE_FAILED',
        );
    }
    return {
        text: nextText,
        previousBlock: block,
        block: nextBlock,
    };
}

export function removeImgGenBlock(source, blockId, options = {}) {
    const text = String(source || '');
    const block = findRequiredBlock(text, blockId, options);
    const before = text.slice(0, block.start);
    const after = text.slice(block.end);
    return {
        text: joinStoryAroundRemovedBlock(before, after),
        block,
    };
}

/**
 * Remove every complete IMG_GEN wrapper without rewriting any byte outside
 * the parsed block ranges. This is used by prompt regeneration so embedded
 * HTML/custom extension blocks keep their exact source representation.
 *
 * Incomplete blocks fail closed because their parser range extends to the end
 * of the message and could otherwise consume unrelated closing tags/content.
 */
export function removeAllImgGenBlocks(source, options = {}) {
    const text = String(source || '');
    const parsed = parseImgGenBlocks(text, options);
    if (parsed.pendingBlock) {
        throw new PromptBlockMutationError(
            'IMG_GEN block chưa có thẻ đóng; hãy sửa block lỗi trước khi tạo lại prompt.',
            'IH46_PROMPT_BLOCK_INCOMPLETE',
        );
    }
    if (parsed.blocks.length === 0) {
        return { text, blocks: [] };
    }

    let cursor = 0;
    const slices = [];
    for (const block of parsed.blocks) {
        slices.push(text.slice(cursor, block.start));
        cursor = block.end;
    }
    slices.push(text.slice(cursor));
    return {
        text: slices.join(''),
        blocks: parsed.blocks,
    };
}

function findRequiredBlock(source, blockId, options) {
    const block = findImgGenBlock(source, blockId, options);
    if (block) return block;
    throw new PromptBlockMutationError(
        `Không tìm thấy IMG_GEN block ${String(blockId)}`,
        'IH46_PROMPT_BLOCK_NOT_FOUND',
    );
}

function normalizeRawPrompt(value, options) {
    const prompt = String(value || '').trim();
    if (!prompt) {
        throw new PromptBlockMutationError(
            'Prompt không được để trống',
            'IH46_PROMPT_BLOCK_EMPTY',
        );
    }
    const startTag = String(options.startTag || '[IMG_GEN]');
    const endTag = String(options.endTag || '[/IMG_GEN]');
    if (prompt.includes(startTag) || prompt.includes(endTag)) {
        throw new PromptBlockMutationError(
            'Nội dung prompt không được chứa thẻ IMG_GEN lồng nhau',
            'IH46_PROMPT_BLOCK_NESTED_TAG',
        );
    }
    return prompt;
}

function joinStoryAroundRemovedBlock(before, after) {
    const left = before.replace(/[ \t\r\n]+$/, '');
    const right = after.replace(/^[ \t\r\n]+/, '');
    if (left && right) return `${left}\n\n${right}`;
    return left || right;
}
