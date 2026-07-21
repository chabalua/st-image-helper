/**
 * Clamp a persisted gallery index to the currently available image list.
 *
 * @param {unknown} value
 * @param {number} imageCount
 * @returns {number}
 */
export function normalizeGalleryIndex(value, imageCount) {
    const count = Math.max(0, Number.isFinite(Number(imageCount)) ? Math.floor(Number(imageCount)) : 0);
    if (count === 0) return 0;
    const index = Number.isFinite(Number(value)) ? Math.floor(Number(value)) : 0;
    return Math.min(count - 1, Math.max(0, index));
}

/**
 * Move within the gallery without wrapping at either edge.
 *
 * @param {unknown} currentIndex
 * @param {number} imageCount
 * @param {number} delta
 * @returns {number}
 */
export function moveGalleryIndex(currentIndex, imageCount, delta) {
    const current = normalizeGalleryIndex(currentIndex, imageCount);
    return normalizeGalleryIndex(current + Number(delta || 0), imageCount);
}

/**
 * Persist an active index into a cloned binding without dropping unknown data.
 *
 * @param {object} generation
 * @param {unknown} activeImageIndex
 * @returns {object}
 */
export function setGenerationActiveImageIndex(generation, activeImageIndex) {
    const next = cloneGeneration(generation);
    const mediaCount = Array.isArray(next.media) ? next.media.length : 0;
    const legacyCount = Array.isArray(next.images) ? next.images.length : 0;
    next.activeImageIndex = normalizeGalleryIndex(activeImageIndex, mediaCount || legacyCount);
    return next;
}

/**
 * Remove exactly one visible image while preserving unknown binding fields.
 * Stable media refs are the canonical source when present; legacy images are
 * used only when the binding has no persisted media.
 *
 * @param {object} generation
 * @param {unknown} imageIndex
 */
export function removeGenerationImageAt(generation, imageIndex) {
    const next = cloneGeneration(generation);
    const media = Array.isArray(next.media) ? next.media.map(cloneValue) : [];
    const legacyImages = Array.isArray(next.images) ? [...next.images] : [];
    const usesMedia = media.length > 0;
    const images = usesMedia ? media : legacyImages;

    if (images.length === 0) {
        return { generation: next, removedMedia: [], removedImage: null };
    }

    const index = normalizeGalleryIndex(imageIndex, images.length);
    const removed = images[index];
    const remaining = images.filter((_, candidateIndex) => candidateIndex !== index);

    if (usesMedia) {
        next.media = remaining;
        delete next.images;
    } else {
        next.images = remaining;
    }

    if (remaining.length === 0) {
        resetClearedGeneration(next);
    } else {
        next.activeImageIndex = normalizeGalleryIndex(index, remaining.length);
    }

    return {
        generation: next,
        removedMedia: usesMedia ? [cloneValue(removed)] : [],
        removedImage: usesMedia ? removed?.url || null : String(removed || ''),
    };
}

/**
 * Clear all generated images while retaining the IMG_GEN binding itself.
 *
 * @param {object} generation
 */
export function clearGenerationImages(generation) {
    const next = cloneGeneration(generation);
    const removedMedia = Array.isArray(next.media) ? next.media.map(cloneValue) : [];
    resetClearedGeneration(next);
    return { generation: next, removedMedia };
}

function resetClearedGeneration(generation) {
    generation.state = 'idle';
    generation.activeImageIndex = 0;
    delete generation.jobId;
    delete generation.media;
    delete generation.images;
    delete generation.error;
}

function cloneGeneration(generation) {
    if (!generation || typeof generation !== 'object' || Array.isArray(generation)) {
        throw new TypeError('Gallery state requires a generation binding');
    }
    return cloneValue(generation);
}

function cloneValue(value) {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
    }
    return value;
}
