import { buildProfileKey, resolveCharacterKey } from './character-resolver.js';
import { buildCardId, buildChildCharacterId } from './character-library-schema.js';
import { getActiveScenePresetForCard } from './character-scene-editor.js';

/**
 * Resolve an ordered, identity-safe sceneCharacters[] collection. Stable child
 * IDs are the dedupe key; multiple children from one card may therefore share
 * the same compatibility characterKey without collapsing into one profile.
 */
export function resolveSceneCharacters(context, mesId, options = {}) {
    if (!context) return [];
    const contextCharacters = Array.isArray(context.characters) ? context.characters : [];
    const settings = options.settings || {};
    const library = getLibrary(settings);
    const activeCharacterKey = options.characterKey !== undefined
        ? options.characterKey
        : resolveCharacterKey(context, mesId);
    const activeCardId = activeCharacterKey ? buildCardId(activeCharacterKey) : null;
    const scenePreset = activeCardId
        ? getActiveScenePresetForCard(library, activeCardId, options.scenePresetId)
        : null;
    const bindings = Array.isArray(scenePreset?.characterBindings)
        ? scenePreset.characterBindings.filter(binding => binding?.enabled !== false)
        : [];
    const bindingByCharacterId = new Map(bindings.map(binding => [binding.characterId, binding]));
    const bindingsByCardId = new Map();
    for (const binding of bindings) {
        const asset = library.characters?.[binding.characterId];
        const cardId = asset?.cardId;
        if (!cardId) continue;
        if (!bindingsByCardId.has(cardId)) bindingsByCardId.set(cardId, []);
        bindingsByCardId.get(cardId).push(binding);
    }

    const text = buildSceneText(context, mesId, options.text);
    const excluded = new Set([
        ...(Array.isArray(scenePreset?.excludedCharacterIds) ? scenePreset.excludedCharacterIds : []),
        ...(Array.isArray(options.excludedCharacterIds) ? options.excludedCharacterIds : []),
        ...(Array.isArray(options.excludedCharacterKeys) ? options.excludedCharacterKeys : []),
    ].map(value => String(value || '')).filter(Boolean));
    const resolved = [];
    const seen = new Set();

    const pushDescriptor = descriptor => {
        if (!descriptor?.characterId || seen.has(descriptor.characterId)) return;
        if (excluded.has(descriptor.characterId) || excluded.has(descriptor.characterKey)) return;
        seen.add(descriptor.characterId);
        resolved.push(descriptor);
    };

    const pushAsset = (characterId, reason, matchedName = '', explicitBinding = null) => {
        const asset = library.characters?.[characterId];
        const binding = explicitBinding || bindingByCharacterId.get(characterId) || null;
        if (!asset) {
            pushDescriptor({
                characterId: String(characterId || ''),
                characterKey: null,
                profileKey: '',
                cardId: null,
                displayName: String(characterId || ''),
                reason,
                matchedName: matchedName || '',
                outfitId: binding?.outfitId || null,
                poseId: binding?.poseId || null,
                scenePresetId: scenePreset?.id || null,
                groupPoseId: scenePreset?.groupPoseId || null,
                missing: true,
            });
            return;
        }
        const cardLink = findCardLink(library, asset);
        const profileKey = getAssetProfileKey(asset);
        const characterKey = profileKey.startsWith('character:')
            ? profileKey.slice('character:'.length)
            : (cardLink?.avatar || null);
        pushDescriptor({
            characterId,
            characterKey,
            profileKey,
            cardId: asset.cardId || cardLink?.cardId || null,
            displayName: String(asset.displayName || matchedName || characterId),
            aliases: Array.isArray(asset.aliases) ? [...asset.aliases] : [],
            reason,
            matchedName: matchedName || '',
            outfitId: binding?.outfitId || null,
            poseId: binding?.poseId || null,
            scenePresetId: scenePreset?.id || null,
            groupPoseId: scenePreset?.groupPoseId || null,
            missing: false,
        });
    };

    const pushAvatar = (avatar, reason, matchedName = '') => {
        const characterKey = String(avatar || '');
        if (!characterKey) return;
        const cardId = buildCardId(characterKey);
        const cardLink = library.cardLinks?.[cardId];
        const selectedBindings = bindingsByCardId.get(cardId) || [];
        if (scenePreset?.cardId === cardId && selectedBindings.length === 0) return;
        const characterIds = selectedBindings.length > 0
            ? selectedBindings.map(binding => binding.characterId)
            : (Array.isArray(cardLink?.characterIds) ? cardLink.characterIds : []);
        if (characterIds.length > 0) {
            for (const characterId of characterIds) {
                pushAsset(characterId, reason, matchedName, bindingByCharacterId.get(characterId));
            }
            return;
        }

        const contextCharacter = contextCharacters.find(item => item?.avatar === characterKey) || null;
        const profileKey = buildProfileKey(characterKey);
        const profile = settings.characterProfiles?.[profileKey] || {};
        pushDescriptor({
            characterId: buildChildCharacterId(characterKey, 'primary'),
            characterKey,
            profileKey,
            cardId,
            displayName: String(profile.displayName || contextCharacter?.name || matchedName || characterKey),
            aliases: Array.isArray(profile.aliases) ? [...profile.aliases] : [],
            reason,
            matchedName: matchedName || '',
            outfitId: null,
            poseId: null,
            scenePresetId: scenePreset?.id || null,
            groupPoseId: scenePreset?.groupPoseId || null,
            missing: false,
        });
    };

    for (const binding of bindings) {
        if (binding?.characterId) pushAsset(binding.characterId, 'scene-preset', '', binding);
    }

    pushAvatar(activeCharacterKey, 'message-owner');

    for (const contextCharacter of scenePreset ? [] : contextCharacters) {
        if (!contextCharacter?.avatar) continue;
        const cardId = buildCardId(contextCharacter.avatar);
        if (scenePreset && cardId !== activeCardId) continue;
        const cardLink = library.cardLinks?.[cardId];
        let matchedChild = false;
        for (const characterId of cardLink?.characterIds || []) {
            const asset = library.characters?.[characterId];
            const aliases = [asset?.displayName, ...(asset?.aliases || [])]
                .filter(isUsableAlias);
            const matched = aliases.find(alias => containsName(text, alias));
            if (!matched) continue;
            matchedChild = true;
            pushAsset(characterId, 'mentioned-in-scene', matched);
        }
        if (matchedChild) continue;

        const profile = settings.characterProfiles?.[buildProfileKey(contextCharacter.avatar)] || {};
        const aliases = [
            contextCharacter.name,
            profile.displayName,
            ...(Array.isArray(profile.aliases) ? profile.aliases : []),
        ].filter(isUsableAlias);
        const matched = aliases.find(alias => containsName(text, alias));
        if (matched) pushAvatar(contextCharacter.avatar, 'mentioned-in-scene', matched);
    }

    for (const requested of options.manualCharacterIds || []) {
        pushAsset(requested, 'manual');
    }
    for (const requested of options.manualCharacterKeys || []) {
        if (library.characters?.[requested]) pushAsset(requested, 'manual');
        else pushAvatar(requested, 'manual');
    }

    return resolved;
}

/**
 * Resolve the profile source for one scene character. Legacy profileRef stays
 * authoritative; native child assets may own Character Memory and bindings.
 */
export function resolveSceneCharacterProfile(settings, sceneCharacter = {}) {
    const library = getLibrary(settings);
    const asset = sceneCharacter.characterId
        ? library.characters?.[sceneCharacter.characterId] || null
        : null;
    const profileKey = sceneCharacter.profileKey
        || getAssetProfileKey(asset)
        || (!asset && sceneCharacter.characterKey
            ? buildProfileKey(sceneCharacter.characterKey)
            : '');
    const legacyProfile = profileKey
        ? settings?.characterProfiles?.[profileKey] || null
        : null;
    if (legacyProfile) return { profile: legacyProfile, profileKey, asset };
    if (!asset) return { profile: null, profileKey: '', asset: null };

    const approved = isPlainObject(asset.approvedFacts) ? asset.approvedFacts : null;
    const characterMemory = isPlainObject(asset.characterMemory)
        ? asset.characterMemory
        : (approved ? {
            version: 1,
            revision: Number(asset.revision) || 0,
            approved,
            lockedPaths: [],
        } : null);
    return {
        profile: {
            enabled: asset.enabled !== false,
            displayName: asset.displayName || '',
            aliases: Array.isArray(asset.aliases) ? asset.aliases : [],
            characterMemory,
            loraBindings: Array.isArray(asset.loraBindings) ? asset.loraBindings : [],
            promptLorebooks: Array.isArray(asset.promptLorebooks) ? asset.promptLorebooks : [],
        },
        profileKey: `library:${sceneCharacter.characterId}`,
        asset,
    };
}

export function resolveSceneCharacterAssets(settings, sceneCharacter = {}) {
    const library = getLibrary(settings);
    return {
        characterAsset: sceneCharacter.characterId
            ? library.characters?.[sceneCharacter.characterId] || null
            : null,
        outfit: sceneCharacter.outfitId
            ? library.outfits?.[sceneCharacter.outfitId] || null
            : null,
        pose: sceneCharacter.poseId
            ? library.poses?.[sceneCharacter.poseId] || null
            : null,
        groupPose: sceneCharacter.groupPoseId
            ? library.poses?.[sceneCharacter.groupPoseId] || null
            : null,
    };
}

function getLibrary(settings) {
    return isPlainObject(settings?.characterLibrary) ? settings.characterLibrary : {};
}

function findCardLink(library, asset) {
    if (asset?.cardId && library.cardLinks?.[asset.cardId]) {
        return library.cardLinks[asset.cardId];
    }
    return Object.values(library.cardLinks || {}).find(link => (
        Array.isArray(link?.characterIds) && link.characterIds.includes(asset?.id)
    )) || null;
}

function getAssetProfileKey(asset) {
    return asset?.profileRef?.type === 'character-profile'
        ? String(asset.profileRef.key || '')
        : '';
}

function buildSceneText(context, mesId, explicitText) {
    if (typeof explicitText === 'string' && explicitText.trim()) return explicitText;
    const numericMesId = Number(mesId);
    const message = Number.isInteger(numericMesId) ? context.chat?.[numericMesId] : null;
    return String(message?.mes || message?.text || '');
}

function isUsableAlias(value) {
    return typeof value === 'string' && value.trim().length >= 2;
}

function containsName(text, name) {
    const source = String(text || '').toLocaleLowerCase();
    const needle = String(name || '').trim().toLocaleLowerCase();
    if (!needle) return false;
    const index = source.indexOf(needle);
    if (index < 0) return false;
    const before = index === 0 ? '' : source[index - 1];
    const after = index + needle.length >= source.length ? '' : source[index + needle.length];
    return !isWordCharacter(before) && !isWordCharacter(after);
}

function isWordCharacter(value) {
    return Boolean(value && /[\p{L}\p{N}_]/u.test(value));
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
