/**
 * Additive asset-library contracts for characters, outfits, poses, and scenes.
 * Runtime resolution remains separate so the legacy characterProfiles store can
 * stay authoritative throughout the staged migration.
 */

export const CHARACTER_LIBRARY_VERSION = 1;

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

function requireSegment(value, label) {
    const segment = String(value ?? '').trim();
    if (!segment) {
        throw new TypeError(`[ih46] ${label} must be a non-empty string.`);
    }
    return segment;
}

function requireId(input) {
    return requireSegment(input?.id, 'Asset id');
}

function createSourceMetadata(source) {
    const safeSource = isPlainObject(source) ? cloneValue(source) : {};
    const metadata = {
        type: 'image-helper',
        originalId: null,
        originalName: null,
        importedAt: null,
        raw: {},
        ...safeSource,
    };
    metadata.raw = isPlainObject(safeSource.raw) ? safeSource.raw : {};
    return metadata;
}

/**
 * Stable card identifier derived from SillyTavern's avatar key.
 * @param {string} avatar
 * @returns {string}
 */
export function buildCardId(avatar) {
    return `card:${encodeURIComponent(requireSegment(avatar, 'Card avatar'))}`;
}

/**
 * Stable child-character identifier. Display names are deliberately excluded.
 * @param {string} avatar
 * @param {string} childId
 * @returns {string}
 */
export function buildChildCharacterId(avatar, childId = 'primary') {
    return `${buildCardId(avatar)}/character:${encodeURIComponent(requireSegment(childId, 'Child character id'))}`;
}

export function createDefaultCharacterLibrary() {
    return {
        version: CHARACTER_LIBRARY_VERSION,
        activeScenePresetId: null,
        activeScenePresetByCard: {},
        characters: {},
        outfits: {},
        poses: {},
        scenePresets: {},
        cardLinks: {},
    };
}

export function createLibraryCharacter(input = {}) {
    const safeInput = isPlainObject(input) ? cloneValue(input) : {};
    const character = {
        enabled: true,
        displayName: '',
        aliases: [],
        approvedFacts: [],
        positivePrompt: '',
        negativePrompt: '',
        imageRefs: [],
        loraBindingIds: [],
        loraBindings: [],
        characterMemory: null,
        profileRef: null,
        source: createSourceMetadata(),
        ...safeInput,
    };
    character.id = requireId(safeInput);
    character.type = 'character';
    character.cardId = safeInput.cardId ? requireSegment(safeInput.cardId, 'Card id') : null;
    character.aliases = Array.isArray(safeInput.aliases) ? safeInput.aliases : [];
    character.approvedFacts = Array.isArray(safeInput.approvedFacts) ? safeInput.approvedFacts : [];
    character.imageRefs = Array.isArray(safeInput.imageRefs) ? safeInput.imageRefs : [];
    character.loraBindingIds = Array.isArray(safeInput.loraBindingIds) ? safeInput.loraBindingIds : [];
    character.loraBindings = Array.isArray(safeInput.loraBindings) ? safeInput.loraBindings : [];
    character.characterMemory = isPlainObject(safeInput.characterMemory) ? safeInput.characterMemory : null;
    character.profileRef = isPlainObject(safeInput.profileRef) ? safeInput.profileRef : null;
    character.source = createSourceMetadata(safeInput.source);
    return character;
}

export function createLibraryOutfit(input = {}) {
    const safeInput = isPlainObject(input) ? cloneValue(input) : {};
    const parts = isPlainObject(safeInput.parts) ? safeInput.parts : {};
    const outfit = {
        displayName: '',
        aliases: [],
        ownerCharacterId: null,
        parts: {
            upperFront: '',
            lowerFront: '',
            upperBack: '',
            lowerBack: '',
        },
        positivePrompt: '',
        negativePrompt: '',
        imageRefs: [],
        source: createSourceMetadata(),
        ...safeInput,
    };
    outfit.id = requireId(safeInput);
    outfit.type = 'outfit';
    outfit.aliases = Array.isArray(safeInput.aliases) ? safeInput.aliases : [];
    outfit.parts = {
        upperFront: '',
        lowerFront: '',
        upperBack: '',
        lowerBack: '',
        ...parts,
    };
    outfit.imageRefs = Array.isArray(safeInput.imageRefs) ? safeInput.imageRefs : [];
    outfit.source = createSourceMetadata(safeInput.source);
    return outfit;
}

export function createLibraryPose(input = {}) {
    const safeInput = isPlainObject(input) ? cloneValue(input) : {};
    const pose = {
        displayName: '',
        tags: [],
        mode: 'single',
        participantRoles: [],
        positivePrompt: '',
        negativePrompt: '',
        imageRefs: [],
        source: createSourceMetadata(),
        ...safeInput,
    };
    pose.id = requireId(safeInput);
    pose.type = 'pose';
    pose.tags = Array.isArray(safeInput.tags) ? safeInput.tags : [];
    pose.mode = safeInput.mode === 'group' ? 'group' : 'single';
    pose.participantRoles = Array.isArray(safeInput.participantRoles) ? safeInput.participantRoles : [];
    pose.imageRefs = Array.isArray(safeInput.imageRefs) ? safeInput.imageRefs : [];
    pose.source = createSourceMetadata(safeInput.source);
    return pose;
}

export function createScenePreset(input = {}) {
    const safeInput = isPlainObject(input) ? cloneValue(input) : {};
    const scene = {
        displayName: '',
        cardId: null,
        characterKey: null,
        workflowPresetId: null,
        characterBindings: [],
        excludedCharacterIds: [],
        lorebookSelections: [],
        groupPoseId: null,
        source: createSourceMetadata(),
        ...safeInput,
    };
    scene.id = requireId(safeInput);
    scene.type = 'scene';
    scene.cardId = safeInput.cardId ? requireSegment(safeInput.cardId, 'Card id') : null;
    scene.characterKey = safeInput.characterKey
        ? requireSegment(safeInput.characterKey, 'Character key')
        : null;
    scene.characterBindings = Array.isArray(safeInput.characterBindings) ? safeInput.characterBindings : [];
    scene.excludedCharacterIds = Array.isArray(safeInput.excludedCharacterIds)
        ? [...new Set(safeInput.excludedCharacterIds.filter(id => typeof id === 'string' && id.trim()))]
        : [];
    scene.lorebookSelections = Array.isArray(safeInput.lorebookSelections)
        ? safeInput.lorebookSelections
            .filter(isPlainObject)
            .map(selection => ({
                ...selection,
                name: String(selection.name ?? selection.bookName ?? '').trim(),
                enabled: selection.enabled !== false,
                entryOverrides: isPlainObject(selection.entryOverrides)
                    ? Object.fromEntries(
                        Object.entries(selection.entryOverrides)
                            .filter(([, enabled]) => typeof enabled === 'boolean')
                            .map(([uid, enabled]) => [String(uid), enabled]),
                    )
                    : {},
            }))
            .filter(selection => selection.name)
        : [];
    scene.source = createSourceMetadata(safeInput.source);
    return scene;
}

export function createCardCharacterLink(input = {}) {
    const safeInput = isPlainObject(input) ? cloneValue(input) : {};
    const avatar = requireSegment(safeInput.avatar, 'Card avatar');
    const characterIds = Array.isArray(safeInput.characterIds)
        ? [...new Set(safeInput.characterIds.filter(id => typeof id === 'string' && id.trim()))]
        : [];
    const link = {
        avatar,
        characterIds,
        primaryCharacterId: characterIds[0] ?? null,
        source: createSourceMetadata(),
        ...safeInput,
    };
    link.cardId = buildCardId(avatar);
    link.avatar = avatar;
    link.characterIds = characterIds;
    link.primaryCharacterId = characterIds.includes(safeInput.primaryCharacterId)
        ? safeInput.primaryCharacterId
        : (characterIds[0] ?? null);
    link.source = createSourceMetadata(safeInput.source);
    return link;
}
