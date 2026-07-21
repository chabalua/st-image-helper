import { mountInlinePanel } from '../inline-panel.js';
import * as eventBus from '../../lib/events.js';
import { EVENTS, GEN_STATE } from '../../lib/constants.js';
import {
    createGenerationEventPayload,
    createGenerationJobId,
    targetsCurrentGeneration,
} from '../../lib/generation-events.js';
import {
    captureMessageOwnership,
    serializeMessageOwnership,
} from '../../lib/message-ownership.js';
import {
    getGenerationBindingId,
    getGenerationBindings,
} from '../../lib/chat-image-bindings.js';
import { getGenerationImageUrls } from '../../lib/media-repository.js';
import { suppressRenderedImgGenBlocks } from '../../lib/rendered-img-gen.js';
import { resolveImgGenContentPlacement } from '../../lib/content-block-placement.js';

let _context = null;
let _panels = new Map();
let _actions = {};
const LEGACY_IMG_GEN_PANEL_MARKERS = [
    'imgpb-details-container',
    'imgpb-main-image',
    'ST_IMG_CACHE_v1:',
];

export function setupMessageObserver(context, actions = {}) {
    _context = context;
    _actions = actions;

    eventBus.on(EVENTS.GENERATION_START, (data) => {
        if (!isCurrentChatPayload(data)) return;
        ensurePanelMounted(data.mesId, data);
        updatePanelState(data, GEN_STATE.GENERATING, {
            count: 0,
            totalCount: 1,
            percent: 0,
            stage: 'preparing',
        });
    });

    eventBus.on(EVENTS.GENERATION_PROGRESS, (data) => {
        if (!isCurrentChatPayload(data)) return;
        updatePanelState(data, data.stage === 'downloading' || data.stage === 'persisting'
            ? GEN_STATE.DOWNLOADING
            : GEN_STATE.GENERATING, {
            count: data.count,
            totalCount: data.totalCount,
            percent: data.percent,
            stage: data.stage,
            node: data.node,
            nodeType: data.nodeType,
        });
    });

    eventBus.on(EVENTS.GENERATION_COMPLETE, (data) => {
        if (!isCurrentChatPayload(data)) return;
        ensurePanelMounted(data.mesId, data);
        updatePanelState(data, GEN_STATE.READY, { images: data.images });
    });

    eventBus.on(EVENTS.GENERATION_ERROR, (data) => {
        if (!isCurrentChatPayload(data)) return;
        ensurePanelMounted(data.mesId, data);
        updatePanelState(data, GEN_STATE.ERROR);
    });

    eventBus.on(EVENTS.GENERATION_STATE_CHANGED, (data) => {
        if (!isCurrentChatPayload(data)) return;
        ensurePanelMounted(data.mesId, data);
        updatePanelState(data, data.state);
    });

    const observer = new MutationObserver((mutations) => {
        const affectedMessages = new Set();
        const collectMessage = node => {
            const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
            const messageEl = element?.classList?.contains('mes')
                ? element
                : element?.closest?.('.mes');
            if (messageEl) affectedMessages.add(messageEl);
            for (const nested of element?.querySelectorAll?.('.mes') || []) {
                affectedMessages.add(nested);
            }
        };
        for (const mutation of mutations) {
            collectMessage(mutation.target);
            for (const node of mutation.addedNodes) {
                collectMessage(node);
            }
        }
        for (const messageEl of affectedMessages) {
            mountMessagePromptButton(messageEl, messageEl.getAttribute('mesid'));
            mountStoredBindings(messageEl, messageEl.getAttribute('mesid'));
        }
    });

    const chatEl = document.getElementById('chat');
    if (chatEl) {
        observer.observe(chatEl, { childList: true, characterData: true, subtree: true });
        for (const messageEl of chatEl.querySelectorAll('.mes')) {
            mountMessagePromptButton(messageEl, messageEl.getAttribute('mesid'));
            mountStoredBindings(messageEl, messageEl.getAttribute('mesid'));
        }
    }

    return {
        disconnect: () => {
            observer.disconnect();
            cleanupPanels();
        },
    };
}

export function cleanupPanels() {
    for (const entry of _panels.values()) {
        entry.panel?.destroy?.();
        const removable = entry.anchor || entry.panel?.element;
        if (removable?.parentNode) removable.parentNode.removeChild(removable);
    }
    _panels.clear();
    for (const button of document.querySelectorAll('.ih46-create-prompt-button')) {
        button.remove();
    }
}

export function refreshMessagePanels(mesId) {
    const normalized = String(mesId);
    for (const [key, entry] of _panels) {
        if (entry.mesId !== normalized) continue;
        entry.panel?.destroy?.();
        const removable = entry.anchor || entry.panel?.element;
        if (removable?.parentNode) removable.parentNode.removeChild(removable);
        _panels.delete(key);
    }
    const messageEl = document.querySelector(`.mes[mesid="${normalized}"]`);
    if (!messageEl) return;
    mountMessagePromptButton(messageEl, normalized);
    mountStoredBindings(messageEl, normalized);
}

function mountMessagePromptButton(messageEl, mesId) {
    if (!messageEl || mesId === null || mesId === undefined) return;
    const message = _context?.chat?.[String(mesId)];
    if (!message || message.is_user || message.is_system) return;
    if (messageEl.querySelector('.ih46-create-prompt-button')) return;
    const actions = messageEl.querySelector('.extraMesButtons')
        || messageEl.querySelector('.mes_buttons');
    if (!actions || typeof _actions.onCreatePrompt !== 'function') return;

    const button = document.createElement('div');
    button.className = 'mes_button ih46-create-prompt-button fa-solid fa-image';
    button.title = 'Tạo prompt ảnh';
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.setAttribute('aria-label', 'Tạo prompt ảnh');
    const invoke = async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (button.dataset.ih46Busy === 'true') {
            _actions.onCancelPrompt?.(String(mesId));
            return;
        }
        button.dataset.ih46Busy = 'true';
        button.classList.add('fa-spin', 'opacity50p');
        button.title = 'Bấm lần nữa để hủy tạo prompt';
        button.setAttribute('aria-disabled', 'true');
        try {
            await _actions.onCreatePrompt(String(mesId));
        } finally {
            button.dataset.ih46Busy = 'false';
            button.classList.remove('fa-spin', 'opacity50p');
            button.title = 'Tạo prompt ảnh';
            button.removeAttribute('aria-disabled');
        }
    };
    button.addEventListener('click', invoke);
    button.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') void invoke(event);
    });
    actions.prepend(button);
}

function mountStoredBindings(messageEl, mesId) {
    if (!messageEl || mesId === null || mesId === undefined) return;
    const message = _context?.chat?.[String(mesId)];
    const bindings = getGenerationBindings(message);
    if (bindings.length > 0) {
        suppressLegacyImgGenPanels(messageEl);
        suppressMessagePromptBlocks(messageEl);
    }
    for (const generation of bindings) {
        mountPanelForBinding(messageEl, mesId, resolveGenerationPlacement(mesId, generation));
    }
}

function ensurePanelMounted(mesId, generation = {}) {
    const messageEl = document.querySelector(`.mes[mesid="${String(mesId)}"]`);
    return messageEl
        ? mountPanelForBinding(messageEl, mesId, resolveGenerationPlacement(mesId, generation))
        : null;
}

function mountPanelForBinding(messageEl, mesId, generation) {
    suppressLegacyImgGenPanels(messageEl);
    suppressMessagePromptBlocks(messageEl);
    const bindingId = resolveBindingId(generation);
    const key = makePanelKey(mesId, generation);
    const existing = _panels.get(key);
    if (existing && messageEl.contains(existing.anchor)) return existing.panel;
    if (existing) _panels.delete(key);

    const container = messageEl.querySelector('.mes_text') || messageEl;
    const anchor = createParagraphAnchor(container, {
        bindingId,
        afterParagraph: generation.afterParagraph,
        insertionIndex: generation.insertionIndex,
    });
    const panel = mountInlinePanel(anchor, {
        id: `mes-${String(mesId)}-${bindingId}`,
        initialState: generation.state || GEN_STATE.IDLE,
        initialExpanded: (
            !getGenerationImageUrls(generation).length
            || generation.state === GEN_STATE.ERROR
        ),
        prompt: resolveRawPrompt(mesId, bindingId, generation),
        initialActiveIndex: generation.activeImageIndex,
        onGenerate: typeof _actions.onGenerate === 'function'
            ? () => _actions.onGenerate({ mesId: String(mesId), bindingId })
            : null,
        onEditPrompt: typeof _actions.onEditPrompt === 'function'
            ? () => _actions.onEditPrompt({ mesId: String(mesId), bindingId })
            : null,
        onCopyPrompt: typeof _actions.onCopyPrompt === 'function'
            ? () => _actions.onCopyPrompt({ mesId: String(mesId), bindingId })
            : null,
        onActiveImageChange: typeof _actions.onActiveImageChange === 'function'
            ? ({ index }) => _actions.onActiveImageChange({
                mesId: String(mesId),
                bindingId,
                activeImageIndex: index,
            })
            : null,
        onDeleteActiveImage: typeof _actions.onDeleteActiveImage === 'function'
            ? ({ index }) => _actions.onDeleteActiveImage({
                mesId: String(mesId),
                bindingId,
                imageIndex: index,
            })
            : null,
        onDeleteAllImages: typeof _actions.onDeleteAllImages === 'function'
            ? () => _actions.onDeleteAllImages({ mesId: String(mesId), bindingId })
            : null,
        onDeleteBlock: typeof _actions.onDeleteBlock === 'function'
            ? () => _actions.onDeleteBlock({ mesId: String(mesId), bindingId })
            : null,
        onRetry: () => {
            if (typeof _actions.onGenerate === 'function') {
                return _actions.onGenerate({ mesId: String(mesId), bindingId });
            }
            eventBus.emit(
                EVENTS.GENERATION_RETRY,
                createPanelEventPayload(mesId, bindingId),
            );
        },
        onCancel: () => {
            eventBus.emit(
                EVENTS.GENERATION_CANCEL,
                createPanelEventPayload(mesId, bindingId),
            );
        },
    });

    _panels.set(key, { panel, anchor, mesId: String(mesId), bindingId });
    for (const url of getGenerationImageUrls(generation)) {
        if (!panel.images.includes(url)) panel.addImage(url);
    }
    return panel;
}

function resolveRawPrompt(mesId, bindingId, generation) {
    if (typeof _actions.getRawPrompt === 'function') {
        try {
            const prompt = _actions.getRawPrompt({
                mesId: String(mesId),
                bindingId,
            });
            if (prompt !== undefined && prompt !== null) return String(prompt);
        } catch (error) {
            console.debug('[ih46:inline-panel] Could not resolve raw prompt:', error.message);
        }
    }
    return String(generation.rawPrompt || generation.prompt || '');
}

function suppressMessagePromptBlocks(messageEl) {
    const container = messageEl?.querySelector?.('.mes_text');
    if (!container) return 0;
    const tags = typeof _actions.getImgGenTags === 'function'
        ? _actions.getImgGenTags()
        : null;
    return suppressRenderedImgGenBlocks(
        container,
        tags?.startTag || '[IMG_GEN]',
        tags?.endTag || '[/IMG_GEN]',
    );
}
/**
 * Remove only the legacy Regex Gallery iframe which also owns [IMG_GEN].
 * Other regex/status iframes in the same message remain untouched.
 * @param {Element} messageEl
 * @returns {number}
 */
export function suppressLegacyImgGenPanels(messageEl) {
    if (!messageEl?.querySelectorAll) return 0;
    let suppressed = 0;
    for (const iframe of messageEl.querySelectorAll('iframe')) {
        if (!isLegacyImgGenPanelFrame(iframe)) continue;
        iframe.remove();
        suppressed += 1;
    }
    if (suppressed > 0) {
        messageEl.setAttribute('data-ih46-suppressed-legacy-panels', String(suppressed));
        console.info(`[ih46:inline-panel] Đã ẩn ${suppressed} panel Regex [IMG_GEN] cũ.`);
    }
    return suppressed;
}

/**
 * @param {HTMLIFrameElement|object} iframe
 * @returns {boolean}
 */
export function isLegacyImgGenPanelFrame(iframe) {
    const srcdoc = String(iframe?.getAttribute?.('srcdoc') || iframe?.srcdoc || '');
    if (LEGACY_IMG_GEN_PANEL_MARKERS.some(marker => srcdoc.includes(marker))) {
        return true;
    }
    try {
        const document = iframe?.contentDocument;
        return Boolean(
            document?.getElementById?.('imgpb-details-container')
            || document?.getElementById?.('imgpb-main-image'),
        );
    } catch {
        return false;
    }
}

function createParagraphAnchor(container, generation) {
    const anchor = document.createElement('div');
    anchor.className = 'ih46-paragraph-image-anchor';
    anchor.setAttribute('data-ih46-binding-id', generation.bindingId);
    const afterParagraph = normalizeOptionalInteger(generation.afterParagraph);
    const insertionIndex = normalizeOptionalInteger(generation.insertionIndex) ?? Number.MAX_SAFE_INTEGER;
    const contentRoot = generation.placementScope === 'content'
        ? container.querySelector('content')
        : null;
    const searchRoot = contentRoot || container;
    if (afterParagraph === null) {
        searchRoot.appendChild(anchor);
        return anchor;
    }

    anchor.setAttribute('data-ih46-after-paragraph', String(afterParagraph));
    anchor.setAttribute('data-ih46-insertion-index', String(insertionIndex));
    const storyParagraphs = [...searchRoot.querySelectorAll('p')]
        .filter(paragraph => !/\[\/?IMG_GEN\]/i.test(paragraph.textContent || ''));
    const target = findSourceTextAnchor(searchRoot, generation.anchorText)
        || storyParagraphs[afterParagraph - 1];
    if (!target) {
        if (afterParagraph === 0 && searchRoot.firstChild) {
            searchRoot.insertBefore(anchor, searchRoot.firstChild);
        } else {
            searchRoot.appendChild(anchor);
        }
        return anchor;
    }

    const siblingAnchors = [...searchRoot.querySelectorAll(
        `.ih46-paragraph-image-anchor[data-ih46-after-paragraph="${afterParagraph}"]`,
    )];
    const previous = siblingAnchors
        .filter(item => Number(item.getAttribute('data-ih46-insertion-index')) <= insertionIndex)
        .at(-1);
    (previous || target).insertAdjacentElement('afterend', anchor);
    return anchor;
}

function resolveGenerationPlacement(mesId, generation) {
    if (normalizeOptionalInteger(generation?.afterParagraph) !== null) return generation;
    const message = _context?.chat?.[String(mesId)];
    const blockId = generation?.blockId || generation?.bindingId;
    if (!message || !blockId) return generation;
    const tags = typeof _actions.getImgGenTags === 'function'
        ? _actions.getImgGenTags()
        : undefined;
    const placement = resolveImgGenContentPlacement(message.mes, blockId, tags);
    return placement ? { ...generation, ...placement } : generation;
}

function findSourceTextAnchor(root, anchorText) {
    const expected = normalizeRenderedText(anchorText);
    if (!root?.querySelectorAll || !expected) return null;
    const candidates = [...root.querySelectorAll('p, blockquote, li, div, span')]
        .filter(element => !element.closest?.('.ih46-gen-panel'))
        .map(element => ({
            element,
            text: normalizeRenderedText(element.textContent),
        }))
        .filter(candidate => candidate.text === expected || candidate.text.includes(expected))
        .sort((left, right) => left.text.length - right.text.length);
    return candidates[0]?.element || null;
}

function normalizeRenderedText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function createPanelEventPayload(mesId, bindingId) {
    const message = _context?.chat?.[String(mesId)];
    const generation = getGenerationBindings(message).find(
        item => resolveBindingId(item) === bindingId,
    );
    const ownership = captureMessageOwnership(_context, mesId);
    return createGenerationEventPayload({
        jobId: generation?.jobId || createGenerationJobId(),
        ...serializeMessageOwnership(ownership),
        bindingId,
        blockId: generation?.blockId,
        afterParagraph: generation?.afterParagraph ?? null,
        insertionIndex: generation?.insertionIndex ?? null,
    });
}

function isCurrentChatPayload(data) {
    return targetsCurrentGeneration(data, _context);
}

function updatePanelState(generation, state, data = {}) {
    const panel = _panels.get(makePanelKey(generation.mesId, generation))?.panel;
    if (!panel) return;

    panel.setState(state);
    if (
        data.count !== undefined
        || data.totalCount !== undefined
        || data.percent !== undefined
        || data.stage !== undefined
        || data.node !== undefined
    ) {
        panel.setProgress(data.count, data.totalCount, data);
    }
    for (const url of Array.isArray(data.images) ? data.images : []) {
        if (!panel.images.includes(url)) panel.addImage(url);
    }
}

function makePanelKey(mesId, generation) {
    return `${String(mesId)}\u0000${resolveBindingId(generation)}`;
}

function resolveBindingId(generation) {
    return getGenerationBindingId(generation) || 'message';
}

function normalizeOptionalInteger(value) {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isInteger(number) && number >= 0 ? number : null;
}
