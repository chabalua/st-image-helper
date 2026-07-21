/**
 * Image Helper v46 — Lorebook/context resolver.
 *
 * The resolver is read-only: it never changes Lorebook entries or SillyTavern
 * selections. Disabled entries remain disabled and every skipped item carries
 * a machine-readable reason for diagnostics.
 */

import { buildProfileKey, resolveCharacterKey } from './character-resolver.js';
import {
    getLinkedLorebookNames,
    loadLorebookByName,
} from './lorebook-adapter.js';
import { getSettings } from './store.js';

export const LOREBOOK_SOURCE = Object.freeze({
    GLOBAL: 'global',
    CHARACTER: 'character',
    PROFILE: 'profile',
});

export const LOREBOOK_SKIP_REASON = Object.freeze({
    SELECTION_DISABLED: 'selection-disabled',
    MISSING_NAME: 'missing-name',
    DUPLICATE_SOURCE: 'duplicate-source',
    LOAD_ERROR: 'load-error',
    ENTRY_DISABLED: 'entry-disabled',
    EMPTY_CONTENT: 'empty-content',
    NO_KEYS: 'no-keys',
    REGEX_UNSUPPORTED: 'regex-unsupported',
    PRIMARY_MISS: 'primary-key-miss',
    SECONDARY_MISS: 'secondary-key-miss',
    ENTRY_LIMIT: 'entry-limit',
});

/**
 * Resolve Lorebooks and entries that are eligible for the current chat.
 *
 * Source order is deterministic: global → character card → profile. Duplicate
 * names are loaded once, while all contributing sources remain visible.
 *
 * @param {object} context
 * @param {object} [options]
 * @param {number} [options.mesId]
 * @param {string|null} [options.characterKey]
 * @param {object} [options.settings]
 * @returns {Promise<object>}
 */
export async function resolveLorebookContext(context, options = {}) {
    const settings = options.settings || getSettings();
    const mesId = Number.isInteger(options.mesId) ? options.mesId : undefined;
    const characterKey = options.characterKey !== undefined
        ? options.characterKey
        : resolveCharacterKey(context, mesId);
    const profile = characterKey
        ? settings.characterProfiles?.[buildProfileKey(characterKey)] || null
        : null;
    const scanMessages = normalizePositiveInteger(settings.lorebooks?.scanMessages, 20);
    const maxEntries = normalizePositiveInteger(settings.lorebooks?.maxEntries, 50);
    const scanText = buildLorebookScanText(context?.chat, mesId, scanMessages);
    const bookRefs = collectBookReferences(settings, context, characterKey, profile);
    const books = [];
    const skippedBooks = [];
    const skippedEntries = [];
    const warnings = [];
    const byName = new Map();

    for (const ref of bookRefs) {
        if (!ref.enabled) {
            skippedBooks.push(bookSkip(ref, LOREBOOK_SKIP_REASON.SELECTION_DISABLED, 'Lựa chọn Lorebook đang tắt'));
            continue;
        }
        if (!ref.name) {
            skippedBooks.push(bookSkip(ref, LOREBOOK_SKIP_REASON.MISSING_NAME, 'Tên Lorebook trống'));
            continue;
        }

        const normalizedName = normalizeBookName(ref.name);
        if (byName.has(normalizedName)) {
            const existing = byName.get(normalizedName);
            if (!existing.sources.includes(ref.source)) existing.sources.push(ref.source);
            skippedBooks.push(bookSkip(
                ref,
                LOREBOOK_SKIP_REASON.DUPLICATE_SOURCE,
                `Đã được nạp từ nguồn ${existing.sources[0]}`,
            ));
            continue;
        }

        try {
            const book = await loadLorebookByName(context, ref.name);
            const resolvedBook = {
                bookId: book.bookId || ref.name,
                bookName: book.bookName || ref.name,
                sources: [ref.source],
                selection: ref.selection,
                entries: book.entries,
            };
            byName.set(normalizedName, resolvedBook);
            books.push(resolvedBook);
        } catch (error) {
            const detail = `Không tải được Lorebook "${ref.name}": ${error?.message || String(error)}`;
            skippedBooks.push(bookSkip(ref, LOREBOOK_SKIP_REASON.LOAD_ERROR, detail));
            warnings.push(detail);
        }
    }

    const eligibleEntries = [];
    for (const book of books) {
        for (const entry of book.entries || []) {
            const evaluation = evaluateEntry(entry, scanText);
            const record = {
                bookId: book.bookId,
                bookName: book.bookName,
                sources: [...book.sources],
                uid: entry.uid,
                comment: entry.comment,
                order: entry.order,
                content: entry.content,
                reason: evaluation.reason,
                detail: evaluation.detail,
            };
            if (evaluation.selected) eligibleEntries.push(record);
            else skippedEntries.push(record);
        }
    }

    eligibleEntries.sort((a, b) => b.order - a.order);
    const selectedEntries = eligibleEntries.slice(0, maxEntries);
    for (const entry of eligibleEntries.slice(maxEntries)) {
        skippedEntries.push({
            ...entry,
            reason: LOREBOOK_SKIP_REASON.ENTRY_LIMIT,
            detail: `Vượt giới hạn ${maxEntries} entry Lorebook`,
        });
    }

    return {
        characterKey,
        profileKey: characterKey ? buildProfileKey(characterKey) : null,
        sourceOrder: [
            LOREBOOK_SOURCE.GLOBAL,
            LOREBOOK_SOURCE.CHARACTER,
            LOREBOOK_SOURCE.PROFILE,
        ],
        scanMessageCount: countScannedMessages(context?.chat, mesId, scanMessages),
        books: books.map(book => ({
            bookId: book.bookId,
            bookName: book.bookName,
            sources: book.sources,
            entryCount: Array.isArray(book.entries) ? book.entries.length : 0,
        })),
        selectedEntries,
        skippedEntries,
        skippedBooks,
        warnings,
        contextText: formatLorebookContext(selectedEntries),
    };
}

export function buildLorebookScanText(chat, mesId, scanMessages = 20) {
    const list = Array.isArray(chat) ? chat : [];
    const end = Number.isInteger(mesId)
        ? Math.min(Math.max(mesId + 1, 0), list.length)
        : list.length;
    const start = Math.max(0, end - normalizePositiveInteger(scanMessages, 20));
    return list.slice(start, end)
        .map(message => String(message?.mes || '').trim())
        .filter(Boolean)
        .join('\n\n');
}

export function formatLorebookContext(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return '';
    const lines = ['[LOREBOOK_CONTEXT]'];
    for (const entry of entries) {
        const label = entry.comment ? ` · ${entry.comment}` : '';
        lines.push(`[${entry.bookName}#${entry.uid ?? '?'}${label}]`);
        lines.push(entry.content);
    }
    lines.push('[/LOREBOOK_CONTEXT]');
    return lines.join('\n');
}

function collectBookReferences(settings, context, characterKey, profile) {
    const refs = [];
    const globalSelections = settings.lorebooks?.global ?? settings.globalLorebooks ?? [];
    pushSelections(refs, globalSelections, LOREBOOK_SOURCE.GLOBAL);

    if (characterKey) {
        pushSelections(
            refs,
            getLinkedLorebookNames(context, characterKey),
            LOREBOOK_SOURCE.CHARACTER,
        );
    }
    if (profile?.enabled !== false) {
        pushSelections(refs, profile?.promptLorebooks, LOREBOOK_SOURCE.PROFILE);
    }
    return refs;
}

function pushSelections(target, selections, source) {
    if (!Array.isArray(selections)) return;
    for (const selection of selections) {
        if (typeof selection === 'string') {
            target.push({
                name: selection.trim(),
                enabled: true,
                source,
                selection,
            });
        } else if (selection && typeof selection === 'object') {
            target.push({
                name: String(selection.name ?? selection.bookName ?? selection.id ?? '').trim(),
                enabled: selection.enabled !== false,
                source,
                selection,
            });
        }
    }
}

function evaluateEntry(entry, scanText) {
    if (entry.enabled === false) {
        return skipped(LOREBOOK_SKIP_REASON.ENTRY_DISABLED, 'Entry đang bị tắt trong SillyTavern');
    }
    if (!String(entry.content || '').trim()) {
        return skipped(LOREBOOK_SKIP_REASON.EMPTY_CONTENT, 'Entry không có nội dung');
    }
    if (entry.constant) {
        return { selected: true, reason: 'constant', detail: 'Entry constant đang bật' };
    }
    if (entry.useRegex) {
        return skipped(
            LOREBOOK_SKIP_REASON.REGEX_UNSUPPORTED,
            'Không chạy regex Lorebook trong diagnostics để tránh regex không an toàn',
        );
    }

    const primaryKeys = Array.isArray(entry.key) ? entry.key : [];
    if (primaryKeys.length === 0) {
        return skipped(LOREBOOK_SKIP_REASON.NO_KEYS, 'Entry không constant và không có primary key');
    }
    const primaryMatched = primaryKeys.some(key => matchLiteralKey(scanText, key, entry));
    if (!primaryMatched) {
        return skipped(LOREBOOK_SKIP_REASON.PRIMARY_MISS, 'Không khớp primary key trong context chat');
    }

    const secondaryKeys = Array.isArray(entry.secondaryKey) ? entry.secondaryKey : [];
    if (!entry.selective || secondaryKeys.length === 0) {
        return { selected: true, reason: 'primary-key-match', detail: 'Khớp primary key' };
    }
    const matches = secondaryKeys.map(key => matchLiteralKey(scanText, key, entry));
    const any = matches.some(Boolean);
    const all = matches.every(Boolean);
    const secondaryMatched = entry.selectiveLogic === 1
        ? !all
        : entry.selectiveLogic === 2
            ? !any
            : entry.selectiveLogic === 3
                ? all
                : any;
    if (!secondaryMatched) {
        return skipped(LOREBOOK_SKIP_REASON.SECONDARY_MISS, 'Secondary key không thỏa selective logic');
    }
    return { selected: true, reason: 'selective-key-match', detail: 'Khớp primary và secondary key' };
}

function matchLiteralKey(source, rawKey, entry) {
    const key = String(rawKey || '').trim();
    if (!key) return false;
    const haystack = entry.caseSensitive ? source : source.toLocaleLowerCase();
    const needle = entry.caseSensitive ? key : key.toLocaleLowerCase();
    if (!entry.matchWholeWords) return haystack.includes(needle);
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|\\W)${escaped}(?=\\W|$)`, entry.caseSensitive ? '' : 'i').test(source);
}

function normalizeBookName(name) {
    return String(name || '').trim().toLocaleLowerCase();
}

function normalizePositiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 1) return fallback;
    return Math.floor(number);
}

function countScannedMessages(chat, mesId, scanMessages) {
    const list = Array.isArray(chat) ? chat : [];
    const end = Number.isInteger(mesId)
        ? Math.min(Math.max(mesId + 1, 0), list.length)
        : list.length;
    return Math.min(end, normalizePositiveInteger(scanMessages, 20));
}

function skipped(reason, detail) {
    return { selected: false, reason, detail };
}

function bookSkip(ref, reason, detail) {
    return {
        bookName: ref.name,
        source: ref.source,
        reason,
        detail,
    };
}
