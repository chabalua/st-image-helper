/**
 * Image Helper v46 — Hide raw [IMG_GEN] source text in the rendered chat DOM.
 *
 * Chat storage still keeps the full tags (needed for retry/edit/ownership).
 * Only the visible HTML is masked so the inline panel is the sole UI owner.
 */

const DEFAULT_START_TAG = '[IMG_GEN]';
const DEFAULT_END_TAG = '[/IMG_GEN]';
export const IMG_GEN_HIDDEN_CLASS = 'ih46-img-gen-hidden';
export const IMG_GEN_HIDDEN_ATTR = 'data-ih46-img-gen-hidden';

/**
 * Mask every complete IMG_GEN block inside a rendered message container.
 *
 * @param {Element|null|undefined} container - Usually `.mes_text`
 * @param {{ startTag?: string, endTag?: string }} [options]
 * @returns {{ hiddenRanges: number, hiddenNodes: number }}
 */
export function hideImgGenBlocksInContainer(container, options = {}) {
    if (!container || typeof container.querySelectorAll !== 'function') {
        return { hiddenRanges: 0, hiddenNodes: 0 };
    }

    const startTag = String(options.startTag || DEFAULT_START_TAG);
    const endTag = String(options.endTag || DEFAULT_END_TAG);
    if (!startTag || !endTag || startTag === endTag) {
        return { hiddenRanges: 0, hiddenNodes: 0 };
    }

    // Re-apply from a clean state so re-renders and remounts do not nest wrappers.
    unwrapPreviousMasks(container);

    const pieces = collectTextPieces(container);
    if (pieces.length === 0) return { hiddenRanges: 0, hiddenNodes: 0 };

    const fullText = pieces.map(piece => piece.text).join('');
    const ranges = findCompleteBlockRanges(fullText, startTag, endTag);
    if (ranges.length === 0) return { hiddenRanges: 0, hiddenNodes: 0 };

    let hiddenNodes = 0;
    for (const range of ranges) {
        hiddenNodes += hideTextRange(pieces, range.start, range.end);
    }

    return { hiddenRanges: ranges.length, hiddenNodes };
}

/**
 * Find complete start/end tag ranges in plain text.
 *
 * @param {string} source
 * @param {string} startTag
 * @param {string} endTag
 * @returns {Array<{start: number, end: number}>}
 */
export function findCompleteBlockRanges(source, startTag = DEFAULT_START_TAG, endTag = DEFAULT_END_TAG) {
    if (typeof source !== 'string' || !source) return [];

    const ranges = [];
    let cursor = 0;
    while (cursor < source.length) {
        const open = source.indexOf(startTag, cursor);
        if (open === -1) break;

        const contentStart = open + startTag.length;
        const close = source.indexOf(endTag, contentStart);
        const nestedOpen = source.indexOf(startTag, contentStart);

        // Skip nested open tags the same way the parser does.
        if (nestedOpen !== -1 && (close === -1 || nestedOpen < close)) {
            cursor = nestedOpen;
            continue;
        }
        if (close === -1) break;

        ranges.push({
            start: open,
            end: close + endTag.length,
        });
        cursor = close + endTag.length;
    }
    return ranges;
}

/**
 * @param {Element} container
 */
function unwrapPreviousMasks(container) {
    for (const node of [...container.querySelectorAll(`.${IMG_GEN_HIDDEN_CLASS}`)]) {
        const parent = node.parentNode;
        if (!parent) continue;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
    }
}

/**
 * @param {Element} container
 * @returns {Array<{node: Text, text: string, start: number, end: number}>}
 */
function collectTextPieces(container) {
    const pieces = [];
    if (typeof document === 'undefined' || typeof document.createTreeWalker !== 'function') {
        return pieces;
    }

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.closest('.ih46-paragraph-image-anchor, .ih46-gen-panel, .ih46-create-prompt-button')) {
                return NodeFilter.FILTER_REJECT;
            }
            // Skip non-visible helper nodes.
            if (parent.closest('script, style, textarea')) {
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    });

    let offset = 0;
    let current = walker.nextNode();
    while (current) {
        const text = current.nodeValue || '';
        pieces.push({
            node: current,
            text,
            start: offset,
            end: offset + text.length,
        });
        offset += text.length;
        current = walker.nextNode();
    }
    return pieces;
}

/**
 * Hide [start, end) in the collected text pieces by wrapping matched slices.
 *
 * @param {Array<{node: Text, text: string, start: number, end: number}>} pieces
 * @param {number} rangeStart
 * @param {number} rangeEnd
 * @returns {number}
 */
function hideTextRange(pieces, rangeStart, rangeEnd) {
    let hidden = 0;
    for (const piece of pieces) {
        if (piece.end <= rangeStart || piece.start >= rangeEnd) continue;
        const localStart = Math.max(0, rangeStart - piece.start);
        const localEnd = Math.min(piece.text.length, rangeEnd - piece.start);
        if (localEnd <= localStart) continue;
        if (wrapTextSlice(piece.node, localStart, localEnd)) hidden += 1;
    }
    return hidden;
}

/**
 * @param {Text} textNode
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function wrapTextSlice(textNode, start, end) {
    if (!textNode || !textNode.parentNode) return false;
    const value = textNode.nodeValue || '';
    if (start < 0 || end > value.length || end <= start) return false;

    let target = textNode;
    if (start > 0) {
        target = textNode.splitText(start);
    }
    if (end - start < target.nodeValue.length) {
        target.splitText(end - start);
    }

    // Already masked?
    if (target.parentElement?.classList?.contains(IMG_GEN_HIDDEN_CLASS)) {
        return false;
    }

    const wrapper = document.createElement('span');
    wrapper.className = `${IMG_GEN_HIDDEN_CLASS} ih46-hidden`;
    wrapper.setAttribute(IMG_GEN_HIDDEN_ATTR, 'true');
    wrapper.setAttribute('aria-hidden', 'true');
    target.parentNode.insertBefore(wrapper, target);
    wrapper.appendChild(target);
    return true;
}
