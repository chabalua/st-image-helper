/**
 * Image Helper v46 — Persistent media boundary for SillyTavern images.
 */

import {
    getGenerationBindingId,
    getGenerationBindings,
} from './chat-image-bindings.js';

const DEFAULT_UPLOAD_ENDPOINT = '/api/images/upload';
const DEFAULT_DELETE_ENDPOINT = '/api/images/delete';
const DEFAULT_FOLDER = 'Image Helper v46';
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const MIME_FORMATS = Object.freeze({
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
});

export class MediaRepositoryError extends Error {
    constructor(message, cause) {
        super(message, cause ? { cause } : undefined);
        this.name = 'MediaRepositoryError';
        this.code = 'IH46_MEDIA_REPOSITORY_FAILED';
    }
}

export class MediaRepository {
    constructor(options = {}) {
        this.fetchImpl = options.fetchImpl || globalThis.fetch?.bind(globalThis);
        this.getRequestHeaders = options.getRequestHeaders || (() => ({
            'Content-Type': 'application/json',
        }));
        this.uploadEndpoint = options.uploadEndpoint || DEFAULT_UPLOAD_ENDPOINT;
        this.deleteEndpoint = options.deleteEndpoint || DEFAULT_DELETE_ENDPOINT;
        this.now = options.now || (() => Date.now());
        this._uploadCache = new Map();
    }

    /**
     * Persist image data URLs and normalize existing URLs into stable refs.
     *
     * @param {string[]} images
     * @param {object} [options]
     * @returns {Promise<Array<object>>}
     */
    async persistImages(images, options = {}) {
        if (!Array.isArray(images)) {
            throw new MediaRepositoryError('Danh sách media phải là một mảng');
        }
        const refs = [];
        for (const image of images) {
            const source = String(image || '').trim();
            if (!source) continue;
            refs.push(await this.persistImage(source, options));
        }
        return dedupeMediaRefs(refs);
    }

    async persistImage(source, options = {}) {
        if (!source.startsWith('data:')) {
            return createExternalMediaRef(source, this.now());
        }

        const parsed = parseImageDataUrl(source);
        const mediaId = createMediaId(`${parsed.mimeType}\u0000${parsed.base64}`);
        const cached = this._uploadCache.get(mediaId);
        if (cached) return { ...await cached };

        const upload = this._uploadDataUrl({
            ...parsed,
            mediaId,
            folder: options.folder,
            filenamePrefix: options.filenamePrefix,
            signal: options.signal,
        }).catch((error) => {
            this._uploadCache.delete(mediaId);
            throw error;
        });
        this._uploadCache.set(mediaId, upload);
        return { ...await upload };
    }

    async _uploadDataUrl(options) {
        if (typeof this.fetchImpl !== 'function') {
            throw new MediaRepositoryError('Không tìm thấy fetch để upload ảnh vào SillyTavern');
        }

        let response;
        try {
            response = await this.fetchImpl(this.uploadEndpoint, {
                method: 'POST',
                headers: this.getRequestHeaders(),
                body: JSON.stringify({
                    image: options.base64,
                    format: options.format,
                    ch_name: String(options.folder || DEFAULT_FOLDER),
                    filename: options.mediaId,
                }),
                signal: options.signal,
            });
        } catch (error) {
            throw new MediaRepositoryError('Không thể kết nối API lưu ảnh của SillyTavern', error);
        }

        if (!response?.ok) {
            const detail = await readResponseError(response);
            throw new MediaRepositoryError(
                `SillyTavern không thể lưu ảnh${detail ? `: ${detail}` : ''}`,
            );
        }
        const payload = await response.json();
        if (!payload?.path || typeof payload.path !== 'string') {
            throw new MediaRepositoryError('API lưu ảnh không trả về đường dẫn hợp lệ');
        }

        return {
            id: options.mediaId,
            type: 'image',
            url: payload.path,
            mimeType: options.mimeType,
            format: options.format,
            storage: 'sillytavern',
            createdAt: this.now(),
        };
    }

    /**
     * Delete only a file owned by SillyTavern and absent from all supplied
     * message bindings. External URLs are never deleted.
     */
    async deleteIfUnreferenced(media, messages, options = {}) {
        if (
            !media
            || media.storage !== 'sillytavern'
            || !media.url
            || isMediaReferenced(media, messages)
        ) {
            return false;
        }
        if (typeof this.fetchImpl !== 'function') {
            throw new MediaRepositoryError('Không tìm thấy fetch để xóa media');
        }

        let response;
        try {
            response = await this.fetchImpl(this.deleteEndpoint, {
                method: 'POST',
                headers: this.getRequestHeaders(),
                body: JSON.stringify({ path: media.url }),
                signal: options.signal,
            });
        } catch (error) {
            throw new MediaRepositoryError('Không thể kết nối API xóa ảnh của SillyTavern', error);
        }
        if (!response?.ok) {
            throw new MediaRepositoryError('SillyTavern không thể xóa media không còn tham chiếu');
        }
        this._uploadCache.delete(String(media.id));
        return true;
    }

    clearCache() {
        this._uploadCache.clear();
    }
}

/**
 * Prepare, but do not apply, migration from persisted `images[]` data URLs to
 * `media[]` refs. This permits the caller to re-check chat/message ownership
 * after asynchronous uploads and before mutating SillyTavern state.
 */
export async function prepareMessageMediaMigration(message, repository, options = {}) {
    if (!repository || typeof repository.persistImages !== 'function') {
        throw new TypeError('Media migration requires a MediaRepository');
    }

    const originalBindings = getGenerationBindings(message);
    const hadCollection = Array.isArray(message?.extra?.ih46_generations);
    const hadLegacy = Boolean(
        message?.extra?.ih46_generation
        && typeof message.extra.ih46_generation === 'object',
    );
    if (originalBindings.length === 0) {
        return {
            changed: false,
            generations: [],
            hadLegacy,
            legacyGeneration: undefined,
        };
    }

    let changed = !hadCollection;
    const generations = [];
    for (const generation of originalBindings) {
        const next = cloneGeneration(generation);
        const legacyImages = Array.isArray(next.images) ? next.images : [];
        const hasMedia = Array.isArray(next.media) && next.media.length > 0;
        if (!hasMedia && legacyImages.length > 0) {
            next.media = await repository.persistImages(legacyImages, options);
            delete next.images;
            changed = true;
        } else if (hasMedia && Object.prototype.hasOwnProperty.call(next, 'images')) {
            delete next.images;
            changed = true;
        }
        generations.push(next);
    }

    const legacyId = getGenerationBindingId(message?.extra?.ih46_generation);
    const legacyGeneration = hadLegacy
        ? cloneGeneration(
            generations.find(generation => getGenerationBindingId(generation) === legacyId)
            || generations.at(-1),
        )
        : undefined;

    return {
        changed,
        generations,
        hadLegacy,
        legacyGeneration,
    };
}

export function applyMessageMediaMigration(message, migration) {
    if (!migration?.changed) return false;
    if (!message.extra || typeof message.extra !== 'object') message.extra = {};
    message.extra.ih46_generations = migration.generations.map(cloneGeneration);
    if (migration.hadLegacy) {
        message.extra.ih46_generation = cloneGeneration(migration.legacyGeneration);
    }
    return true;
}

export function getGenerationImageUrls(generation) {
    const mediaUrls = Array.isArray(generation?.media)
        ? generation.media.map(media => media?.url).filter(Boolean)
        : [];
    const legacyUrls = mediaUrls.length === 0 && Array.isArray(generation?.images)
        ? generation.images.filter(Boolean)
        : [];
    return [...new Set([...mediaUrls, ...legacyUrls].map(String))];
}

export function isMediaReferenced(media, messages) {
    const targetId = media?.id === undefined || media?.id === null
        ? null
        : String(media.id);
    const targetUrl = media?.url ? String(media.url) : null;
    if (!targetId && !targetUrl) return true;
    if (!Array.isArray(messages)) return true;

    for (const message of messages) {
        const generations = getGenerationBindings(message);
        const legacy = message?.extra?.ih46_generation;
        if (legacy) generations.push(legacy);
        for (const generation of generations) {
            if (Array.isArray(generation.media) && generation.media.some(candidate => (
                (targetId && String(candidate?.id) === targetId)
                || (targetUrl && String(candidate?.url) === targetUrl)
            ))) {
                return true;
            }
            if (
                targetUrl
                && Array.isArray(generation.images)
                && generation.images.some(url => String(url) === targetUrl)
            ) {
                return true;
            }
        }
    }
    return false;
}

function parseImageDataUrl(source) {
    const match = /^data:([^;,]+);base64,([a-z0-9+/=\r\n]+)$/i.exec(source);
    if (!match) {
        throw new MediaRepositoryError('Data URL ảnh không hợp lệ hoặc không dùng base64');
    }
    const mimeType = match[1].toLowerCase();
    const format = MIME_FORMATS[mimeType];
    if (!format) {
        throw new MediaRepositoryError(`Định dạng ảnh không được hỗ trợ: ${mimeType}`);
    }
    const base64 = match[2].replace(/\s+/g, '');
    const approximateBytes = Math.floor(base64.length * 0.75);
    if (approximateBytes > MAX_IMAGE_BYTES) {
        throw new MediaRepositoryError('Ảnh vượt quá giới hạn upload 50 MB');
    }
    return { mimeType, format, base64 };
}

function createExternalMediaRef(url, createdAt) {
    if (!/^(?:https?:\/\/|\/|user\/|output\/)/i.test(url)) {
        throw new MediaRepositoryError('URL media ngoài không hợp lệ');
    }
    const cleanPath = url.split(/[?#]/, 1)[0];
    const format = cleanPath.includes('.')
        ? cleanPath.slice(cleanPath.lastIndexOf('.') + 1).toLowerCase()
        : null;
    return {
        id: createMediaId(url),
        type: 'image',
        url,
        mimeType: format ? formatToMimeType(format) : null,
        format,
        storage: 'external',
        createdAt,
    };
}

function createMediaId(source) {
    return `ih46_media_${stableHash(source)}`;
}

function stableHash(source) {
    let first = 0x811c9dc5;
    let second = 0x9e3779b9;
    for (let index = 0; index < source.length; index += 1) {
        const code = source.charCodeAt(index);
        first ^= code;
        first = Math.imul(first, 0x01000193);
        second ^= code + index;
        second = Math.imul(second, 0x85ebca6b);
    }
    return `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

function formatToMimeType(format) {
    const normalized = format === 'jpg' ? 'jpeg' : format;
    return Object.keys(MIME_FORMATS).find(
        mimeType => MIME_FORMATS[mimeType] === format,
    ) || `image/${normalized}`;
}

function cloneGeneration(generation) {
    if (!generation || typeof generation !== 'object') return generation;
    return {
        ...generation,
        ...(Array.isArray(generation.images) ? { images: [...generation.images] } : {}),
        ...(Array.isArray(generation.media)
            ? { media: generation.media.map(media => ({ ...media })) }
            : {}),
    };
}

function dedupeMediaRefs(refs) {
    const seen = new Set();
    return refs.filter(ref => {
        const key = String(ref.id || ref.url);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

async function readResponseError(response) {
    try {
        const payload = await response?.json?.();
        return String(payload?.error || '').slice(0, 300);
    } catch {
        return '';
    }
}
