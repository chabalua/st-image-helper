/**
 * Image Helper v46 — Character Resolver
 * Resolves the current character identity from SillyTavern context.
 *
 * Character identity uses .avatar as the stable key (not display name),
 * since display names can be changed by the user at any time.
 *
 * Group chats resolve identity from message-level original_avatar;
 * solo chats use the top-level characterId index.
 */

import { getSettings } from './store.js';
import { EVENTS } from './constants.js';
import { emit } from './events.js';

// ─── Key prefix for characterProfiles storage ────────────────────────
const PROFILE_KEY_PREFIX = 'character:';

/**
 * Resolve the stable character key (avatar filename) for image generation.
 *
 * Resolution strategy:
 * - Solo chat: context.characters[context.characterId]?.avatar
 * - Group chat with explicit mesId: context.chat[mesId]?.original_avatar
 * - Group chat without mesId: last message's original_avatar
 * - Returns null on any ambiguity or missing data (fail-closed)
 *
 * @param {object} context - SillyTavern context from getContext()
 * @param {number} [mesId] - Optional message index to resolve speaker from
 * @returns {string|null} Character avatar key, or null if unresolvable
 */
export function resolveCharacterKey(context, mesId) {
    if (!context) return null;

    const isGroupChat = !!context.groupId;

    if (!isGroupChat) {
        // Solo chat — use characterId index
        return _resolveFromSoloChat(context);
    }

    // Group chat — resolve from message
    if (typeof mesId === 'number' && Number.isFinite(mesId)) {
        return _resolveFromGroupMessage(context, mesId);
    }

    // Group chat, no mesId — ambiguous, fail closed
    return null;
}

/**
 * Resolve character profile from settings for a given context + message.
 *
 * @param {object} context - SillyTavern context
 * @param {number} [mesId] - Optional message index
 * @returns {{ characterKey: string|null, displayName: string, profile: object|null }}
 */
export function resolveCharacterProfile(context, mesId) {
    const characterKey = resolveCharacterKey(context, mesId);
    const displayName = getCharacterDisplayName(context, characterKey);

    if (!characterKey) {
        return { characterKey: null, displayName, profile: null };
    }

    const settings = getSettings();
    const profileKey = `${PROFILE_KEY_PREFIX}${characterKey}`;
    const profiles = settings.characterProfiles || {};
    const profile = profiles[profileKey] || null;

    emit(EVENTS.CHARACTER_RESOLVED, { characterKey, displayName, profile });

    return { characterKey, displayName, profile };
}

/**
 * Get the display name for a character by its avatar key.
 *
 * Searches context.characters for a matching .avatar property.
 * Falls back to the avatar key itself (which is at least a filename).
 *
 * @param {object} context - SillyTavern context
 * @param {string|null} characterKey - The avatar-based character key
 * @returns {string} Display name, or the characterKey as fallback, or 'Unknown'
 */
export function getCharacterDisplayName(context, characterKey) {
    if (!characterKey) return 'Unknown';
    if (!context || !Array.isArray(context.characters)) return characterKey;

    const match = context.characters.find(c => c && c.avatar === characterKey);
    return match?.name || characterKey;
}

/**
 * Build the storage key used in characterProfiles for a given avatar.
 *
 * @param {string} avatarKey - The character's .avatar value
 * @returns {string} Prefixed profile key, e.g. "character:some_avatar.png"
 */
export function buildProfileKey(avatarKey) {
    if (!avatarKey || typeof avatarKey !== 'string') return '';
    return `${PROFILE_KEY_PREFIX}${avatarKey}`;
}

/**
 * List all character keys that have profiles in current settings.
 *
 * @returns {Array<{ profileKey: string, avatarKey: string, displayName: string }>}
 */
export function listProfiledCharacters(context) {
    const settings = getSettings();
    const profiles = settings.characterProfiles || {};
    const result = [];

    for (const profileKey of Object.keys(profiles)) {
        if (!profileKey.startsWith(PROFILE_KEY_PREFIX)) continue;
        const avatarKey = profileKey.slice(PROFILE_KEY_PREFIX.length);
        const displayName = getCharacterDisplayName(context, avatarKey);
        result.push({ profileKey, avatarKey, displayName });
    }

    return result;
}

// ─── Private helpers ──────────────────────────────────────────────────

/**
 * Solo chat resolution: use context.characterId to index into characters[].
 * @param {object} context
 * @returns {string|null}
 */
function _resolveFromSoloChat(context) {
    const charId = context.characterId;
    if (charId == null || charId < 0) return null;
    if (!Array.isArray(context.characters)) return null;

    const char = context.characters[charId];
    if (!char || !char.avatar) return null;

    return char.avatar;
}

/**
 * Group chat resolution with explicit message index.
 * @param {object} context
 * @param {number} mesId
 * @returns {string|null}
 */
function _resolveFromGroupMessage(context, mesId) {
    const chat = context.chat;
    if (!Array.isArray(chat)) return null;
    if (mesId < 0 || mesId >= chat.length) return null;

    const message = chat[mesId];
    if (!message) return null;

    // Skip user messages — they don't have character identity
    if (message.is_user) return null;

    const avatar = message.original_avatar;
    if (!avatar || typeof avatar !== 'string') return null;

    return avatar;
}

