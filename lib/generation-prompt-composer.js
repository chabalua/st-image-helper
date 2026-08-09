/**
 * Compose the transport prompts sent to ComfyUI without changing the raw
 * IMG_GEN block stored in the chat message.
 */

function joinPromptParts(parts) {
    return parts
        .filter(value => typeof value === 'string' && value.trim())
        .map(value => value.trim())
        .join(', ');
}

export function composeGenerationPrompts({
    prompt = '',
    blockNegativePrompt = '',
    generation = {},
    promptInjection = {},
    characterMemoryContext = null,
} = {}) {
    const basePositive = joinPromptParts([
        promptInjection.globalPrefix,
        prompt,
        promptInjection.globalSuffix,
        generation.positivePromptAddition,
    ]);
    const baseNegative = joinPromptParts([
        promptInjection.negativePrefix,
        blockNegativePrompt || generation.negativePrompt,
        generation.negativePromptAddition,
    ]);
    const sceneSegments = collectSceneCharacterSegments(characterMemoryContext);
    const useSeparatedCharacters = sceneSegments.some(segment => segment.hasSceneAssets)
        || Boolean(characterMemoryContext?.groupPose);
    if (useSeparatedCharacters) {
        return composeSeparatedSceneCharacters({
            basePositive,
            baseNegative,
            characterMemoryContext,
            sceneSegments,
        });
    }

    return {
        positive: basePositive,
        negative: baseNegative,
    };
}

function composeSeparatedSceneCharacters({
    basePositive,
    baseNegative,
    characterMemoryContext,
    sceneSegments,
}) {
    const positiveSegments = [];
    const negativeSegments = [];
    for (const segment of sceneSegments) {
        const positive = segment.positive.filter(value => !promptIncludesAnchor(basePositive, value));
        const negative = segment.negative.filter(value => !promptIncludesAnchor(baseNegative, value));
        if (positive.length > 0) {
            positiveSegments.push(`${segment.displayName} [${positive.join(', ')}]`);
        }
        if (negative.length > 0) {
            negativeSegments.push(`${segment.displayName}: ${negative.join(', ')}`);
        }
    }

    const groupPosePositive = String(characterMemoryContext?.groupPose?.positivePrompt || '').trim();
    const groupPoseNegative = String(characterMemoryContext?.groupPose?.negativePrompt || '').trim();
    return {
        positive: joinPromptParts([
            basePositive,
            positiveSegments.length > 0
                ? `scene character assets: ${positiveSegments.join('; ')}`
                : '',
            groupPosePositive ? `group pose: ${groupPosePositive}` : '',
        ]),
        negative: joinPromptParts([
            baseNegative,
            ...negativeSegments,
            groupPoseNegative,
        ]),
    };
}

function collectSceneCharacterSegments(context) {
    const characters = Array.isArray(context?.characters) && context.characters.length > 0
        ? context.characters
        : (context ? [context] : []);
    return characters.map((character, index) => {
        const displayName = String(character?.displayName || character?.characterId || `character-${index + 1}`);
        const positive = uniqueAnchors([
            character?.outfit?.positivePrompt,
            ...Object.values(character?.outfit?.parts || {}),
            character?.pose?.positivePrompt,
        ]);
        const negative = uniqueAnchors([
            character?.outfit?.negativePrompt,
            character?.pose?.negativePrompt,
        ]);
        return {
            characterId: character?.characterId || null,
            characterKey: character?.characterKey || null,
            displayName,
            outfitId: character?.outfit?.id || character?.outfitId || null,
            poseId: character?.pose?.id || character?.poseId || null,
            positive,
            negative,
            hasSceneAssets: Boolean(
                character?.outfit
                || character?.pose,
            ),
        };
    });
}

function uniqueAnchors(values) {
    const seen = new Set();
    const result = [];
    for (const value of values) {
        if (typeof value !== 'string' || !value.trim()) continue;
        const normalized = normalizeAnchor(value);
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        result.push(value.trim());
    }
    return result;
}

function promptIncludesAnchor(prompt, anchor) {
    return normalizeAnchor(prompt).includes(normalizeAnchor(anchor));
}

function normalizeAnchor(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLocaleLowerCase('en-US')
        .replace(/\s+/g, ' ')
        .trim();
}
