/**
 * Narrative paragraph selection shared by prompt numbering and insertion.
 * Tavern Helper may append large status/HTML payloads after <content>; those
 * payloads are not story paragraphs and must never receive IMG_GEN blocks.
 */

const CONTENT_TAG_RE = /<(\/?)content\b[^>]*>/gi;
const PARAGRAPH_SEPARATOR_RE = /\r?\n\s*\r?\n+/g;

/**
 * @param {string} source
 * @returns {Array<{start: number, end: number, text: string}>}
 */
export function findStoryParagraphSpans(source) {
    const text = String(source || '');
    const range = findLastCompleteContentRange(text) || {
        start: 0,
        end: text.length,
    };
    const spans = [];
    let cursor = range.start;
    PARAGRAPH_SEPARATOR_RE.lastIndex = 0;
    const scoped = text.slice(range.start, range.end);
    for (const match of scoped.matchAll(PARAGRAPH_SEPARATOR_RE)) {
        const end = range.start + match.index;
        pushNonEmptySpan(spans, text, cursor, end);
        cursor = end + match[0].length;
    }
    pushNonEmptySpan(spans, text, cursor, range.end);
    return spans;
}

/**
 * Keep valid model-selected anchors, but recover when a multi-image response
 * collapses every image onto the final paragraph. This is a common st-chatu8
 * fallback when its <regex> anchors all repeat the closing sentence.
 *
 * @param {Array<object>} insertions
 * @param {number} paragraphCount
 * @returns {Array<object>}
 */
export function distributeCollapsedTrailingInsertions(insertions, paragraphCount) {
    const source = Array.isArray(insertions) ? insertions : [];
    if (source.length < 2 || paragraphCount < 2) return source;
    const collapsedAtEnd = source.every(
        insertion => Number(insertion?.afterParagraph) === paragraphCount,
    );
    if (!collapsedAtEnd) return source;

    return source.map((insertion, index) => ({
        ...insertion,
        afterParagraph: Math.max(
            1,
            Math.min(
                paragraphCount - 1,
                Math.round(((index + 1) * paragraphCount) / (source.length + 1)),
            ),
        ),
        placementFallback: 'distributed-from-trailing-collapse',
    }));
}

function findLastCompleteContentRange(source) {
    const stack = [];
    const ranges = [];
    CONTENT_TAG_RE.lastIndex = 0;
    for (const match of source.matchAll(CONTENT_TAG_RE)) {
        if (!match[1]) {
            stack.push(match.index + match[0].length);
            continue;
        }
        const start = stack.pop();
        if (start === undefined) continue;
        ranges.push({ start, end: match.index });
    }
    return ranges.at(-1) || null;
}

function pushNonEmptySpan(spans, source, start, end) {
    const raw = source.slice(start, end);
    if (!raw.trim()) return;
    spans.push({ start, end, text: raw.trim() });
}
