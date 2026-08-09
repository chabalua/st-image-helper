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
 * Whether this message/swipe already owns a persisted binding for the parsed
 * prompt block. Automation uses this to avoid regenerating old blocks when a
 * saved chat is opened or the page is reloaded; explicit retry remains free to
 * override the policy.
 *
 * @param {object|null|undefined} message
 * @param {string} bindingId
 * @returns {boolean}
 */
export function hasGenerationBinding(message, bindingId) {
    const expected = String(bindingId || '');
    if (!expected) return false;
    return getGenerationBindings(message).some(
        generation => getGenerationBindingId(generation) === expected,
    );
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
 * Merge a lifecycle update into an existing binding without discarding its
 * gallery or extension-owned unknown fields.
 *
 * @param {object|null|undefined} existing
 * @param {object} generation
 * @param {'replace'|'preserve'|'append'} mediaMode
 * @returns {object}
 */
export function mergeGenerationBinding(existing, generation, mediaMode = 'replace') {
    if (!generation || typeof generation !== 'object' || Array.isArray(generation)) {
        throw new TypeError('Generation binding must be an object');
    }
    if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        return cloneValue(generation);
    }

    const previous = cloneValue(existing);
    const incoming = cloneValue(generation);
    const next = {
        ...previous,
        ...incoming,
    };

    if (mediaMode === 'preserve') {
        if (!Object.prototype.hasOwnProperty.call(incoming, 'media') && Array.isArray(previous.media)) {
            next.media = previous.media;
        }
        if (!Object.prototype.hasOwnProperty.call(incoming, 'images') && Array.isArray(previous.images)) {
            next.images = previous.images;
        }
        if (
            !Object.prototype.hasOwnProperty.call(incoming, 'activeImageIndex')
            && Object.prototype.hasOwnProperty.call(previous, 'activeImageIndex')
        ) {
            next.activeImageIndex = previous.activeImageIndex;
        }
        return next;
    }

    if (mediaMode === 'append') {
        const media = dedupeMedia([
            ...(Array.isArray(previous.media) ? previous.media : []),
            ...(Array.isArray(incoming.media) ? incoming.media : []),
        ]);
        if (media.length > 0) {
            next.media = media;
            next.activeImageIndex = media.length - 1;
            delete next.images;
        }
        return next;
    }

    if (mediaMode !== 'replace') {
        throw new TypeError(`Unknown generation media merge mode: ${mediaMode}`);
    }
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

function dedupeMedia(media) {
    const seen = new Set();
    return media.filter(item => {
        const key = item?.id || item?.url;
        if (key === undefined || key === null || String(key) === '') return true;
        const normalized = String(key);
        if (seen.has(normalized)) return false;
        seen.add(normalized);
        return true;
    });
}

function cloneValue(value) {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
    }
    return value;
}
