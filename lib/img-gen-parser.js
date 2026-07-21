/**
 * Image Helper v46 — [IMG_GEN] parser
 *
 * Compatible with v45.1 blocks:
 *   [IMG_GEN]
 *   prompt tags
 *   [/IMG_GEN]
 *
 * v45.1 may also persist [no_gen], [scheduled], and generated image URLs
 * inside the block. The parser separates those values from the source prompt
 * without mutating the original message or its offsets.
 */

const DEFAULT_START_TAG = '[IMG_GEN]';
const DEFAULT_END_TAG = '[/IMG_GEN]';
const NO_GEN_FLAG = '[no_gen]';
const SCHEDULED_FLAG = '[scheduled]';

const MEDIA_URL_RE = /(?:https?:\/\/|\/|output\/)[^\s"'<>[\]]+?\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>[\]]*)?/gi;
const MEDIA_LINE_RE = /^\s*((?:https?:\/\/|\/|output\/)[^\r\n]+?\.(?:png|jpe?g|webp|gif)(?:\?[^\r\n]*)?)\s*$/gim;
const STRUCTURED_PROMPT_RE = /^negative\s*=\s*"((?:\\.|[^"\\])*)"\s*,?\s*positive\s*=\s*([\s\S]+)$/i;
const OVERRIDE_LINE_RE = /^\s*(seed|width|height|steps|cfg(?:_scale)?|sampler(?:_name)?|scheduler|workflow|profile)\s*[:=]\s*(.+?)\s*,?\s*$/i;

const NUMERIC_OVERRIDES = Object.freeze({
    seed: { key: 'seed', integer: true, min: -1, max: 4294967295 },
    width: { key: 'width', integer: true, min: 64, max: 4096 },
    height: { key: 'height', integer: true, min: 64, max: 4096 },
    steps: { key: 'steps', integer: true, min: 1, max: 200 },
    cfg: { key: 'cfg', integer: false, min: 0, max: 100 },
    cfg_scale: { key: 'cfg', integer: false, min: 0, max: 100 },
});

const STRING_OVERRIDES = Object.freeze({
    sampler: 'sampler',
    sampler_name: 'sampler',
    scheduler: 'scheduler',
    workflow: 'workflow',
    profile: 'profile',
});

/**
 * Parse all complete image blocks while retaining exact source offsets.
 *
 * @param {string} source
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {object}
 */
export function parseImgGenBlocks(source, options = {}) {
    if (typeof source !== 'string') {
        throw new TypeError('IMG_GEN source must be a string');
    }

    const startTag = normalizeTag(options.startTag, DEFAULT_START_TAG, 'startTag');
    const endTag = normalizeTag(options.endTag, DEFAULT_END_TAG, 'endTag');
    if (startTag === endTag) {
        throw new TypeError('IMG_GEN startTag and endTag must be different');
    }

    const blocks = [];
    const diagnostics = [];
    const hashOccurrences = new Map();
    let pendingBlock = null;
    let cursor = 0;

    while (cursor < source.length) {
        const open = source.indexOf(startTag, cursor);
        const strayClose = source.indexOf(endTag, cursor);

        if (strayClose !== -1 && (open === -1 || strayClose < open)) {
            diagnostics.push({
                code: 'UNEXPECTED_CLOSE_TAG',
                message: `Found ${endTag} without a matching ${startTag}`,
                start: strayClose,
                end: strayClose + endTag.length,
            });
            cursor = strayClose + endTag.length;
            continue;
        }

        if (open === -1) break;

        const contentStart = open + startTag.length;
        const close = source.indexOf(endTag, contentStart);
        const nestedOpen = source.indexOf(startTag, contentStart);

        // Match the innermost complete block, mirroring the guarded v45.1
        // regex that refuses to consume another opening tag as prompt text.
        if (nestedOpen !== -1 && (close === -1 || nestedOpen < close)) {
            diagnostics.push({
                code: 'NESTED_OPEN_TAG',
                message: `Found another ${startTag} before the current block closed`,
                start: open,
                end: nestedOpen + startTag.length,
            });
            cursor = nestedOpen;
            continue;
        }

        if (close === -1) {
            pendingBlock = {
                index: blocks.length,
                start: open,
                end: source.length,
                contentStart,
                raw: source.slice(open),
                content: source.slice(contentStart),
            };
            break;
        }

        const end = close + endTag.length;
        const content = source.slice(contentStart, close);
        const parsed = parseImgGenBlockContent(content);
        const hash = stableHash(JSON.stringify({
            prompt: parsed.prompt,
            negativePrompt: parsed.negativePrompt,
            overrides: parsed.overrides,
        }));
        const occurrence = hashOccurrences.get(hash) || 0;
        hashOccurrences.set(hash, occurrence + 1);

        const block = {
            index: blocks.length,
            blockId: `img_${hash}_${occurrence}`,
            start: open,
            end,
            contentStart,
            contentEnd: close,
            raw: source.slice(open, end),
            content,
            ...parsed,
        };
        blocks.push(block);

        for (const error of parsed.errors) {
            diagnostics.push({
                ...error,
                start: open,
                end,
                blockIndex: block.index,
                blockId: block.blockId,
            });
        }
        cursor = end;
    }

    const ranges = [
        ...blocks.map(block => ({
            type: 'image',
            start: block.start,
            end: block.end,
            block,
        })),
        ...(pendingBlock ? [{
            type: 'pending-image',
            start: pendingBlock.start,
            end: pendingBlock.end,
            block: pendingBlock,
        }] : []),
    ].sort((left, right) => left.start - right.start);

    const parts = [];
    let partCursor = 0;
    for (const range of ranges) {
        if (range.start > partCursor) {
            parts.push({
                type: 'text',
                start: partCursor,
                end: range.start,
                value: source.slice(partCursor, range.start),
            });
        }
        parts.push(range);
        partCursor = range.end;
    }
    if (partCursor < source.length || (source.length === 0 && parts.length === 0)) {
        parts.push({
            type: 'text',
            start: partCursor,
            end: source.length,
            value: source.slice(partCursor),
        });
    }

    return {
        blocks,
        pendingBlock,
        diagnostics,
        parts,
        storySegments: parts
            .filter(part => part.type === 'text')
            .map(({ start, end, value }) => ({ start, end, value })),
        stream: {
            state: pendingBlock ? 'inside-block' : 'text',
            completedBlockCount: blocks.length,
            partialTag: findPartialTag(source, pendingBlock ? endTag : startTag),
        },
        tags: { startTag, endTag },
    };
}

/**
 * Parse v45.1 flags/media plus optional v46 per-block parameter directives.
 *
 * @param {string} content
 * @returns {object}
 */
export function parseImgGenBlockContent(content) {
    if (typeof content !== 'string') {
        throw new TypeError('IMG_GEN block content must be a string');
    }

    const preventAuto = content.toLowerCase().includes(NO_GEN_FLAG);
    const isScheduled = content.toLowerCase().includes(SCHEDULED_FLAG);
    const mediaLines = [...content.matchAll(MEDIA_LINE_RE)].map(match => match[1].trim());
    let cleaned = content
        .replace(/\[no_gen\]/gi, '')
        .replace(/\[scheduled\]/gi, '')
        .replace(MEDIA_LINE_RE, '')
        .trim();
    const inlineImages = [...cleaned.matchAll(MEDIA_URL_RE)].map(match => match[0]);
    const uniqueImages = [...new Set([...mediaLines, ...inlineImages])];
    cleaned = cleaned
        .replace(MEDIA_URL_RE, '')
        .trim();

    const overrides = {};
    const errors = [];
    const promptLines = [];
    for (const line of cleaned.split(/\r?\n/)) {
        const directive = OVERRIDE_LINE_RE.exec(line);
        if (!directive) {
            promptLines.push(line);
            continue;
        }

        const rawKey = directive[1].toLowerCase();
        const rawValue = unquote(directive[2].trim());
        const numeric = NUMERIC_OVERRIDES[rawKey];
        if (numeric) {
            const value = Number(rawValue);
            const valid = Number.isFinite(value)
                && (!numeric.integer || Number.isInteger(value))
                && value >= numeric.min
                && value <= numeric.max;
            if (!valid) {
                errors.push({
                    code: 'INVALID_OVERRIDE',
                    message: `Invalid ${rawKey} override: ${rawValue}`,
                });
            } else {
                overrides[numeric.key] = value;
            }
            continue;
        }

        const mappedKey = STRING_OVERRIDES[rawKey];
        if (!rawValue) {
            errors.push({
                code: 'INVALID_OVERRIDE',
                message: `Invalid ${rawKey} override: value is empty`,
            });
        } else {
            overrides[mappedKey] = rawValue;
        }
    }
    cleaned = promptLines.join('\n').trim();

    let prompt = cleaned;
    let negativePrompt = '';
    const structured = STRUCTURED_PROMPT_RE.exec(cleaned);
    if (structured) {
        negativePrompt = decodeQuotedValue(structured[1]).trim();
        prompt = structured[2].trim();
    }

    prompt = prompt.replace(/^[,\s]+|[,\s]+$/g, '').trim();
    if (!prompt) {
        errors.push({
            code: 'EMPTY_PROMPT',
            message: 'IMG_GEN block does not contain a usable prompt',
        });
    }

    const valid = errors.length === 0;
    return {
        prompt,
        negativePrompt,
        images: uniqueImages,
        preventAuto,
        isScheduled,
        overrides,
        valid,
        errors,
        shouldGenerate: valid && !preventAuto && uniqueImages.length === 0,
    };
}

function normalizeTag(value, fallback, name) {
    const tag = value === undefined ? fallback : String(value);
    if (!tag) throw new TypeError(`IMG_GEN ${name} must not be empty`);
    return tag;
}

function findPartialTag(value, tag) {
    const maxLength = Math.min(value.length, tag.length - 1);
    for (let length = maxLength; length > 0; length -= 1) {
        const suffix = value.slice(-length);
        if (tag.startsWith(suffix)) return suffix;
    }
    return null;
}

function unquote(value) {
    if (value.length >= 2) {
        const first = value[0];
        const last = value[value.length - 1];
        if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
            return decodeQuotedValue(value.slice(1, -1));
        }
    }
    return value;
}

function decodeQuotedValue(value) {
    return value.replace(/\\(["'\\])/g, '$1');
}

function stableHash(value) {
    let hash = 0x811c9dc5;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}

export const IMG_GEN_DEFAULT_TAGS = Object.freeze({
    startTag: DEFAULT_START_TAG,
    endTag: DEFAULT_END_TAG,
});
