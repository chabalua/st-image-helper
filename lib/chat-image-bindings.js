/**
 * Image Helper v46 — Multiple image bindings per SillyTavern message/swipe.
 */

/**
 * Return the canonical generation collection while preserving v45/v46 legacy
 * messages that only contain `ih46_generation`.
 *
 * @param {object|null|undefined} message
 * @returns {Array<object>}
 */
export function getGenerationBindings(message) {
    const collection = message?.extra?.ih46_generations;
    if (Array.isArray(collection)) {
        return collection
            .filter(item => item && typeof item === 'object')
            .map(item => ({ ...item }));
    }

    const legacy = message?.extra?.ih46_generation;
    return legacy && typeof legacy === 'object'
        ? [{ ...legacy }]
        : [];
}

/**
 * Stable identity used by persistence and paragraph panels.
 *
 * @param {object|null|undefined} generation
 * @returns {string|null}
 */
export function getGenerationBindingId(generation) {
    for (const value of [
        generation?.bindingId,
        generation?.blockId,
        generation?.jobId,
    ]) {
        if (value !== undefined && value !== null && String(value).trim()) {
            return String(value);
        }
    }
    return null;
}

/**
 * Immutably replace a single binding or append it without affecting siblings.
 *
 * @param {Array<object>} existing
 * @param {object} generation
 * @returns {Array<object>}
 */
export function upsertGenerationBinding(existing, generation) {
    if (!generation || typeof generation !== 'object' || Array.isArray(generation)) {
        throw new TypeError('Generation binding must be an object');
    }

    const next = Array.isArray(existing)
        ? existing
            .filter(item => item && typeof item === 'object')
            .map(item => ({ ...item }))
        : [];
    const candidate = { ...generation };
    const bindingId = getGenerationBindingId(candidate);
    if (!bindingId) {
        throw new TypeError('Generation binding requires bindingId, blockId, or jobId');
    }
    if (!candidate.bindingId) candidate.bindingId = bindingId;

    const index = next.findIndex(item => getGenerationBindingId(item) === bindingId);
    if (index === -1) next.push(candidate);
    else next[index] = candidate;
    return next;
}

/**
 * Immutably remove one job from the binding collection.
 *
 * @param {Array<object>} existing
 * @param {string} expectedJobId
 * @returns {Array<object>}
 */
export function removeGenerationBinding(existing, expectedJobId) {
    return (Array.isArray(existing) ? existing : [])
        .filter(item => String(item?.jobId) !== String(expectedJobId))
        .map(item => ({ ...item }));
}

/**
 * Remove exactly one block/panel binding without relying on a generation job.
 *
 * @param {Array<object>} existing
 * @param {string} expectedBindingId
 * @returns {Array<object>}
 */
export function removeGenerationBindingById(existing, expectedBindingId) {
    return (Array.isArray(existing) ? existing : [])
        .filter(item => getGenerationBindingId(item) !== String(expectedBindingId))
        .map(item => ({ ...item }));
}

/**
 * Remove all bindings owned by a set of prompt blocks. Both the canonical
 * binding identity and the explicit blockId are checked for legacy metadata.
 *
 * @param {Array<object>} existing
 * @param {Iterable<string>} expectedBlockIds
 * @returns {Array<object>}
 */
export function removeGenerationBindingsByBlockIds(existing, expectedBlockIds) {
    const blockIds = new Set(
        Array.from(expectedBlockIds || [], value => String(value)),
    );
    return (Array.isArray(existing) ? existing : [])
        .filter(item => (
            !blockIds.has(String(item?.blockId))
            && !blockIds.has(String(getGenerationBindingId(item)))
        ))
        .map(item => ({ ...item }));
}
