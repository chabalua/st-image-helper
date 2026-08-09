/**
 * Collect bounded, provenance-aware source material for Character Memory.
 *
 * Source priority is deterministic: character card → resolved Lorebook
 * entries → recent chat. Complete IMG_GEN blocks are stripped from chat
 * evidence so previously generated prompts do not become character truth.
 */

import {
    buildProfileKey,
    getCharacterDisplayName,
    resolveCharacterKey,
} from './character-resolver.js';
import { resolveLorebookContext } from './lorebook-context-resolver.js';
import { stripRenderedImgGenBlocks } from './rendered-img-gen.js';

const DEFAULT_MAX_CHAT_MESSAGES = 8;
const DEFAULT_MAX_SOURCE_CHARS = 6000;
const DEFAULT_MAX_TOTAL_CHARS = 24000;

const CHARACTER_CARD_FIELDS = Object.freeze([
    ['description', 'Mô tả'],
    ['personality', 'Tính cách'],
    ['scenario', 'Bối cảnh mặc định'],
    ['first_mes', 'Tin nhắn mở đầu'],
    ['mes_example', 'Hội thoại mẫu'],
    ['creator_notes', 'Ghi chú tác giả'],
]);

/**
 * @param {object} context SillyTavern context
 * @param {object} [options]
 * @param {object} options.settings Image Helper settings snapshot/reference
 * @param {string|null} [options.characterKey]
 * @param {number|string} [options.mesId]
 * @param {Function} [options.lorebookResolver]
 * @param {number} [options.maxChatMessages]
 * @param {number} [options.maxSourceChars]
 * @param {number} [options.maxTotalChars]
 * @returns {Promise<object>}
 */
export async function collectCharacterMemorySources(context, options = {}) {
    const settings = options.settings || {};
    const mesId = normalizeMesId(options.mesId, context?.chat);
    const characterKey = options.characterKey !== undefined
        ? normalizeOptionalString(options.characterKey)
        : resolveCharacterKey(context, mesId);
    const displayName = getCharacterDisplayName(context, characterKey);
    const profileKey = characterKey ? buildProfileKey(characterKey) : null;
    const warnings = [];
    const candidates = [];
    const character = findCharacterByAvatar(context, characterKey);

    if (!characterKey) {
        warnings.push('Không xác định được character key ổn định');
    } else if (!character) {
        warnings.push(`Không tìm thấy character card cho ${characterKey}`);
    } else {
        collectCharacterCardSources(candidates, character, characterKey);
    }

    const lorebookResolver = options.lorebookResolver || resolveLorebookContext;
    let lorebookDiagnostics = null;
    if (characterKey && typeof lorebookResolver === 'function') {
        try {
            lorebookDiagnostics = await lorebookResolver(context, {
                settings,
                characterKey,
                mesId,
            });
            for (const entry of lorebookDiagnostics?.selectedEntries || []) {
                candidates.push({
                    id: buildSourceId('lorebook', entry.bookId || entry.bookName, entry.uid),
                    kind: 'lorebook-entry',
                    label: `${entry.bookName || entry.bookId || 'Lorebook'} #${entry.uid ?? '?'}`,
                    content: entry.content,
                    ref: {
                        bookId: normalizeOptionalString(entry.bookId),
                        bookName: normalizeOptionalString(entry.bookName),
                        uid: entry.uid ?? null,
                        sources: Array.isArray(entry.sources) ? [...entry.sources] : [],
                    },
                });
            }
            warnings.push(...(lorebookDiagnostics?.warnings || []));
        } catch (error) {
            warnings.push(`Không thu thập được Lorebook: ${error?.message || String(error)}`);
        }
    }

    collectChatSources(candidates, context, {
        mesId,
        maxChatMessages: normalizePositiveInteger(
            options.maxChatMessages,
            DEFAULT_MAX_CHAT_MESSAGES,
        ),
        startTag: settings.automation?.triggerTag,
        endTag: settings.automation?.endTag,
    });

    const bounded = applySourceBudget(candidates, {
        maxSourceChars: normalizePositiveInteger(
            options.maxSourceChars,
            DEFAULT_MAX_SOURCE_CHARS,
        ),
        maxTotalChars: normalizePositiveInteger(
            options.maxTotalChars,
            DEFAULT_MAX_TOTAL_CHARS,
        ),
    });
    warnings.push(...bounded.warnings);

    return {
        characterKey,
        profileKey,
        displayName,
        sources: bounded.sources,
        sourceFingerprint: fingerprintSources(bounded.sources),
        warnings: uniqueStrings(warnings),
        lorebookDiagnostics,
    };
}

function collectCharacterCardSources(target, character, characterKey) {
    for (const [field, label] of CHARACTER_CARD_FIELDS) {
        const content = readCharacterField(character, field);
        if (!content) continue;
        target.push({
            id: buildSourceId('character-card', characterKey, field),
            kind: 'character-card',
            label,
            content,
            ref: { characterKey, field },
        });
    }
}

function collectChatSources(target, context, options) {
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    if (chat.length === 0) return;
    const end = options.mesId === null ? chat.length - 1 : options.mesId;
    const start = Math.max(0, end - options.maxChatMessages + 1);
    const startTag = normalizeOptionalString(options.startTag) || '[IMG_GEN]';
    const endTag = normalizeOptionalString(options.endTag) || '[/IMG_GEN]';

    for (let index = start; index <= end && index < chat.length; index += 1) {
        const message = chat[index];
        if (!message || message.is_system) continue;
        const raw = normalizeOptionalString(message.mes ?? message.content);
        const content = stripRenderedImgGenBlocks(raw, startTag, endTag).trim();
        if (!content) continue;
        const role = message.is_user ? 'user' : 'assistant';
        const speaker = normalizeOptionalString(message.name)
            || (message.is_user ? 'User' : 'Assistant');
        target.push({
            id: buildSourceId('chat', index, role),
            kind: 'chat-message',
            label: `${speaker} · message ${index}`,
            content,
            ref: {
                mesId: index,
                role,
                speaker,
                originalAvatar: normalizeOptionalString(message.original_avatar),
            },
        });
    }
}

function applySourceBudget(candidates, options) {
    const sources = [];
    const warnings = [];
    let remaining = options.maxTotalChars;

    for (const candidate of candidates) {
        if (remaining <= 0) {
            warnings.push('Đã bỏ bớt nguồn vì vượt giới hạn tổng ký tự');
            break;
        }
        const normalized = normalizeOptionalString(candidate.content);
        if (!normalized) continue;
        const allowed = Math.min(options.maxSourceChars, remaining);
        const truncated = normalized.length > allowed;
        const content = truncated
            ? `${normalized.slice(0, Math.max(0, allowed - 1))}…`
            : normalized;
        if (!content) continue;
        if (truncated) warnings.push(`Đã rút gọn nguồn ${candidate.id}`);
        const source = {
            ...candidate,
            content,
            contentHash: fingerprintText(content),
        };
        sources.push(source);
        remaining -= content.length;
    }

    return { sources, warnings };
}

function readCharacterField(character, field) {
    const preferred = character?.data?.[field];
    const fallback = character?.[field];
    return normalizeOptionalString(preferred ?? fallback);
}

function findCharacterByAvatar(context, characterKey) {
    if (!characterKey || !Array.isArray(context?.characters)) return null;
    return context.characters.find(character => (
        character?.avatar === characterKey
        || character?.data?.avatar === characterKey
    )) || null;
}

function normalizeMesId(value, chat) {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed >= 0) {
        return Array.isArray(chat) && parsed >= chat.length ? null : parsed;
    }
    return null;
}

function normalizeOptionalString(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizePositiveInteger(value, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.max(1, Math.floor(parsed));
}

function buildSourceId(...parts) {
    return parts
        .map(part => String(part ?? '').trim().replace(/[^a-zA-Z0-9_.:-]+/g, '-'))
        .filter(Boolean)
        .join(':');
}

function fingerprintSources(sources) {
    return fingerprintText(
        sources.map(source => `${source.id}:${source.contentHash}`).join('|'),
    );
}

function fingerprintText(value) {
    let hash = 0x811c9dc5;
    const source = String(value || '');
    for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

function uniqueStrings(values) {
    return [...new Set(values.filter(value => typeof value === 'string' && value.trim()))];
}
