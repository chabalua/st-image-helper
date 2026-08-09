/**
 * Image Helper v46 — Lorebook Adapter
 * Fetches and normalizes Lorebook (World Info) data from SillyTavern.
 *
 * SillyTavern stores Lorebooks as "World Info" books with entries.
 * This adapter provides a stable interface regardless of internal WI changes.
 *
 * Character-linked lorebooks are discovered through the character card data.
 * Available lorebooks come from SillyTavern's world_info API.
 */

import { deepClone } from './schema.js';

// ─── Cache to avoid redundant re-normalization ──────────────────────
const _normCache = new WeakMap();

/**
 * Get lorebooks linked to a specific character.
 *
 * Discovery strategy (tried in order):
 * 1. context.characters[idx].data?.extensions?.world — embedded WI name
 * 2. Character card's linked lorebook data from character data
 * 3. Falls back to empty array if nothing found
 *
 * @param {object} context - SillyTavern context from getContext()
 * @param {string} characterKey - Character avatar key
 * @returns {Promise<Array<{ bookId: string, bookName: string, entries: Array }>>}
 */
export async function getLinkedLorebooks(context, characterKey) {
    return (await getLinkedLorebookReport(context, characterKey)).books;
}

export async function getLinkedLorebookReport(context, characterKey) {
    if (!context || !characterKey) {
        return {
            books: [],
            errors: [],
            sources: { embedded: 0, linked: 0 },
        };
    }

    const character = _findCharacterByAvatar(context, characterKey);
    const linkedBooks = _extractEmbeddedLorebooks(character);
    const seen = new Set(linkedBooks.map(book => _bookIdentity(book)));
    const errors = [];

    for (const bookName of getLinkedLorebookNames(context, characterKey)) {
        try {
            const book = await loadLorebookByName(context, bookName);
            const identity = _bookIdentity(book);
            if (book && !seen.has(identity)) {
                linkedBooks.push({ ...book, source: 'linked-world-info' });
                seen.add(identity);
            }
        } catch (err) {
            console.warn(`[ih46] Failed to load lorebook "${bookName}":`, err);
            errors.push({
                bookName,
                message: err?.message || String(err),
            });
        }
    }

    return {
        books: linkedBooks,
        errors,
        sources: {
            embedded: linkedBooks.filter(book => book.source === 'embedded-character-card').length,
            linked: linkedBooks.filter(book => book.source === 'linked-world-info').length,
        },
    };
}

/**
 * Return linked book names without loading or mutating any Lorebook data.
 *
 * @param {object} context
 * @param {string} characterKey
 * @returns {string[]}
 */
export function getLinkedLorebookNames(context, characterKey) {
    const character = _findCharacterByAvatar(context, characterKey);
    if (!character) return [];

    const names = [
        _extractWorldInfoName(character),
        ..._extractExtraLinkedBooks(character),
    ].filter(name => typeof name === 'string' && name.trim());
    const seen = new Set();
    return names.filter(name => {
        const key = name.trim().toLocaleLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * Normalize a raw World Info book into a consistent shape.
 *
 * Handles variations in SillyTavern's internal WI format across versions.
 * All entries are normalized to a flat object with predictable properties.
 *
 * @param {object} rawBook - Raw world info book object
 * @returns {{ bookId: string, bookName: string, entries: Array<NormalizedEntry> }}
 */
export function normalizeLorebook(rawBook) {
    if (!rawBook) return { bookId: '', bookName: '', entries: [] };

    // Return cached result if available (same object reference)
    if (_normCache.has(rawBook)) return _normCache.get(rawBook);

    const bookName = rawBook.name || rawBook.originalName || '';
    const bookId = rawBook.file_id || rawBook.uid || rawBook.name || '';

    const entries = [];
    const rawEntries = rawBook.entries || {};

    // Entries can be an object keyed by uid or an array
    const entryList = Array.isArray(rawEntries)
        ? rawEntries
        : Object.values(rawEntries);

    for (const entry of entryList) {
        if (!entry) continue;

        entries.push({
            uid: entry.uid ?? entry.id ?? null,
            key: _normalizeKeys(entry.key ?? entry.keys),
            secondaryKey: _normalizeKeys(
                entry.keysecondary
                ?? entry.secondary_key
                ?? entry.secondaryKeys
                ?? entry.secondary_keys,
            ),
            content: typeof entry.content === 'string' ? entry.content : '',
            comment: typeof entry.comment === 'string' ? entry.comment : '',
            enabled: entry.disable !== true && entry.enabled !== false,
            selective: !!entry.selective,
            selectiveLogic: entry.selectiveLogic ?? entry.selective_logic ?? 0,
            constant: !!entry.constant,
            caseSensitive: !!(entry.caseSensitive ?? entry.case_sensitive),
            matchWholeWords: !!(entry.matchWholeWords ?? entry.match_whole_words),
            useRegex: !!(entry.useRegex ?? entry.use_regex),
            order: typeof (entry.order ?? entry.insertion_order) === 'number'
                ? (entry.order ?? entry.insertion_order)
                : 100,
            position: entry.position ?? 0,
            // Preserve extensions data for LoRA trigger matching
            extensions: entry.extensions ? deepClone(entry.extensions) : {},
        });
    }

    const normalized = { bookId, bookName, entries };
    _normCache.set(rawBook, normalized);
    return normalized;
}

/**
 * Get all available lorebooks for UI selection.
 *
 * Uses SillyTavern's world_names array if available.
 *
 * @param {object} context - SillyTavern context
 * @returns {Array<{ id: string, name: string }>}
 */
export async function getAvailableLorebooks(context) {
    if (!context) return [];

    const result = [];

    // SillyTavern stores world info names in world_names global
    // Accessible through various methods depending on ST version
    try {
        // Try context.getWorldInfoNames (if available)
        if (typeof context.getWorldInfoNames === 'function') {
            const names = await context.getWorldInfoNames();
            if (Array.isArray(names)) {
                for (const name of names) {
                    if (name && typeof name === 'string') {
                        result.push({ id: name, name });
                    }
                }
                return _dedupeBookOptions(result);
            }
        }

        if (Array.isArray(context.worldNames)) {
            for (const name of context.worldNames) {
                if (name && typeof name === 'string') result.push({ id: name, name });
            }
            return _dedupeBookOptions(result);
        }

        // Fallback: access world_names from globalThis if exposed
        const worldNames = globalThis.world_names;
        if (Array.isArray(worldNames)) {
            for (const name of worldNames) {
                if (name && typeof name === 'string') {
                    result.push({ id: name, name });
                }
            }
        }

        if (result.length === 0 && typeof window !== 'undefined') {
            const module = await import('../../../../world-info.js');
            for (const name of module.world_names || []) {
                if (name && typeof name === 'string') result.push({ id: name, name });
            }
        }
    } catch (err) {
        console.warn('[ih46] Could not enumerate lorebooks:', err);
    }

    return _dedupeBookOptions(result);
}

/**
 * Enumerate standalone World Info and embedded Character Card lorebooks for a
 * direct picker. Returned objects are transient read-only descriptors; no raw
 * lorebook content is persisted into Image Helper settings.
 */
export async function getSelectableLorebooks(context, characterKeys = []) {
    const options = [];
    const addWorld = (name, linkedCharacterKey = null) => {
        const normalized = String(name || '').trim();
        if (!normalized) return;
        options.push({
            id: `world:${encodeURIComponent(normalized.toLocaleLowerCase())}`,
            name: normalized,
            bookId: normalized,
            sourceType: 'world-info',
            characterKey: null,
            linkedCharacterKeys: linkedCharacterKey ? [String(linkedCharacterKey)] : [],
            entryCount: null,
            defaultEnabled: false,
        });
    };

    for (const book of await getAvailableLorebooks(context)) addWorld(book.name);
    const keys = [...new Set((characterKeys || []).filter(Boolean).map(String))];
    for (const characterKey of keys) {
        for (const name of getLinkedLorebookNames(context, characterKey)) addWorld(name, characterKey);
        for (const book of getEmbeddedCharacterLorebooks(context, characterKey)) {
            options.push({
                id: `embedded:${encodeURIComponent(characterKey)}:${encodeURIComponent(book.bookId || book.bookName)}`,
                name: book.bookName,
                bookId: book.bookId || book.bookName,
                sourceType: 'embedded-character-card',
                characterKey,
                linkedCharacterKeys: [],
                entryCount: book.entries.length,
                defaultEnabled: false,
            });
        }
    }

    const byId = new Map();
    for (const option of options) {
        const existing = byId.get(option.id);
        byId.set(option.id, existing
            ? {
                ...existing,
                linkedCharacterKeys: [...new Set([
                    ...(existing.linkedCharacterKeys || []),
                    ...(option.linkedCharacterKeys || []),
                ])],
            }
            : option);
    }
    return [...byId.values()]
        .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

export function getEmbeddedCharacterLorebooks(context, characterKey) {
    return _extractEmbeddedLorebooks(_findCharacterByAvatar(context, characterKey));
}

export async function loadSelectableLorebook(context, option) {
    if (option?.sourceType === 'embedded-character-card') {
        const books = getEmbeddedCharacterLorebooks(context, option.characterKey);
        const book = books.find(item => (
            String(item.bookId) === String(option.bookId)
            || item.bookName === option.name
        ));
        if (!book) throw new Error(`Lorebook nhúng "${option.name}" không còn tồn tại`);
        return deepClone(book);
    }
    return loadLorebookByName(context, option?.name);
}

/**
 * Look up a specific entry in a lorebook by UID.
 *
 * @param {object} normalizedBook - Output of normalizeLorebook()
 * @param {string|number} uid - Entry UID to find
 * @returns {object|null} Normalized entry or null
 */
export function findEntryByUid(normalizedBook, uid) {
    if (!normalizedBook || !Array.isArray(normalizedBook.entries)) return null;
    if (uid == null) return null;
    return normalizedBook.entries.find(e => e.uid === uid || String(e.uid) === String(uid)) || null;
}

// ─── Private helpers ──────────────────────────────────────────────────

/**
 * Find a character in context.characters by avatar key.
 * @param {object} context
 * @param {string} avatarKey
 * @returns {object|null}
 */
function _findCharacterByAvatar(context, avatarKey) {
    if (!Array.isArray(context.characters)) return null;
    return context.characters.find(c => c && c.avatar === avatarKey) || null;
}

/**
 * Extract the linked World Info book name from a character card.
 * Handles both v1 and v2 card formats.
 * @param {object} character
 * @returns {string|null}
 */
function _extractWorldInfoName(character) {
    // v2 card format: character.data.extensions.world
    const worldName = character?.data?.extensions?.world;
    if (worldName && typeof worldName === 'string') return worldName;

    // Fallback: direct property (some ST versions)
    if (character?.world && typeof character.world === 'string') return character.world;

    return null;
}

/**
 * Extract additional linked lorebook names from character extensions.
 * Some setups link multiple lorebooks via card extensions.
 * @param {object} character
 * @returns {string[]}
 */
function _extractExtraLinkedBooks(character) {
    const books = [];

    // Check for additional world info links in extensions
    const extensions = character?.data?.extensions;
    if (!extensions) return books;

    // Some formats store an array of linked book names
    if (Array.isArray(extensions.linked_worlds)) {
        for (const name of extensions.linked_worlds) {
            if (name && typeof name === 'string') {
                books.push(name);
            }
        }
    }

    return books;
}

/**
 * Read lorebooks embedded directly in Character Card V2 or compatibility
 * variants. Embedded books do not need to exist as standalone World Info files.
 * @param {object} character
 * @returns {Array<{bookId: string, bookName: string, entries: Array}>}
 */
function _extractEmbeddedLorebooks(character) {
    if (!character || typeof character !== 'object') return [];
    const candidates = [
        character?.data?.character_book,
        character?.data?.characterBook,
        character?.character_book,
        character?.characterBook,
    ].filter(candidate => candidate && typeof candidate === 'object');
    const books = [];
    const seenObjects = new Set();

    for (const rawBook of candidates) {
        if (seenObjects.has(rawBook)) continue;
        seenObjects.add(rawBook);
        const fallbackName = `${character.name || character.avatar || 'Character'} · Lorebook nhúng`;
        const normalized = normalizeLorebook(
            rawBook.name || rawBook.originalName
                ? rawBook
                : { ...rawBook, name: fallbackName },
        );
        books.push({
            ...normalized,
            source: 'embedded-character-card',
        });
    }
    return books;
}

function _bookIdentity(book) {
    return String(book?.bookId || book?.bookName || '').trim().toLocaleLowerCase();
}

/**
 * Load a lorebook by name using SillyTavern's context API.
 * @param {object} context
 * @param {string} bookName
 * @returns {Promise<{ bookId: string, bookName: string, entries: Array }|null>}
 */
export async function loadLorebookByName(context, bookName) {
    if (!context || typeof context.loadWorldInfo !== 'function') {
        throw new Error('SillyTavern context không cung cấp loadWorldInfo');
    }
    const normalizedName = typeof bookName === 'string' ? bookName.trim() : '';
    if (!normalizedName) throw new Error('Tên Lorebook trống');

    const rawBook = await context.loadWorldInfo(normalizedName);
    if (!rawBook) throw new Error(`Lorebook "${normalizedName}" không tồn tại`);

    // Do not attach name directly to SillyTavern's cached object.
    return normalizeLorebook(rawBook.name
        ? rawBook
        : { ...rawBook, name: normalizedName });
}

/**
 * Normalize key fields (can be string or array).
 * @param {any} raw
 * @returns {string[]}
 */
function _normalizeKeys(raw) {
    if (!raw) return [];
    if (Array.isArray(raw)) return raw.filter(k => typeof k === 'string' && k.length > 0);
    if (typeof raw === 'string') {
        return raw.split(',').map(k => k.trim()).filter(k => k.length > 0);
    }
    return [];
}

function _dedupeBookOptions(options) {
    const seen = new Set();
    return options.filter(option => {
        const key = String(option.name || option.id || '').trim().toLocaleLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}
