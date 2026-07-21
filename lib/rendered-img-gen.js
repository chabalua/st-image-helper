const DEFAULT_START_TAG = '[IMG_GEN]';
const DEFAULT_END_TAG = '[/IMG_GEN]';

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findRenderedImgGenRanges(text, startTag = DEFAULT_START_TAG, endTag = DEFAULT_END_TAG) {
    const regex = new RegExp(`${escapeRegExp(startTag)}[\\s\\S]*?${escapeRegExp(endTag)}`, 'gi');
    return [...String(text || '').matchAll(regex)].map(match => ({
        start: match.index,
        end: match.index + match[0].length,
    }));
}

export function stripRenderedImgGenBlocks(text, startTag = DEFAULT_START_TAG, endTag = DEFAULT_END_TAG) {
    const ranges = findRenderedImgGenRanges(text, startTag, endTag);
    let output = String(text || '');
    for (const range of ranges.reverse()) {
        output = `${output.slice(0, range.start)}${output.slice(range.end)}`;
    }
    return output.replace(/\n{3,}/g, '\n\n');
}

/**
 * Remove complete IMG_GEN blocks from rendered message DOM only. The source
 * message remains untouched, so parsing, editing and generation bindings keep
 * using the original raw block.
 */
export function suppressRenderedImgGenBlocks(container, startTag = DEFAULT_START_TAG, endTag = DEFAULT_END_TAG) {
    if (!container?.ownerDocument?.createTreeWalker) return 0;
    const doc = container.ownerDocument;
    const nodeFilter = doc.defaultView?.NodeFilter || globalThis.NodeFilter;
    if (!nodeFilter) return 0;

    const walker = doc.createTreeWalker(container, nodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (!parent) return nodeFilter.FILTER_REJECT;
            if (parent.closest('.ih46-paragraph-image-anchor, .ih46-inline-panel, script, style, textarea')) {
                return nodeFilter.FILTER_REJECT;
            }
            return nodeFilter.FILTER_ACCEPT;
        },
    });
    const textNodes = [];
    let combined = '';
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const start = combined.length;
        combined += node.nodeValue || '';
        textNodes.push({ node, start, end: combined.length });
    }

    const ranges = findRenderedImgGenRanges(combined, startTag, endTag);
    for (const item of ranges.slice().reverse()) {
        const startEntry = textNodes.find(entry => item.start >= entry.start && item.start <= entry.end);
        const endEntry = textNodes.find(entry => item.end >= entry.start && item.end <= entry.end);
        if (!startEntry || !endEntry) continue;
        const range = doc.createRange();
        range.setStart(startEntry.node, Math.max(0, item.start - startEntry.start));
        range.setEnd(endEntry.node, Math.max(0, item.end - endEntry.start));
        range.deleteContents();
    }

    for (const element of [...container.querySelectorAll('p')].reverse()) {
        if (element.classList.contains('mes_text') || element.closest('.ih46-paragraph-image-anchor')) continue;
        if (element.children.length === 0 && !(element.textContent || '').trim()) element.remove();
    }
    if (ranges.length > 0) container.setAttribute('data-ih46-hidden-prompt-blocks', String(ranges.length));
    return ranges.length;
}
