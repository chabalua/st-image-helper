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
    targetsCurrentMessageOwnership,
} from '../../lib/message-ownership.js';
import {
    getGenerationBindingId,
    getGenerationBindings,
} from '../../lib/chat-image-bindings.js';
import { parseImgGenBlocks } from '../../lib/img-gen-parser.js';
import { getGenerationImageUrls } from '../../lib/media-repository.js';
import { suppressRenderedImgGenBlocks } from '../../lib/rendered-img-gen.js';
import { resolveImgGenContentPlacement } from '../../lib/content-block-placement.js';
import {
    distributeCollapsedTrailingInsertions,
    findStoryParagraphSpans,
} from '../../lib/story-paragraphs.js';

let _context = null;
let _panels = new Map();
let _queuePanelStates = createQueuePanelStateBuffer();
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

    eventBus.on(EVENTS.GENERATION_QUEUE_CHANGED, (data) => {
        const update = getQueuePanelUpdate(data);
        if (!update || !isCurrentQueuePayload(update)) return;
        // MESSAGE_RECEIVED can enqueue blocks before SillyTavern mounts the
        // message DOM. Retain this session-only state so a later panel mount
        // does not fall back to the synthetic idle state.
        _queuePanelStates.remember(update);
        ensurePanelMounted(update.mesId, update);
        updatePanelState(update, update.state);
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
    _queuePanelStates.clear();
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
    const tags = typeof _actions.getImgGenTags === 'function'
        ? _actions.getImgGenTags()
        : undefined;
    const bindings = getRenderableMessageBindings(message, tags);
    if (bindings.length > 0) {
        suppressLegacyImgGenPanels(messageEl);
        suppressMessagePromptBlocks(messageEl);
    }
    const resolvedBindings = bindings.map(
        generation => resolveGenerationPlacement(mesId, generation),
    );
    const displayBindings = distributeCollapsedTrailingInsertions(
        resolvedBindings,
        findStoryParagraphSpans(message?.mes).length,
    );
    for (const generation of displayBindings) {
        const liveQueueTask = typeof _actions.getQueueTask === 'function'
            ? _actions.getQueueTask({
                mesId: String(mesId),
                bindingId: resolveBindingId(generation),
            })
            : null;
        const runtimeJob = typeof _actions.getRuntimeJob === 'function'
            ? _actions.getRuntimeJob({
                mesId: String(mesId),
                bindingId: resolveBindingId(generation),
                jobId: generation.jobId,
            })
            : null;
        const sessionGeneration = resolveStoredGenerationForSession(generation, {
            liveQueueTask,
            runtimeJob,
        });
        mountPanelForBinding(messageEl, mesId, sessionGeneration);
        const queued = getQueuePanelUpdate(liveQueueTask)
            || _queuePanelStates.recall(mesId, generation);
        if (queued && isCurrentQueuePayload(queued)) {
            updatePanelState(queued, queued.state);
        }
    }
}

/**
 * Reconcile persisted state with work that actually exists in this browser
 * session. Runtime state wins while the job/queue is retained. A persisted
 * non-terminal state without live work is an interrupted job and must offer a
 * deliberate retry instead of showing an endless spinner or auto-resuming.
 *
 * @param {object} generation
 * @param {{ liveQueueTask?: object|null, runtimeJob?: object|null }} runtime
 * @returns {object}
 */
export function resolveStoredGenerationForSession(generation, runtime = {}) {
    const liveState = runtime.runtimeJob?.state || runtime.liveQueueTask?.state;
    if (liveState) {
        return {
            ...generation,
            ...(runtime.runtimeJob || runtime.liveQueueTask),
            bindingId: resolveBindingId(generation),
            state: liveState,
        };
    }
    if ([GEN_STATE.QUEUED, GEN_STATE.GENERATING, GEN_STATE.DOWNLOADING].includes(generation?.state)) {
        return {
            ...generation,
            state: GEN_STATE.ERROR,
            interruptedState: generation.state,
            error: 'Phiên tạo ảnh trước đã bị gián đoạn. Hãy bấm Thử lại để xác nhận chạy lại.',
        };
    }
    return generation;
}

/**
 * Build the panels visible for one message without persisting synthetic state.
 *
 * Saved bindings remain authoritative for existing jobs and galleries. A valid
 * raw IMG_GEN block that has not been queued yet receives an idle panel so the
 * manual flow can expose "Tạo ảnh" while automation is disabled.
 *
 * @param {object|null|undefined} message
 * @param {{ startTag?: string, endTag?: string }} [tags]
 * @returns {Array<object>}
 */
export function getRenderableMessageBindings(message, tags = {}) {
    const stored = getGenerationBindings(message);
    const source = typeof message?.mes === 'string' ? message.mes : '';
    if (!source) return stored;

    let parsed;
    try {
        parsed = parseImgGenBlocks(source, tags);
    } catch (error) {
        console.debug('[ih46:inline-panel] Could not parse message prompt blocks:', error.message);
        return stored;
    }

    const usedStoredIndexes = new Set();
    const sourceBindings = [];
    for (const block of parsed.blocks) {
        const storedIndex = stored.findIndex((generation, index) => (
            !usedStoredIndexes.has(index)
            && (
                getGenerationBindingId(generation) === block.blockId
                || String(generation?.blockId || '') === block.blockId
            )
        ));
        if (storedIndex !== -1) {
            usedStoredIndexes.add(storedIndex);
            sourceBindings.push(stored[storedIndex]);
            continue;
        }
        if (!block.shouldGenerate) continue;
        sourceBindings.push({
            bindingId: block.blockId,
            blockId: block.blockId,
            blockIndex: block.index,
            state: GEN_STATE.IDLE,
            rawPrompt: block.content.trim(),
            prompt: block.prompt,
        });
    }

    for (const [index, generation] of stored.entries()) {
        if (!usedStoredIndexes.has(index)) sourceBindings.push(generation);
    }
    return sourceBindings;
}

/**
 * Normalize queue task notifications for the inline panel without persisting a
 * fake job. The worker remains the authority that creates/persists real jobs.
 */
export function getQueuePanelUpdate(data = {}) {
    const visibleStates = new Set([
        GEN_STATE.QUEUED,
        GEN_STATE.GENERATING,
        GEN_STATE.READY,
        GEN_STATE.ERROR,
        GEN_STATE.CANCELLED,
    ]);
    if (!visibleStates.has(data?.state)) return null;
    const bindingId = data?.bindingId || data?.blockId;
    if (!bindingId) return null;
    return {
        ...data,
        bindingId: String(bindingId),
        blockId: data?.blockId ? String(data.blockId) : String(bindingId),
    };
}

/**
 * Session-only queue state used to bridge the enqueue-before-DOM race. It does
 * not write chat metadata; persisted generation jobs remain authoritative.
 */
export function createQueuePanelStateBuffer() {
    const updates = new Map();
    return {
        remember(data) {
            const update = getQueuePanelUpdate(data);
            if (!update) return null;
            updates.set(makePanelKey(update.mesId, update), update);
            return update;
        },
        recall(mesId, generation) {
            return updates.get(makePanelKey(mesId, generation)) || null;
        },
        clear() {
            updates.clear();
        },
    };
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

    const wrapper = document.createElement('div');
    wrapper.className = 'ih46-inline-panel-wrapper ih46-paragraph-image-anchor';
    wrapper.setAttribute('data-ih46-binding-id', bindingId);
    wrapper.setAttribute('data-ih46-mes-id', String(mesId));
    mountPanelWrapper(messageEl, wrapper, generation);

    const panel = mountInlinePanel(wrapper, {
        id: `mes-${String(mesId)}-${bindingId}`,
        initialState: generation.state || GEN_STATE.IDLE,
        initialExpanded: (
            !getGenerationImageUrls(generation).length
            || generation.state === GEN_STATE.ERROR
        ),
        images: getGenerationImageUrls(generation),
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

    _panels.set(key, { panel, anchor: wrapper, mesId: String(mesId), bindingId });
    return panel;
}

function mountPanelWrapper(messageEl, wrapper, generation) {
    const placement = resolvePanelMountTarget(messageEl, generation);
    const afterParagraph = normalizeOptionalInteger(generation?.afterParagraph);
    const insertionIndex = normalizeOptionalInteger(generation?.insertionIndex) ?? 0;
    if (afterParagraph !== null) {
        wrapper.setAttribute('data-ih46-after-paragraph', String(afterParagraph));
    }
    wrapper.setAttribute('data-ih46-insertion-index', String(insertionIndex));
    if (generation?.placementScope) {
        wrapper.setAttribute('data-ih46-placement-scope', String(generation.placementScope));
    }

    let referenceNode = placement.referenceNode;
    while (isWhitespaceTextNode(referenceNode)) referenceNode = referenceNode.nextSibling;
    while (isEarlierPanelForSameParagraph(referenceNode, afterParagraph, insertionIndex)) {
        referenceNode = referenceNode.nextSibling;
        while (isWhitespaceTextNode(referenceNode)) referenceNode = referenceNode.nextSibling;
    }
    placement.container.insertBefore(wrapper, referenceNode);
}

function resolvePanelMountTarget(messageEl, generation) {
    const messageText = messageEl.querySelector('.mes_text');
    const content = generation?.placementScope === 'content'
        ? messageEl.querySelector('content')
        : null;
    const container = content || messageText || messageEl;
    const paragraphs = collectRenderedParagraphs(container);
    const afterParagraph = normalizeOptionalInteger(generation?.afterParagraph);
    if (afterParagraph === 0) {
        return { container, referenceNode: paragraphs[0] || container.firstChild };
    }

    const anchor = findRenderedParagraphAnchor(
        paragraphs,
        generation?.anchorText,
        afterParagraph,
    );
    const directAnchor = anchor
        ? resolveDirectChild(container, anchor)
        : findLastNarrativeChild(container);
    return { container, referenceNode: directAnchor?.nextSibling || null };
}

function collectRenderedParagraphs(container) {
    const selectors = 'p, blockquote, pre, li, h1, h2, h3, h4, h5, h6';
    const candidates = Array.from(container.querySelectorAll(selectors));
    for (const child of container.children || []) {
        if (!child.matches?.('.ih46-inline-panel-wrapper, script, style, textarea')) {
            candidates.push(child);
        }
    }
    return [...new Set(candidates)].filter(element => (
        !element.closest?.('.ih46-inline-panel-wrapper')
        && normalizeRenderedText(element.textContent)
    ));
}

function findRenderedParagraphAnchor(paragraphs, anchorText, afterParagraph) {
    const normalizedAnchor = normalizeRenderedText(anchorText);
    if (normalizedAnchor) {
        const exact = paragraphs.find(paragraph => (
            normalizeRenderedText(paragraph.textContent) === normalizedAnchor
        ));
        if (exact) return exact;
        const containing = paragraphs.find(paragraph => (
            normalizeRenderedText(paragraph.textContent).includes(normalizedAnchor)
        ));
        if (containing) return containing;
    }
    return afterParagraph && afterParagraph <= paragraphs.length
        ? paragraphs[afterParagraph - 1]
        : null;
}

function resolveDirectChild(container, element) {
    let current = element;
    while (current?.parentElement && current.parentElement !== container) {
        current = current.parentElement;
    }
    return current?.parentElement === container ? current : null;
}

function findLastNarrativeChild(container) {
    const narrativeSelector = 'p, blockquote, pre, li, h1, h2, h3, h4, h5, h6';
    const children = Array.from(container.children || []);
    for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (
            child.matches?.(narrativeSelector)
            && normalizeRenderedText(child.textContent)
        ) {
            return child;
        }
    }
    return null;
}

function normalizeRenderedText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
}

function isWhitespaceTextNode(node) {
    return node?.nodeType === 3 && !String(node.textContent || '').trim();
}

function isEarlierPanelForSameParagraph(node, afterParagraph, insertionIndex) {
    if (!node?.matches?.('.ih46-inline-panel-wrapper')) return false;
    const nodeParagraph = normalizeOptionalInteger(node.getAttribute('data-ih46-after-paragraph'));
    const nodeInsertion = normalizeOptionalInteger(node.getAttribute('data-ih46-insertion-index')) ?? 0;
    return nodeParagraph === afterParagraph && nodeInsertion <= insertionIndex;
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

function isCurrentQueuePayload(data) {
    return targetsCurrentMessageOwnership(data, _context);
}

function updatePanelState(generation, state, data = {}) {
    const panel = _panels.get(makePanelKey(generation.mesId, generation))?.panel;
    if (!panel) return;

    // Avoid a MutationObserver feedback loop when late-mounted panels reconcile
    // the same retained queue state on every DOM mutation.
    if (panel.state !== state) panel.setState(state);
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
