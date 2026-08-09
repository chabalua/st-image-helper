import {
    buildCardId,
    buildChildCharacterId,
    createCardCharacterLink,
    createLibraryCharacter,
    createScenePreset,
} from './character-library-schema.js';
import { deepClone } from './schema.js';

/**
 * Build the one-screen G4 workspace without mutating settings. Active preset
 * order wins; automatically detected characters are appended once.
 */
export function buildSceneWorkspace(settings = {}, detectedCharacters = [], options = {}) {
    const library = isPlainObject(settings.characterLibrary)
        ? settings.characterLibrary
        : {};
    const cardId = String(options.cardId || '').trim() || null;
    const characterKey = String(options.characterKey || '').trim() || null;
    const activeScenePreset = cardId
        ? getActiveScenePresetForCard(library, cardId)
        : null;
    const bindings = Array.isArray(activeScenePreset?.characterBindings)
        ? activeScenePreset.characterBindings
        : [];
    const excluded = new Set(activeScenePreset?.excludedCharacterIds || []);
    const detectedById = new Map(
        detectedCharacters
            .filter(item => item?.characterId)
            .map(item => [item.characterId, item]),
    );
    const rows = [];
    const seen = new Set();

    const pushRow = (characterId, binding = null, descriptor = null) => {
        if (!characterId || seen.has(characterId)) return;
        const asset = library.characters?.[characterId] || null;
        const rowCardId = descriptor?.cardId || asset?.cardId || null;
        if (!cardId || rowCardId !== cardId) return;
        seen.add(characterId);
        const profileKey = descriptor?.profileKey
            || (asset?.profileRef?.type === 'character-profile' ? asset.profileRef.key : '');
        const characterKey = descriptor?.characterKey
            || (profileKey.startsWith('character:') ? profileKey.slice('character:'.length) : null);
        rows.push({
            characterId,
            characterKey,
            profileKey,
            cardId: rowCardId,
            displayName: String(descriptor?.displayName || asset?.displayName || characterId),
            reason: descriptor?.reason || (binding ? 'scene-preset' : 'library'),
            enabled: binding?.enabled !== false && !excluded.has(characterId),
            outfitId: null,
            poseId: null,
            missing: Boolean(descriptor?.missing || !asset),
            sourceType: asset?.source?.type || 'image-helper',
            sourceBookName: String(asset?.source?.raw?.bookName || ''),
            sourceEntryUid: asset?.source?.raw?.entryUid ?? null,
            sourcePreview: String(asset?.positivePrompt || ''),
        });
    };

    for (const binding of bindings) {
        if (!binding?.characterId) continue;
        pushRow(binding.characterId, binding, detectedById.get(binding.characterId));
    }
    for (const descriptor of detectedCharacters) {
        pushRow(descriptor?.characterId, null, descriptor);
    }
    return {
        library,
        cardId,
        characterKey,
        activeScenePreset,
        rows,
        characters: Object.values(library.characters || {})
            .filter(character => character?.cardId === cardId),
        outfits: Object.values(library.outfits || {}),
        poses: Object.values(library.poses || {}),
        scenePresets: Object.values(library.scenePresets || {})
            .filter(scene => scene?.cardId === cardId),
    };
}

export function createLocalScenePreset(library = {}, rows = [], options = {}) {
    const id = options.id || createLocalScenePresetId(library, options.now);
    const displayName = String(options.displayName || nextSceneName(library)).trim();
    return createScenePreset({
        id,
        displayName,
        cardId: options.cardId || null,
        characterKey: options.characterKey || null,
        characterBindings: rows.map(row => ({
            characterId: row.characterId,
            enabled: row.enabled !== false,
        })),
        excludedCharacterIds: rows
            .filter(row => row.enabled === false)
            .map(row => row.characterId),
        lorebookSelections: Array.isArray(options.lorebookSelections)
            ? options.lorebookSelections
            : [],
        groupPoseId: null,
        source: {
            type: 'image-helper',
            originalId: null,
            originalName: null,
            importedAt: new Date(options.now || Date.now()).toISOString(),
            raw: {},
        },
    });
}

/**
 * Remove a character from one scene without deleting its reusable library
 * asset, Character Memory, or LoRA bindings.
 */
export function removeSceneCharacterBinding(scenePreset, characterId) {
    const next = createScenePreset(deepClone(scenePreset));
    next.characterBindings = next.characterBindings
        .filter(binding => binding?.characterId !== characterId);
    next.excludedCharacterIds = next.excludedCharacterIds
        .filter(id => id !== characterId);
    return next;
}

/** Stable child asset ID for an entry embedded in a Character Card lorebook. */
export function buildLorebookEntryCharacterId(avatar, bookId, entryUid) {
    const uid = String(entryUid ?? '').trim();
    if (!uid) throw new TypeError('[ih46] Lorebook entry uid must not be empty.');
    return buildChildCharacterId(avatar, `lorebook:${String(bookId || 'embedded')}:${uid}`);
}

/**
 * Create or refresh a card-owned character asset from an embedded lorebook
 * entry. Existing review data, LoRA bindings, and unknown fields are kept.
 */
export function upsertLorebookEntryCharacter(library = {}, input = {}) {
    const avatar = String(input.avatar || input.characterKey || '').trim();
    if (!avatar) throw new TypeError('[ih46] Card avatar must not be empty.');
    const entry = isPlainObject(input.entry) ? input.entry : {};
    const bookId = String(input.bookId || input.bookName || 'embedded').trim();
    const characterId = buildLorebookEntryCharacterId(avatar, bookId, entry.uid);
    const cardId = buildCardId(avatar);
    const next = deepClone(library);
    next.characters ||= {};
    next.cardLinks ||= {};

    const existing = isPlainObject(next.characters[characterId])
        ? next.characters[characterId]
        : null;
    const displayName = String(
        entry.comment
        || entry.key?.[0]
        || `Entry #${entry.uid}`,
    ).trim();
    const aliases = [...new Set([
        ...(Array.isArray(existing?.aliases) ? existing.aliases : []),
        ...(Array.isArray(entry.key) ? entry.key : []),
        ...(Array.isArray(entry.secondaryKey) ? entry.secondaryKey : []),
    ].map(value => String(value || '').trim()).filter(Boolean))];
    next.characters[characterId] = createLibraryCharacter({
        ...(existing || {}),
        id: characterId,
        cardId,
        enabled: existing?.enabled !== false,
        displayName: displayName || existing?.displayName || characterId,
        aliases,
        positivePrompt: String(entry.content || existing?.positivePrompt || '').trim(),
        source: {
            ...(isPlainObject(existing?.source) ? existing.source : {}),
            type: 'embedded-lorebook-entry',
            originalId: `${bookId}#${entry.uid}`,
            originalName: displayName,
            raw: {
                ...(isPlainObject(existing?.source?.raw) ? existing.source.raw : {}),
                characterKey: avatar,
                bookId,
                bookName: String(input.bookName || bookId),
                entryUid: entry.uid,
            },
        },
    });

    const existingLink = isPlainObject(next.cardLinks[cardId])
        ? next.cardLinks[cardId]
        : {};
    next.cardLinks[cardId] = createCardCharacterLink({
        ...existingLink,
        avatar,
        characterIds: [...new Set([
            ...(Array.isArray(existingLink.characterIds) ? existingLink.characterIds : []),
            characterId,
        ])],
        primaryCharacterId: existingLink.primaryCharacterId || null,
    });

    return { library: next, characterId, cardId };
}

export function patchSceneCharacterBinding(scenePreset, characterId, patch = {}) {
    const next = createScenePreset(deepClone(scenePreset));
    const index = next.characterBindings.findIndex(item => item?.characterId === characterId);
    const current = index >= 0
        ? next.characterBindings[index]
        : { characterId, enabled: true, outfitId: null, poseId: null };
    const binding = {
        ...current,
        ...deepClone(patch),
        characterId,
    };
    if ('outfitId' in patch) binding.outfitId = patch.outfitId || null;
    if ('poseId' in patch) binding.poseId = patch.poseId || null;
    if ('enabled' in patch) binding.enabled = patch.enabled !== false;
    if (index >= 0) next.characterBindings[index] = binding;
    else next.characterBindings.push(binding);

    const excluded = new Set(next.excludedCharacterIds || []);
    if (binding.enabled === false) excluded.add(characterId);
    else excluded.delete(characterId);
    next.excludedCharacterIds = [...excluded];
    return next;
}

export function patchSceneGroupPose(scenePreset, groupPoseId) {
    return createScenePreset({
        ...deepClone(scenePreset),
        groupPoseId: groupPoseId || null,
    });
}

export function patchSceneLorebookSelection(scenePreset, lorebook, patch = {}) {
    const next = createScenePreset(deepClone(scenePreset));
    const identity = normalizeLorebookIdentity(lorebook);
    if (!identity.name) return next;
    const index = next.lorebookSelections.findIndex(item => sameLorebook(item, identity));
    const current = index >= 0
        ? next.lorebookSelections[index]
        : {
            id: identity.id,
            name: identity.name,
            sourceType: identity.sourceType,
            characterKey: identity.characterKey,
            bookId: identity.bookId,
            enabled: true,
            entryOverrides: {},
        };
    const nextOverrides = isPlainObject(patch.entryOverrides)
        ? patch.entryOverrides
        : current.entryOverrides;
    const selection = {
        ...deepClone(current),
        ...deepClone(typeof lorebook === 'object' ? lorebook : {}),
        ...deepClone(patch),
        id: identity.id || current.id || '',
        name: identity.name,
        sourceType: identity.sourceType || current.sourceType || 'world-info',
        characterKey: identity.characterKey || current.characterKey || null,
        bookId: identity.bookId || current.bookId || identity.name,
        enabled: patch.enabled !== undefined ? patch.enabled !== false : current.enabled !== false,
        entryOverrides: Object.fromEntries(
            Object.entries(isPlainObject(nextOverrides) ? nextOverrides : {})
                .filter(([, enabled]) => typeof enabled === 'boolean')
                .map(([uid, enabled]) => [String(uid), enabled]),
        ),
    };
    if (index >= 0) next.lorebookSelections[index] = selection;
    else next.lorebookSelections.push(selection);
    return next;
}

export function patchSceneLorebookEntry(scenePreset, lorebook, entryUid, enabled) {
    const identity = normalizeLorebookIdentity(lorebook);
    const current = getSceneLorebookSelection(scenePreset, identity);
    const entryOverrides = {
        ...(isPlainObject(current?.entryOverrides) ? current.entryOverrides : {}),
        [String(entryUid)]: enabled !== false,
    };
    return patchSceneLorebookSelection(scenePreset, identity, {
        enabled: true,
        entryOverrides,
    });
}

export function patchSceneLorebookEntries(scenePreset, lorebook, entryUids, enabled) {
    let next = createScenePreset(deepClone(scenePreset));
    for (const uid of entryUids || []) {
        if (uid === null || uid === undefined) continue;
        next = patchSceneLorebookEntry(next, lorebook, uid, enabled);
    }
    return next;
}

export function getSceneLorebookSelection(scenePreset, lorebook) {
    const identity = normalizeLorebookIdentity(lorebook);
    return (scenePreset?.lorebookSelections || []).find(item => sameLorebook(item, identity)) || null;
}

export function saveScenePreset(library = {}, scenePreset) {
    const next = deepClone(library);
    next.scenePresets ||= {};
    const prepared = createScenePreset(scenePreset);
    next.scenePresets[prepared.id] = prepared;
    next.activeScenePresetId = prepared.id;
    next.activeScenePresetByCard ||= {};
    if (prepared.cardId) next.activeScenePresetByCard[prepared.cardId] = prepared.id;
    return next;
}

export function activateScenePreset(library = {}, scenePresetId, cardId = null) {
    const next = deepClone(library);
    const validSceneId = scenePresetId && next.scenePresets?.[scenePresetId]
        ? scenePresetId
        : null;
    next.activeScenePresetId = validSceneId;
    next.activeScenePresetByCard ||= {};
    if (cardId) {
        if (validSceneId) next.activeScenePresetByCard[cardId] = validSceneId;
        else delete next.activeScenePresetByCard[cardId];
    }
    return next;
}

export function deleteScenePreset(library = {}, scenePresetId) {
    const next = deepClone(library);
    if (isPlainObject(next.scenePresets)) delete next.scenePresets[scenePresetId];
    if (next.activeScenePresetId === scenePresetId) next.activeScenePresetId = null;
    if (isPlainObject(next.activeScenePresetByCard)) {
        for (const [cardId, activeId] of Object.entries(next.activeScenePresetByCard)) {
            if (activeId === scenePresetId) delete next.activeScenePresetByCard[cardId];
        }
    }
    return next;
}

export function getActiveScenePresetForCard(library = {}, cardId, explicitId) {
    const normalizedCardId = String(cardId || '').trim();
    if (!normalizedCardId) return null;
    const sceneId = explicitId !== undefined
        ? explicitId
        : library.activeScenePresetByCard?.[normalizedCardId];
    if (!sceneId) return null;
    const scene = library.scenePresets?.[sceneId] || null;
    return scene?.cardId === normalizedCardId ? scene : null;
}

export function createLocalScenePresetId(library = {}, now = Date.now()) {
    const base = `scene:local:${Number(now).toString(36)}`;
    let id = base;
    let suffix = 2;
    while (library.scenePresets?.[id]) id = `${base}-${suffix++}`;
    return id;
}

function nextSceneName(library) {
    const used = new Set(
        Object.values(library.scenePresets || {})
            .map(item => String(item?.displayName || '').trim()),
    );
    let index = 1;
    while (used.has(`Bộ cảnh ${index}`)) index++;
    return `Bộ cảnh ${index}`;
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeLorebookIdentity(lorebook) {
    const source = typeof lorebook === 'string' ? { name: lorebook } : (lorebook || {});
    const name = String(source.name ?? source.bookName ?? '').trim();
    const sourceType = String(source.sourceType || 'world-info');
    const characterKey = source.characterKey ? String(source.characterKey) : null;
    const bookId = String(source.bookId || name);
    const id = String(source.id || (
        sourceType === 'embedded-character-card'
            ? `embedded:${characterKey || 'unknown'}:${bookId}`
            : `world:${name.toLocaleLowerCase()}`
    ));
    return { id, name, sourceType, characterKey, bookId };
}

function sameLorebook(selection, identity) {
    const current = normalizeLorebookIdentity(selection);
    return current.id === identity.id || (
        current.sourceType === identity.sourceType
        && current.characterKey === identity.characterKey
        && current.bookId === identity.bookId
    );
}
