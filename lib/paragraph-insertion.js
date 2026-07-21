/**
 * Image Helper v46 — Deterministic paragraph IMG_GEN insertion.
 */

import { parseImgGenBlocks } from './img-gen-parser.js';

const DEFAULT_START_TAG = '[IMG_GEN]';
const DEFAULT_END_TAG = '[/IMG_GEN]';
const PARAGRAPH_SEPARATOR_RE = /\r?\n\s*\r?\n+/g;

export class ParagraphInsertionError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ParagraphInsertionError';
        this.code = 'IH46_INVALID_PARAGRAPH_INSERTION';
    }
}

/**
 * Insert one or more IMG_GEN blocks after numbered story paragraphs.
 *
 * Paragraph numbering matches IndependentPromptEngine.numberLatestParagraphs:
 * non-empty paragraphs separated by one or more blank lines, starting at 1.
 *
 * @param {string} source
 * @param {Array<object>} insertions
 * @param {{startTag?: string, endTag?: string}} [options]
 * @returns {{text: string, insertions: Array<object>}}
 */
export function insertImgGenParagraphs(source, insertions, options = {}) {
    if (typeof source !== 'string') {
        throw new ParagraphInsertionError('Story source must be a string');
    }
    if (!Array.isArray(insertions) || insertions.length === 0) {
        throw new ParagraphInsertionError('At least one paragraph insertion is required');
    }

    const startTag = normalizeTag(options.startTag, DEFAULT_START_TAG, 'startTag');
    const endTag = normalizeTag(options.endTag, DEFAULT_END_TAG, 'endTag');
    if (startTag === endTag) {
        throw new ParagraphInsertionError('IMG_GEN start and end tags must be different');
    }

    // Keep offsets into the original string instead of rebuilding paragraphs.
    // Other SillyTavern extensions may depend on byte-exact whitespace inside
    // fenced HTML, regex payloads, macros, or their own hidden blocks.
    const paragraphs = findParagraphSpans(source);
    if (paragraphs.length === 0) {
        throw new ParagraphInsertionError('Story source has no paragraphs');
    }

    const normalized = insertions.map((insertion, insertionIndex) => {
        const afterParagraph = Number(insertion?.afterParagraph);
        const prompt = String(insertion?.prompt || '').trim();
        if (
            !Number.isInteger(afterParagraph)
            || afterParagraph < 1
            || afterParagraph > paragraphs.length
        ) {
            throw new ParagraphInsertionError(
                `afterParagraph must be between 1 and ${paragraphs.length}`,
            );
        }
        if (!prompt) {
            throw new ParagraphInsertionError(`Insertion ${insertionIndex + 1} has an empty prompt`);
        }
        return {
            ...insertion,
            afterParagraph,
            prompt,
            insertionIndex,
        };
    });

    const grouped = new Map();
    for (const insertion of normalized) {
        const list = grouped.get(insertion.afterParagraph) || [];
        list.push(insertion);
        grouped.set(insertion.afterParagraph, list);
    }

    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const outputParts = [];
    const insertedOffsets = [];
    let outputLength = 0;
    let sourceCursor = 0;
    const appendPart = (part) => {
        outputParts.push(part);
        outputLength += part.length;
    };

    paragraphs.forEach((paragraph, paragraphIndex) => {
        const afterParagraph = paragraphIndex + 1;
        const pending = grouped.get(afterParagraph) || [];
        if (pending.length === 0) return;

        appendPart(source.slice(sourceCursor, paragraph.end));
        sourceCursor = paragraph.end;
        for (const insertion of pending) {
            appendPart(`${newline}${newline}`);
            const block = `${startTag}${newline}${formatInsertionContent(insertion, newline)}${newline}${endTag}`;
            const start = outputLength;
            appendPart(block);
            insertedOffsets.push({
                insertion,
                start,
            });
        }
    });
    appendPart(source.slice(sourceCursor));

    const text = outputParts.join('');
    const parsed = parseImgGenBlocks(text, { startTag, endTag });
    const blocksByStart = new Map(parsed.blocks.map(block => [block.start, block]));
    const boundInsertions = insertedOffsets.map(({ insertion, start }) => {
        const block = blocksByStart.get(start);
        if (!block) {
            throw new ParagraphInsertionError(
                `Could not bind insertion ${insertion.insertionIndex + 1} to an IMG_GEN block`,
            );
        }
        return {
            ...insertion,
            blockId: block.blockId,
            blockIndex: block.index,
        };
    });

    return {
        text,
        insertions: boundInsertions,
    };
}

function findParagraphSpans(source) {
    const spans = [];
    let cursor = 0;
    PARAGRAPH_SEPARATOR_RE.lastIndex = 0;
    for (const match of source.matchAll(PARAGRAPH_SEPARATOR_RE)) {
        const end = match.index;
        if (source.slice(cursor, end).trim()) spans.push({ start: cursor, end });
        cursor = end + match[0].length;
    }
    if (source.slice(cursor).trim()) spans.push({ start: cursor, end: source.length });
    return spans;
}

function formatInsertionContent(insertion, newline = '\n') {
    const overrideLines = Object.entries(insertion.overrides || {})
        .filter(([, value]) => value !== undefined && value !== null && String(value).trim())
        .map(([key, value]) => `${key}=${String(value).trim()}`);
    const negativePrompt = String(insertion.negativePrompt || '').trim();
    const promptLine = negativePrompt
        ? `negative="${escapeQuotedValue(negativePrompt)}", positive=${insertion.prompt}`
        : insertion.prompt;
    return [...overrideLines, promptLine].join(newline);
}

function escapeQuotedValue(value) {
    return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function normalizeTag(value, fallback, name) {
    const tag = typeof value === 'string' && value.trim() ? value.trim() : fallback;
    if (tag.includes('\n') || tag.includes('\r')) {
        throw new ParagraphInsertionError(`${name} must be a single-line tag`);
    }
    return tag;
}
