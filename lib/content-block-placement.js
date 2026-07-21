/**
 * Recover visual paragraph placement for IMG_GEN blocks emitted directly by
 * the main model. These blocks have no Independent LLM insertion map.
 */

import { parseImgGenBlocks } from './img-gen-parser.js';

const CONTENT_TAG_RE = /<(\/?)content\b[^>]*>/gi;
const PARAGRAPH_SEPARATOR_RE = /\r?\n\s*\r?\n+/;

/**
 * @param {string} source
 * @param {string} blockId
 * @param {{startTag?: string, endTag?: string}} [tags]
 * @returns {{placementScope: string, placementReason: string, afterParagraph: number, anchorText: string}|null}
 */
export function resolveImgGenContentPlacement(source, blockId, tags = {}) {
    const text = String(source || '');
    const block = parseImgGenBlocks(text, tags).blocks.find(
        candidate => String(candidate.blockId) === String(blockId),
    );
    if (!block) return null;

    const ranges = findContentRanges(text);
    const enclosing = ranges.find(range => (
        block.start >= range.contentStart && block.end <= range.contentEnd
    ));
    if (enclosing) {
        return makePlacement(
            text.slice(enclosing.contentStart, block.start),
            tags,
            'inside-content',
        );
    }

    // Some models close </content> one line too early and then emit IMG_GEN.
    // Keep the panel visually attached to the story when only whitespace lies
    // between the closing tag and the image block.
    const adjacent = ranges
        .filter(range => range.closeEnd <= block.start)
        .reverse()
        .find(range => !text.slice(range.closeEnd, block.start).trim());
    if (!adjacent) return null;
    return makePlacement(
        text.slice(adjacent.contentStart, adjacent.contentEnd),
        tags,
        'adjacent-after-content',
    );
}

function makePlacement(contentPrefix, tags, placementReason) {
    const paragraphs = getStoryParagraphs(contentPrefix, tags);
    return {
        placementScope: 'content',
        placementReason,
        afterParagraph: paragraphs.length,
        anchorText: toPlainText(paragraphs.at(-1) || ''),
    };
}

function findContentRanges(source) {
    const ranges = [];
    const stack = [];
    CONTENT_TAG_RE.lastIndex = 0;
    for (const match of source.matchAll(CONTENT_TAG_RE)) {
        if (!match[1]) {
            stack.push({
                openStart: match.index,
                contentStart: match.index + match[0].length,
            });
            continue;
        }
        const open = stack.pop();
        if (!open) continue;
        ranges.push({
            ...open,
            contentEnd: match.index,
            closeEnd: match.index + match[0].length,
        });
    }
    return ranges.sort((left, right) => left.openStart - right.openStart);
}

function getStoryParagraphs(source, tags) {
    const parsed = parseImgGenBlocks(source, tags);
    let cursor = 0;
    let story = '';
    for (const block of parsed.blocks) {
        story += source.slice(cursor, block.start);
        cursor = block.end;
    }
    story += source.slice(cursor);
    return story
        .split(PARAGRAPH_SEPARATOR_RE)
        .map(paragraph => paragraph.trim())
        .filter(Boolean);
}

function toPlainText(value) {
    return String(value || '')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, String.fromCharCode(39))
        .replace(/\s+/g, ' ')
        .trim();
}
