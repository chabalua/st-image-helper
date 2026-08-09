/**
 * Pure, idempotent bridge from legacy characterProfiles to the additive asset
 * library. It creates references rather than copies, keeping legacy profiles as
 * the single source of truth until the later runtime migration milestone.
 */

import {
    buildCardId,
    buildChildCharacterId,
    createCardCharacterLink,
    createDefaultCharacterLibrary,
    createLibraryCharacter,
} from './character-library-schema.js';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value) {
    if (Array.isArray(value)) {
        return value.map(cloneValue);
    }
    if (isPlainObject(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
    }
    return value;
}

function prepareLibrary(value) {
    const library = isPlainObject(value) ? cloneValue(value) : {};
    const defaults = createDefaultCharacterLibrary();

    if (!Object.hasOwn(library, 'version')) {
        library.version = defaults.version;
    }
    if (!Object.hasOwn(library, 'activeScenePresetId')) {
        library.activeScenePresetId = defaults.activeScenePresetId;
    }
    if (!isPlainObject(library.activeScenePresetByCard)) {
        library.activeScenePresetByCard = {};
    }
    for (const collection of ['characters', 'outfits', 'poses', 'scenePresets', 'cardLinks']) {
        if (!isPlainObject(library[collection])) {
            library[collection] = {};
        }
    }
    return library;
}

function legacyAvatar(profileKey) {
    const prefix = 'character:';
    if (!profileKey.startsWith(prefix)) {
        return null;
    }
    const avatar = profileKey.slice(prefix.length).trim();
    return avatar || null;
}

/**
 * @param {object} input
 * @returns {{settings: object, report: object}}
 */
export function migrateCharacterLibrarySettings(input) {
    const settings = isPlainObject(input) ? cloneValue(input) : {};
    const library = prepareLibrary(settings.characterLibrary);
    const profiles = isPlainObject(settings.characterProfiles) ? settings.characterProfiles : {};
    const report = {
        examinedProfiles: 0,
        addedCharacters: 0,
        addedCardLinks: 0,
        updatedCardLinks: 0,
        skippedProfiles: 0,
    };

    for (const [profileKey, profile] of Object.entries(profiles)) {
        report.examinedProfiles += 1;
        const avatar = legacyAvatar(profileKey);
        if (!avatar || !isPlainObject(profile)) {
            report.skippedProfiles += 1;
            continue;
        }

        const cardId = buildCardId(avatar);
        const characterId = buildChildCharacterId(avatar, 'primary');
        if (!Object.hasOwn(library.characters, characterId)) {
            library.characters[characterId] = createLibraryCharacter({
                id: characterId,
                cardId,
                displayName: String(profile.displayName || avatar),
                profileRef: {
                    type: 'character-profile',
                    key: profileKey,
                },
                source: {
                    type: 'image-helper-legacy-profile',
                    originalId: profileKey,
                    originalName: String(profile.displayName || avatar),
                    raw: {},
                },
            });
            report.addedCharacters += 1;
        }

        if (!Object.hasOwn(library.cardLinks, cardId)) {
            library.cardLinks[cardId] = createCardCharacterLink({
                avatar,
                characterIds: [characterId],
                primaryCharacterId: characterId,
                source: {
                    type: 'image-helper-legacy-profile',
                    originalId: profileKey,
                    originalName: String(profile.displayName || avatar),
                    raw: {},
                },
            });
            report.addedCardLinks += 1;
            continue;
        }

        const currentLink = library.cardLinks[cardId];
        if (!isPlainObject(currentLink)) {
            report.skippedProfiles += 1;
            continue;
        }
        const characterIds = Array.isArray(currentLink.characterIds) ? [...currentLink.characterIds] : [];
        let changed = false;
        if (!characterIds.includes(characterId)) {
            characterIds.push(characterId);
            changed = true;
        }
        if (!Array.isArray(currentLink.characterIds)) {
            changed = true;
        }
        if (changed) {
            currentLink.characterIds = characterIds;
            report.updatedCardLinks += 1;
        }
        if (!currentLink.primaryCharacterId) {
            currentLink.primaryCharacterId = characterId;
        }
    }

    settings.characterLibrary = library;
    return { settings, report };
}

/**
 * Store-facing adapter that preserves the live settings object identity.
 * @param {object} settings
 * @returns {object} migration report
 */
export function normalizeCharacterLibrarySettings(settings) {
    if (!isPlainObject(settings)) {
        throw new TypeError('[ih46] Settings must be an object.');
    }
    const result = migrateCharacterLibrarySettings(settings);
    settings.characterLibrary = result.settings.characterLibrary;
    return result.report;
}
