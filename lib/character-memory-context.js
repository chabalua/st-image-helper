/**
 * Resolve approved Character Memory into prompt-engine variables.
 *
 * This boundary intentionally has no access to draft, extraction warnings, or
 * scene-dynamic observations. Krea 2 and other presets receive only the
 * explicitly approved stable contract.
 */

import {
    buildProfileKey,
    getCharacterDisplayName,
    resolveCharacterKey,
} from './character-resolver.js';
import {
    resolveSceneCharacterAssets,
    resolveSceneCharacterProfile,
} from './scene-character-resolver.js';

const EMPTY_APPROVED = Object.freeze({
    identity: {},
    appearance: {},
    promptAnchors: [],
    negativeAnchors: [],
});

/**
 * @param {{settings: object, context: object, mesId?: number}} request
 * @returns {object}
 */
export function resolveCharacterMemoryContext({
    settings,
    context,
    mesId,
    characterKey: explicitCharacterKey,
    sceneCharacter = null,
} = {}) {
    const numericMesId = Number(mesId);
    const resolvedMesId = Number.isInteger(numericMesId) ? numericMesId : undefined;
    const characterKey = sceneCharacter?.characterKey
        || explicitCharacterKey
        || resolveCharacterKey(context, resolvedMesId);
    const descriptor = sceneCharacter || {
        characterKey,
        profileKey: characterKey ? buildProfileKey(characterKey) : '',
    };
    const resolvedProfile = resolveSceneCharacterProfile(settings, descriptor);
    const profileKey = resolvedProfile.profileKey
        || (characterKey ? buildProfileKey(characterKey) : '');
    const storedProfile = resolvedProfile.profile;
    const displayName = sceneCharacter?.displayName
        || storedProfile?.displayName
        || getCharacterDisplayName(context, characterKey);
    const metadata = createSceneMetadata(sceneCharacter, {
        characterKey,
        profileKey,
        displayName,
        characterAsset: resolvedProfile.asset,
    });
    if ((!characterKey && !sceneCharacter?.characterId) || !storedProfile || storedProfile.enabled === false) {
        return createEmptyContext(metadata);
    }

    const memory = isPlainObject(storedProfile.characterMemory)
        ? storedProfile.characterMemory
        : {};
    const approved = normalizeApproved(memory.approved);
    const revision = normalizeRevision(memory.revision);
    if (!hasApprovedFacts(approved)) {
        return createEmptyContext({
            ...metadata,
            displayName,
            revision,
        });
    }

    const normalizedName = storedProfile.displayName || displayName;
    const lockedPaths = normalizeStringList(memory.lockedPaths);
    const payload = {
        characterKey,
        displayName: normalizedName,
        revision,
        lockedPaths,
        identity: approved.identity,
        appearance: approved.appearance,
        promptAnchors: approved.promptAnchors,
        negativeAnchors: approved.negativeAnchors,
    };
    return {
        ...metadata,
        available: true,
        displayName: normalizedName,
        version: memory.version,
        revision,
        lockedPaths,
        approved,
        identityText: formatFactSection(approved.identity),
        appearanceText: formatFactSection(approved.appearance),
        promptAnchorsText: approved.promptAnchors.join(', '),
        negativeAnchorsText: approved.negativeAnchors.join(', '),
        text: formatCharacterMemoryText(payload),
        json: JSON.stringify(payload),
    };
}

export function resolveSceneCharacterMemoryContext({
    settings,
    context,
    mesId,
    sceneCharacters = [],
} = {}) {
    if (!Array.isArray(sceneCharacters) || sceneCharacters.length === 0) {
        return resolveCharacterMemoryContext({
            settings,
            context,
            mesId,
        });
    }

    const characters = sceneCharacters.map(sceneCharacter => {
        const memoryContext = resolveCharacterMemoryContext({
            settings,
            context,
            mesId,
            sceneCharacter,
        });
        return {
            ...memoryContext,
            ...resolveSceneCharacterAssets(settings, sceneCharacter),
        };
    });
    const groupPose = characters.find(item => item.groupPose)?.groupPose || null;
    if (characters.length === 1) {
        return { ...characters[0], characters, groupPose };
    }

    const available = characters.filter(item => item.available);
    if (available.length === 0) {
        return {
            ...createEmptyContext(characters[0]),
            displayName: characters.map(item => item.displayName).filter(Boolean).join(', '),
            characters,
            groupPose,
        };
    }

    const approved = {
        identity: mergeNamedFactSections(available, 'identity'),
        appearance: mergeNamedFactSections(available, 'appearance'),
        promptAnchors: uniqueStrings(available.flatMap(item => item.approved.promptAnchors || [])),
        negativeAnchors: uniqueStrings(available.flatMap(item => item.approved.negativeAnchors || [])),
    };
    return {
        available: true,
        characterKey: available[0].characterKey,
        profileKey: available[0].profileKey,
        displayName: available.map(item => item.displayName).join(', '),
        version: available[0].version,
        revision: Math.max(...available.map(item => item.revision || 0)),
        lockedPaths: uniqueStrings(available.flatMap(item => item.lockedPaths || [])),
        approved,
        identityText: available.map(item => item.identityText).filter(Boolean).join('\n'),
        appearanceText: available.map(item => item.appearanceText).filter(Boolean).join('\n'),
        promptAnchorsText: approved.promptAnchors.join(', '),
        negativeAnchorsText: approved.negativeAnchors.join(', '),
        text: available.map(item => item.text).filter(Boolean).join('\n\n'),
        json: JSON.stringify(available.map(item => JSON.parse(item.json))),
        characters,
        groupPose,
    };
}

function createSceneMetadata(sceneCharacter, fallback = {}) {
    return {
        characterId: sceneCharacter?.characterId || fallback.characterId || null,
        characterKey: sceneCharacter?.characterKey || fallback.characterKey || null,
        profileKey: sceneCharacter?.profileKey || fallback.profileKey || '',
        cardId: sceneCharacter?.cardId || fallback.cardId || null,
        displayName: sceneCharacter?.displayName || fallback.displayName || '',
        reason: sceneCharacter?.reason || fallback.reason || '',
        matchedName: sceneCharacter?.matchedName || fallback.matchedName || '',
        outfitId: sceneCharacter?.outfitId || fallback.outfitId || null,
        poseId: sceneCharacter?.poseId || fallback.poseId || null,
        scenePresetId: sceneCharacter?.scenePresetId || fallback.scenePresetId || null,
        groupPoseId: sceneCharacter?.groupPoseId || fallback.groupPoseId || null,
        characterAsset: fallback.characterAsset || null,
    };
}

function mergeNamedFactSections(contexts, sectionName) {
    const result = {};
    for (const context of contexts) {
        const section = context.approved?.[sectionName] || {};
        for (const [key, value] of Object.entries(section)) {
            result[`${context.displayName}.${key}`] = value;
        }
    }
    return result;
}

function uniqueStrings(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) continue;
        const key = value.trim().toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(value.trim());
    }
    return result;
}

/**
 * Build the exact replacement table supported by imported Krea 2/st-chatu8
 * presets and native Image Helper presets.
 *
 * @param {object|null|undefined} context
 * @returns {Record<string, string>}
 */
export function createCharacterMemoryVariables(context) {
    const resolved = context?.available ? context : createEmptyContext(context || {});
    const full = resolved.available ? resolved.text : '';
    const json = resolved.available ? resolved.json : '';
    const identity = resolved.available ? resolved.identityText : '';
    const appearance = resolved.available ? resolved.appearanceText : '';
    const anchors = resolved.available ? resolved.promptAnchorsText : '';
    const negativeAnchors = resolved.available ? resolved.negativeAnchorsText : '';
    const revision = resolved.available ? String(resolved.revision) : '';
    const enabledCharacter = resolved.available
        ? `${resolved.displayName}\n${full}`.trim()
        : '';

    return {
        '{{character_memory}}': full,
        '{{character_memory_json}}': json,
        '{{character_memory_revision}}': revision,
        '{{character_identity}}': identity,
        '{{character_appearance}}': appearance,
        '{{character_prompt_anchors}}': anchors,
        '{{character_negative_anchors}}': negativeAnchors,
        '{{角色记忆}}': full,
        '{{角色描述}}': full,
        '{{角色身份}}': identity,
        '{{角色外观}}': appearance,
        '{{角色正向锚点}}': anchors,
        '{{角色负向锚点}}': negativeAnchors,
        '{{getvar::角色记忆}}': full,
        '{@getvar::角色记忆@}': full,
        '{{getvar::character_memory}}': full,
        '{@getvar::character_memory@}': full,
        '{{角色启用列表}}': enabledCharacter,
    };
}

function createEmptyContext(options = {}) {
    return {
        characterId: options.characterId || null,
        available: false,
        characterKey: options.characterKey || null,
        profileKey: options.profileKey || '',
        cardId: options.cardId || null,
        displayName: options.displayName || '',
        reason: options.reason || '',
        matchedName: options.matchedName || '',
        outfitId: options.outfitId || null,
        poseId: options.poseId || null,
        scenePresetId: options.scenePresetId || null,
        groupPoseId: options.groupPoseId || null,
        characterAsset: options.characterAsset || null,
        version: null,
        revision: Number.isFinite(Number(options.revision))
            ? Math.max(0, Math.floor(Number(options.revision)))
            : 0,
        lockedPaths: [],
        approved: clone(EMPTY_APPROVED),
        identityText: '',
        appearanceText: '',
        promptAnchorsText: '',
        negativeAnchorsText: '',
        text: '',
        json: '',
    };
}

function normalizeApproved(value) {
    const source = isPlainObject(value) ? value : {};
    return {
        identity: normalizeFactSection(source.identity),
        appearance: normalizeFactSection(source.appearance),
        promptAnchors: normalizeStringList(source.promptAnchors),
        negativeAnchors: normalizeStringList(source.negativeAnchors),
    };
}

function normalizeFactSection(value) {
    if (!isPlainObject(value)) return {};
    return Object.fromEntries(
        Object.entries(value)
            .filter(([, item]) => isStableFactValue(item))
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([key, item]) => [
                key,
                Array.isArray(item) ? normalizeStringList(item) : item.trim(),
            ]),
    );
}

function formatCharacterMemoryText(payload) {
    const sections = [
        `Character: ${payload.displayName || payload.characterKey}`,
        `Memory revision: ${payload.revision}`,
    ];
    const identity = formatFactSection(payload.identity);
    const appearance = formatFactSection(payload.appearance);
    if (identity) sections.push(`Identity:\n${identity}`);
    if (appearance) sections.push(`Appearance:\n${appearance}`);
    if (payload.promptAnchors.length > 0) {
        sections.push(`Prompt anchors: ${payload.promptAnchors.join(', ')}`);
    }
    if (payload.negativeAnchors.length > 0) {
        sections.push(`Negative anchors: ${payload.negativeAnchors.join(', ')}`);
    }
    return sections.join('\n');
}

function formatFactSection(value) {
    return Object.entries(value || {})
        .map(([key, item]) => (
            `${key}: ${Array.isArray(item) ? item.join(', ') : item}`
        ))
        .join('\n');
}

function hasApprovedFacts(approved) {
    return Object.keys(approved.identity).length > 0
        || Object.keys(approved.appearance).length > 0
        || approved.promptAnchors.length > 0
        || approved.negativeAnchors.length > 0;
}

function isStableFactValue(value) {
    if (typeof value === 'string') return Boolean(value.trim());
    return Array.isArray(value) && normalizeStringList(value).length > 0;
}

function normalizeStringList(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(
        value
            .filter(item => typeof item === 'string')
            .map(item => item.trim())
            .filter(Boolean),
    )];
}

function normalizeRevision(value) {
    const revision = Number(value);
    return Number.isFinite(revision) && revision >= 0
        ? Math.floor(revision)
        : 0;
}

function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, clone(item)]),
    );
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
