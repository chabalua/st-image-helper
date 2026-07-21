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
} = {}) {
    return {
        positive: joinPromptParts([
            promptInjection.globalPrefix,
            prompt,
            promptInjection.globalSuffix,
            generation.positivePromptAddition,
        ]),
        negative: joinPromptParts([
            promptInjection.negativePrefix,
            blockNegativePrompt || generation.negativePrompt,
            generation.negativePromptAddition,
        ]),
    };
}
