import { getGenerationBindings } from './chat-image-bindings.js';

const DEFAULT_MAX_ENTRIES = 3;
const DEFAULT_MAX_PROMPT_CHARS = 2400;
const DEFAULT_MAX_TOTAL_CHARS = 6400;

/**
 * Build a bounded visual-state ledger from images that actually completed in
 * the current SillyTavern chat. Generation snapshots are preferred because
 * they contain the exact positive prompt sent to ComfyUI; the saved binding
 * prompt remains a compatibility fallback for older v46 messages.
 */
export function buildVisualContinuityContext({
    chat = [],
    currentMesId = null,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxPromptChars = DEFAULT_MAX_PROMPT_CHARS,
    maxTotalChars = DEFAULT_MAX_TOTAL_CHARS,
} = {}) {
    const entries = collectVisualContinuityEntries({
        chat,
        currentMesId,
        maxEntries,
        maxPromptChars,
        maxTotalChars,
    });
    if (entries.length === 0) return '';

    const renderedEntries = entries.map((entry, index) => [
        `[Completed image ${index + 1}/${entries.length}]`,
        entry.prompt,
    ].join('\n'));
    return [
        '<visual_continuity>',
        'These are the exact visual prompts for the most recent images that completed successfully in this chat, ordered from oldest to newest.',
        'Treat the LAST entry as the latest visible state. Preserve identity, outfit, carried items, body/environment changes, and spatial continuity unless the current story explicitly changes them.',
        'The current story is authoritative. Apply new changes from it, and do not copy an old pose, action, expression, framing, or camera angle unless it still fits the current moment.',
        '',
        ...renderedEntries.flatMap((entry, index) => (
            index === 0 ? [entry] : ['', entry]
        )),
        '</visual_continuity>',
    ].join('\n');
}

export function collectVisualContinuityEntries({
    chat = [],
    currentMesId = null,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxPromptChars = DEFAULT_MAX_PROMPT_CHARS,
    maxTotalChars = DEFAULT_MAX_TOTAL_CHARS,
} = {}) {
    const messages = Array.isArray(chat) ? chat : [];
    const currentIndex = normalizeCurrentIndex(currentMesId, messages);
    const entryLimit = normalizePositiveInteger(maxEntries, DEFAULT_MAX_ENTRIES);
    const promptLimit = normalizePositiveInteger(maxPromptChars, DEFAULT_MAX_PROMPT_CHARS);
    const totalLimit = normalizePositiveInteger(maxTotalChars, DEFAULT_MAX_TOTAL_CHARS);
    const newestFirst = [];
    const seenPrompts = new Set();
    let totalChars = 0;

    for (let messageIndex = currentIndex - 1; messageIndex >= 0; messageIndex -= 1) {
        const bindings = orderBindingsNewestFirst(getGenerationBindings(messages[messageIndex]));
        for (const binding of bindings) {
            if (!isCompletedGeneration(binding)) continue;
            const rawPrompt = resolveVisualPrompt(binding);
            if (!rawPrompt) continue;
            const prompt = truncatePrompt(rawPrompt, promptLimit);
            const fingerprint = normalizePrompt(prompt);
            if (!fingerprint || seenPrompts.has(fingerprint)) continue;
            if (newestFirst.length > 0 && totalChars + prompt.length > totalLimit) continue;

            newestFirst.push({
                messageIndex,
                insertionIndex: integerOrNull(binding.insertionIndex),
                bindingId: stringOrNull(binding.bindingId || binding.blockId || binding.jobId),
                prompt,
            });
            seenPrompts.add(fingerprint);
            totalChars += prompt.length;
            if (newestFirst.length >= entryLimit || totalChars >= totalLimit) {
                return newestFirst.reverse();
            }
        }
    }
    return newestFirst.reverse();
}

function isCompletedGeneration(binding) {
    const state = String(binding?.state || '').toLowerCase();
    if (state === 'ready') return true;
    if (state) return false;
    return hasSavedOutput(binding);
}

function hasSavedOutput(binding) {
    return (Array.isArray(binding?.media) && binding.media.length > 0)
        || (Array.isArray(binding?.images) && binding.images.length > 0);
}

function resolveVisualPrompt(binding) {
    for (const candidate of [
        binding?.generationSnapshot?.scene?.positivePrompt,
        binding?.generationSnapshot?.scene?.sourcePrompt,
        binding?.prompt,
        binding?.rawPrompt,
    ]) {
        const prompt = String(candidate || '').trim();
        if (prompt) return prompt;
    }
    return '';
}

function orderBindingsNewestFirst(bindings) {
    return bindings
        .map((binding, sourceIndex) => ({ binding, sourceIndex }))
        .sort((left, right) => {
            const leftOrder = Number(left.binding?.insertionIndex);
            const rightOrder = Number(right.binding?.insertionIndex);
            const leftHasOrder = left.binding?.insertionIndex !== null
                && left.binding?.insertionIndex !== undefined
                && Number.isInteger(leftOrder);
            const rightHasOrder = right.binding?.insertionIndex !== null
                && right.binding?.insertionIndex !== undefined
                && Number.isInteger(rightOrder);
            const leftRank = leftHasOrder ? leftOrder : left.sourceIndex;
            const rightRank = rightHasOrder ? rightOrder : right.sourceIndex;
            return rightRank - leftRank;
        })
        .map(item => item.binding);
}

function truncatePrompt(value, maxChars) {
    const prompt = String(value || '').trim();
    if (prompt.length <= maxChars) return prompt;
    return `${prompt.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function normalizePrompt(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLocaleLowerCase('en-US')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeCurrentIndex(currentMesId, chat) {
    const index = Number(currentMesId);
    if (!Number.isInteger(index)) return chat.length;
    return Math.max(0, Math.min(index, chat.length));
}

function normalizePositiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
}

function integerOrNull(value) {
    const number = Number(value);
    return Number.isInteger(number) ? number : null;
}

function stringOrNull(value) {
    return value === undefined || value === null || String(value) === ''
        ? null
        : String(value);
}
