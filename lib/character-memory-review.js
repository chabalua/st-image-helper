/**
 * Pure review operations for Character Memory drafts.
 *
 * Extraction is intentionally separated from approval. Every function returns
 * a cloned memory object and never writes to the settings store.
 */

import { prepareCharacterMemory } from './lora-profile-editor.js';
import { deepClone } from './schema.js';

const FACT_SECTIONS = new Set(['identity', 'appearance']);
const LIST_FACT_PATHS = new Set(['promptAnchors', 'negativeAnchors']);
const REVIEW_STATUS = new Set(['pending', 'approved', 'rejected']);

export class CharacterMemoryReviewError extends Error {
    constructor(message, code = 'IH46_CHARACTER_MEMORY_REVIEW_FAILED') {
        super(message);
        this.name = 'CharacterMemoryReviewError';
        this.code = code;
    }
}

/**
 * Replace only the reviewable draft. Approved facts and locks are preserved.
 *
 * @param {object} memory
 * @param {object} draft
 * @returns {object}
 */
export function setCharacterMemoryDraft(memory, draft) {
    if (!isPlainObject(draft)) {
        throw new CharacterMemoryReviewError(
            'Bản nháp Character Memory phải là object',
            'IH46_CHARACTER_MEMORY_INVALID_DRAFT',
        );
    }
    const next = prepareCharacterMemory(memory);
    next.draft = {
        ...deepClone(draft),
        reviewState: {},
    };
    return next;
}

/**
 * Return stable facts that can be explicitly reviewed. Dynamic observations
 * such as outfit, pose, expression, action, camera, and scene are excluded.
 *
 * @param {object} memory
 * @returns {Array<object>}
 */
export function listCharacterMemoryDraftFacts(memory) {
    const prepared = prepareCharacterMemory(memory);
    if (!isPlainObject(prepared.draft)) return [];

    const facts = [];
    for (const section of FACT_SECTIONS) {
        const values = isPlainObject(prepared.draft[section])
            ? prepared.draft[section]
            : {};
        for (const [key, value] of Object.entries(values)) {
            const path = `${section}.${key}`;
            if (!isReviewableValue(value)) continue;
            facts.push(createFactView(prepared, path, value, true));
        }
    }
    for (const path of LIST_FACT_PATHS) {
        const value = normalizeStringList(prepared.draft[path]);
        if (value.length > 0) facts.push(createFactView(prepared, path, value, true));
    }
    return facts;
}

/**
 * Return approved stable facts with lock state.
 *
 * @param {object} memory
 * @returns {Array<object>}
 */
export function listApprovedCharacterMemoryFacts(memory) {
    const prepared = prepareCharacterMemory(memory);
    const facts = [];
    for (const section of FACT_SECTIONS) {
        const values = isPlainObject(prepared.approved[section])
            ? prepared.approved[section]
            : {};
        for (const [key, value] of Object.entries(values)) {
            const path = `${section}.${key}`;
            if (!isReviewableValue(value)) continue;
            facts.push(createFactView(prepared, path, value, false));
        }
    }
    for (const path of LIST_FACT_PATHS) {
        const value = normalizeStringList(prepared.approved[path]);
        if (value.length > 0) facts.push(createFactView(prepared, path, value, false));
    }
    return facts;
}

/**
 * Edit one draft fact. Editing always returns its review state to pending and
 * never changes approved memory.
 *
 * @param {object} memory
 * @param {string} path
 * @param {string|string[]} value
 * @returns {object}
 */
export function patchCharacterMemoryDraftFact(memory, path, value) {
    const parsedPath = parseFactPath(path);
    const next = requireDraft(memory);
    const normalized = normalizeFactValue(parsedPath, value);

    writeFact(next.draft, parsedPath, normalized);
    next.draft.reviewState = normalizeReviewState(next.draft.reviewState);
    next.draft.reviewState[path] = 'pending';
    return next;
}

/**
 * Approve one fact, optionally locking it in the same revision. A locked fact
 * cannot be overwritten with a different value until the user unlocks it.
 *
 * @param {object} memory
 * @param {string} path
 * @param {{lock?: boolean}} options
 * @returns {object}
 */
export function approveCharacterMemoryDraftFact(memory, path, options = {}) {
    const parsedPath = parseFactPath(path);
    const next = requireDraft(memory);
    const draftValue = readFact(next.draft, parsedPath);
    if (!isReviewableValue(draftValue)) {
        throw new CharacterMemoryReviewError(
            `Bản nháp không có dữ kiện ${path}`,
            'IH46_CHARACTER_MEMORY_FACT_NOT_FOUND',
        );
    }

    const approvedValue = readFact(next.approved, parsedPath);
    const locked = next.lockedPaths.includes(path);
    if (locked && !valuesEqual(approvedValue, draftValue)) {
        throw new CharacterMemoryReviewError(
            `Dữ kiện ${path} đang bị khóa`,
            'IH46_CHARACTER_MEMORY_FACT_LOCKED',
        );
    }

    const shouldLock = options.lock === true;
    const approvedChanged = !valuesEqual(approvedValue, draftValue);
    const lockChanged = shouldLock && !locked;
    writeFact(next.approved, parsedPath, deepClone(draftValue));
    if (shouldLock) next.lockedPaths = uniqueStrings([...next.lockedPaths, path]);
    next.draft.reviewState = normalizeReviewState(next.draft.reviewState);
    next.draft.reviewState[path] = 'approved';
    next.provenance = mergeProvenance(next.provenance, next.draft.provenance);
    if (approvedChanged || lockChanged) next.revision += 1;
    return next;
}

/**
 * Reject one proposed fact while keeping any existing approved value.
 *
 * @param {object} memory
 * @param {string} path
 * @returns {object}
 */
export function rejectCharacterMemoryDraftFact(memory, path) {
    const parsedPath = parseFactPath(path);
    const next = requireDraft(memory);
    const draftValue = readFact(next.draft, parsedPath);
    if (!isReviewableValue(draftValue)) {
        throw new CharacterMemoryReviewError(
            `Bản nháp không có dữ kiện ${path}`,
            'IH46_CHARACTER_MEMORY_FACT_NOT_FOUND',
        );
    }
    next.draft.reviewState = normalizeReviewState(next.draft.reviewState);
    next.draft.reviewState[path] = 'rejected';
    return next;
}

/**
 * Lock or unlock an approved fact. Lock changes create a new approved revision.
 *
 * @param {object} memory
 * @param {string} path
 * @param {boolean} locked
 * @returns {object}
 */
export function setCharacterMemoryFactLocked(memory, path, locked) {
    const parsedPath = parseFactPath(path);
    const next = prepareCharacterMemory(memory);
    if (!isReviewableValue(readFact(next.approved, parsedPath))) {
        throw new CharacterMemoryReviewError(
            `Chưa có dữ kiện đã duyệt ${path} để khóa`,
            'IH46_CHARACTER_MEMORY_APPROVED_FACT_NOT_FOUND',
        );
    }

    const wasLocked = next.lockedPaths.includes(path);
    if (locked) next.lockedPaths = uniqueStrings([...next.lockedPaths, path]);
    else next.lockedPaths = next.lockedPaths.filter(item => item !== path);
    if (wasLocked !== Boolean(locked)) next.revision += 1;
    return next;
}

function createFactView(memory, path, value, draft) {
    const evidence = draft ? collectEvidence(memory.draft?.evidence, path) : null;
    const reviewState = normalizeReviewState(memory.draft?.reviewState);
    return {
        path,
        section: path.includes('.') ? path.split('.')[0] : path,
        key: path.includes('.') ? path.split('.').slice(1).join('.') : path,
        value: deepClone(value),
        status: draft ? reviewState[path] || 'pending' : 'approved',
        locked: memory.lockedPaths.includes(path),
        confidence: evidence?.confidence ?? null,
        sourceIds: evidence?.sourceIds || [],
    };
}

function collectEvidence(evidence, path) {
    if (!isPlainObject(evidence)) return null;
    const entries = Object.entries(evidence).filter(([evidencePath]) => (
        evidencePath === path || evidencePath.startsWith(`${path}.`)
    ));
    if (entries.length === 0) return null;
    return {
        confidence: Math.max(
            ...entries.map(([, item]) => Number(item?.confidence) || 0),
        ),
        sourceIds: uniqueStrings(entries.flatMap(([, item]) => (
            Array.isArray(item?.sourceIds) ? item.sourceIds : []
        ))),
    };
}

function requireDraft(memory) {
    const next = prepareCharacterMemory(memory);
    if (!isPlainObject(next.draft)) {
        throw new CharacterMemoryReviewError(
            'Chưa có bản nháp Character Memory để duyệt',
            'IH46_CHARACTER_MEMORY_DRAFT_NOT_FOUND',
        );
    }
    next.draft.reviewState = normalizeReviewState(next.draft.reviewState);
    return next;
}

function parseFactPath(path) {
    const normalized = String(path || '').trim();
    if (LIST_FACT_PATHS.has(normalized)) {
        return { path: normalized, section: normalized, key: null, list: true };
    }
    const match = /^(identity|appearance)\.([a-zA-Z][a-zA-Z0-9_]{0,63})$/.exec(normalized);
    if (!match) {
        throw new CharacterMemoryReviewError(
            `Đường dẫn Character Memory không hợp lệ: ${normalized || '(rỗng)'}`,
            'IH46_CHARACTER_MEMORY_INVALID_FACT_PATH',
        );
    }
    return {
        path: normalized,
        section: match[1],
        key: match[2],
        list: false,
    };
}

function readFact(container, parsedPath) {
    if (!isPlainObject(container)) return undefined;
    if (parsedPath.list) return container[parsedPath.section];
    if (!isPlainObject(container[parsedPath.section])) return undefined;
    return container[parsedPath.section][parsedPath.key];
}

function writeFact(container, parsedPath, value) {
    if (parsedPath.list) {
        container[parsedPath.section] = deepClone(value);
        return;
    }
    if (!isPlainObject(container[parsedPath.section])) {
        container[parsedPath.section] = {};
    }
    container[parsedPath.section][parsedPath.key] = deepClone(value);
}

function normalizeFactValue(parsedPath, value) {
    if (parsedPath.list || Array.isArray(value)) return normalizeStringList(value);
    if (typeof value !== 'string') {
        throw new CharacterMemoryReviewError(
            `Giá trị ${parsedPath.path} phải là chuỗi hoặc danh sách chuỗi`,
            'IH46_CHARACTER_MEMORY_INVALID_FACT_VALUE',
        );
    }
    return value.trim().slice(0, 500);
}

function normalizeStringList(value) {
    if (!Array.isArray(value)) return [];
    return uniqueStrings(
        value
            .slice(0, 32)
            .filter(item => typeof item === 'string')
            .map(item => item.trim().slice(0, 500))
            .filter(Boolean),
    );
}

function normalizeReviewState(value) {
    if (!isPlainObject(value)) return {};
    const normalized = {};
    for (const [path, status] of Object.entries(value)) {
        if (REVIEW_STATUS.has(status)) normalized[path] = status;
    }
    return normalized;
}

function mergeProvenance(current, incoming) {
    const items = [
        ...(Array.isArray(current) ? current : []),
        ...(Array.isArray(incoming) ? incoming : []),
    ].map(deepClone);
    const seen = new Set();
    return items.filter(item => {
        const key = isPlainObject(item)
            ? `${String(item.id || '')}\u0000${String(item.contentHash || '')}`
            : JSON.stringify(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function isReviewableValue(value) {
    if (typeof value === 'string') return Boolean(value.trim());
    return Array.isArray(value) && normalizeStringList(value).length > 0;
}

function valuesEqual(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}

function uniqueStrings(values) {
    return [...new Set(
        values
            .filter(value => typeof value === 'string')
            .map(value => value.trim())
            .filter(Boolean),
    )];
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
