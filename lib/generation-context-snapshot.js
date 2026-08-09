/**
 * Create a persisted, immutable record of the exact inputs selected for one
 * generation. Only allowlisted generation fields are retained; credentials,
 * draft memory, and live context objects never enter the snapshot.
 */

export const GENERATION_CONTEXT_SNAPSHOT_VERSION = 3;

export function createGenerationContextSnapshot({
    capturedAt = new Date().toISOString(),
    identity = {},
    promptCompilation = {},
    composedPrompts = {},
    characterMemoryContext = null,
    loraResolution = null,
    workflowProfile = null,
    generation = {},
    seed = 0,
} = {}) {
    const snapshot = {
        version: GENERATION_CONTEXT_SNAPSHOT_VERSION,
        capturedAt: String(capturedAt),
        jobId: stringOrNull(identity.jobId),
        retryOfJobId: stringOrNull(identity.retryOfJobId),
        blockId: stringOrNull(identity.blockId),
        blockIndex: integerOrNull(identity.blockIndex),
        insertionIndex: integerOrNull(identity.insertionIndex),
        scene: {
            promptSource: String(promptCompilation.source || ''),
            sourcePrompt: String(promptCompilation.prompt || ''),
            positivePrompt: String(composedPrompts.positive || ''),
            negativePrompt: String(composedPrompts.negative || ''),
            presetId: stringOrNull(
                characterMemoryContext?.scenePresetId
                || characterMemoryContext?.characters?.[0]?.scenePresetId,
            ),
            groupPose: snapshotSceneAsset(characterMemoryContext?.groupPose),
        },
        characterMemory: snapshotCharacterMemory(characterMemoryContext),
        sceneCharacters: snapshotSceneCharacters(characterMemoryContext, loraResolution),
        loras: snapshotLoras(loraResolution?.loras),
        workflow: snapshotWorkflow(workflowProfile),
        generation: snapshotGeneration(generation, seed),
    };
    return deepFreeze(clone(snapshot));
}

function snapshotWorkflow(profile) {
    const graph = profile?.workflow;
    const hasGraph = graph && typeof graph === 'object' && !Array.isArray(graph);
    return {
        id: stringOrNull(profile?.id),
        name: String(profile?.name || ''),
        nodeCount: hasGraph ? Object.keys(graph).length : 0,
        fingerprint: hasGraph ? fingerprintGraph(graph) : null,
    };
}

function fingerprintGraph(graph) {
    const canonical = stableSerialize(graph);
    let hash = 0x811c9dc5;
    for (let index = 0; index < canonical.length; index += 1) {
        hash ^= canonical.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `fnv1a32:${hash.toString(16).padStart(8, '0')}`;
}

function stableSerialize(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`;
    return `{${Object.keys(value).sort().map(key => (
        `${JSON.stringify(key)}:${stableSerialize(value[key])}`
    )).join(',')}}`;
}

function snapshotSceneCharacters(context, loraResolution) {
    const characters = Array.isArray(context?.characters) && context.characters.length > 0
        ? context.characters
        : (context?.characterId || context?.characterKey ? [context] : []);
    const loraByCharacterId = new Map(
        (loraResolution?.characterResolutions || []).map(item => [item.characterId, item]),
    );
    return characters.map(character => {
        const loraContext = loraByCharacterId.get(character.characterId) || null;
        return {
            id: stringOrNull(character.characterId),
            characterKey: stringOrNull(character.characterKey),
            profileKey: String(character.profileKey || ''),
            cardId: stringOrNull(character.cardId),
            displayName: String(character.displayName || ''),
            reason: String(character.reason || ''),
            matchedName: String(character.matchedName || ''),
            scenePresetId: stringOrNull(character.scenePresetId),
            outfitId: stringOrNull(character.outfitId),
            poseId: stringOrNull(character.poseId),
            memory: snapshotCharacterMemory(character),
            characterAsset: snapshotSceneAsset(character.characterAsset),
            outfit: snapshotSceneAsset(character.outfit),
            pose: snapshotSceneAsset(character.pose),
            loras: snapshotLoras(loraContext?.characterLoras || loraContext?.loras),
        };
    });
}

function snapshotSceneAsset(asset) {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return null;
    return {
        id: String(asset.id || ''),
        type: String(asset.type || ''),
        displayName: String(asset.displayName || ''),
        positivePrompt: String(asset.positivePrompt || ''),
        negativePrompt: String(asset.negativePrompt || ''),
        ownerCharacterId: stringOrNull(asset.ownerCharacterId),
        parts: factSection(asset.parts),
        tags: stringList(asset.tags),
        mode: String(asset.mode || ''),
        participantRoles: stringList(asset.participantRoles),
        imageRefs: stringList(asset.imageRefs),
    };
}

function snapshotCharacterMemory(context) {
    if (!context?.available) return null;
    const approved = context.approved && typeof context.approved === 'object'
        ? context.approved
        : {};
    const snapshot = {
        characterKey: stringOrNull(context.characterKey),
        profileKey: String(context.profileKey || ''),
        displayName: String(context.displayName || ''),
        version: numberOrNull(context.version),
        revision: normalizeRevision(context.revision),
        lockedPaths: stringList(context.lockedPaths),
        approved: {
            identity: factSection(approved.identity),
            appearance: factSection(approved.appearance),
            promptAnchors: stringList(approved.promptAnchors),
            negativeAnchors: stringList(approved.negativeAnchors),
        },
    };
    if (Array.isArray(context.characters) && context.characters.length > 1) {
        snapshot.characters = context.characters
            .map(snapshotCharacterMemory)
            .filter(Boolean);
    }
    return snapshot;
}

function snapshotLoras(value) {
    if (!Array.isArray(value)) return [];
    return value.map(item => ({
        id: String(item?.id || ''),
        name: String(item?.name || ''),
        role: String(item?.role || 'unspecified'),
        modelStrength: finiteNumber(item?.modelStrength, 1),
        clipStrength: finiteNumber(item?.clipStrength, 1),
        priority: finiteNumber(item?.priority, 100),
        source: String(item?.source || ''),
        scope: String(item?.scope || ''),
        characterId: stringOrNull(item?.characterId),
        target: {
            strategy: String(item?.target?.strategy || 'auto'),
            slot: stringOrNull(item?.target?.slot),
            nodeId: stringOrNull(item?.target?.nodeId),
        },
    }));
}

function snapshotGeneration(generation, seed) {
    return {
        seed: finiteNumber(seed, 0),
        width: finiteNumber(generation?.width, null),
        height: finiteNumber(generation?.height, null),
        steps: finiteNumber(generation?.steps, null),
        cfg: finiteNumber(generation?.cfg, null),
        sampler: String(generation?.sampler || ''),
        scheduler: String(generation?.scheduler || ''),
        denoise: finiteNumber(generation?.denoise, null),
        model: String(generation?.model || ''),
        vae: String(generation?.vae || ''),
        clip: String(generation?.clip || ''),
        weightDtype: String(generation?.weightDtype || ''),
        batchSize: 1,
    };
}

function factSection(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        if (typeof item === 'string' && item.trim()) result[key] = item.trim();
        else if (Array.isArray(item)) {
            const items = stringList(item);
            if (items.length > 0) result[key] = items;
        }
    }
    return result;
}

function stringList(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(
        value
            .filter(item => typeof item === 'string')
            .map(item => item.trim())
            .filter(Boolean),
    )];
}

function finiteNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function numberOrNull(value) {
    return finiteNumber(value, null);
}

function normalizeRevision(value) {
    const revision = Number(value);
    return Number.isFinite(revision) && revision >= 0
        ? Math.floor(revision)
        : 0;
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

function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, clone(item)]),
    );
}

function deepFreeze(value) {
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
    for (const item of Object.values(value)) deepFreeze(item);
    return Object.freeze(value);
}
