/**
 * Image Helper v46 — LoRA Binding Service
 * Resolves which LoRAs to apply for a given character/context.
 *
 * Resolution pipeline:
 * 1. Character key → character profile → LoRA bindings
 * 2. Linked lorebooks → lorebook-triggered bindings
 * 3. Always-on bindings (not character-specific)
 * 4. Global LoRAs from settings
 * 5. Priority sort → deduplicate → enforce limit
 *
 * Priority: lower number = higher priority (0 is highest).
 * Deduplication: first occurrence (highest-priority) wins.
 * Conflicts are reported but never silently merged.
 */

import { buildProfileKey, resolveCharacterKey, getCharacterDisplayName } from './character-resolver.js';
import { getLinkedLorebooks } from './lorebook-adapter.js';
import { getSettings } from './store.js';
import { deepClone, validateStrength, validatePriority } from './schema.js';
import {
    EVENTS,
    LORA_ROLE,
    LORA_TRIGGER,
    MAX_LORAS_DEFAULT,
} from './constants.js';
import { emit } from './events.js';
import {
    resolveSceneCharacterProfile,
    resolveSceneCharacters,
} from './scene-character-resolver.js';

/** Machine-readable reasons shown by the Character/LoRA preview. */
export const LORA_SKIP_REASON = Object.freeze({
    PROFILE_DISABLED: 'profile-disabled',
    DISABLED: 'disabled',
    MISSING_NAME: 'missing-name',
    TRIGGER_MISMATCH: 'trigger-mismatch',
    INVALID_TRIGGER: 'invalid-trigger',
    DUPLICATE: 'duplicate',
    ZERO_STRENGTH: 'zero-strength',
    LIMIT: 'limit',
});

/**
 * @typedef {object} ResolvedLora
 * @property {string} id - Binding ID
 * @property {string} name - LoRA filename (original, not normalized)
 * @property {string} normalizedName - Lowercase normalized filename
 * @property {number} modelStrength - Validated model strength
 * @property {number} clipStrength - Validated CLIP strength
 * @property {number} priority - Validated priority
 * @property {string} role - Semantic Character/Style/Detail role
 * @property {string} source - Description of where this binding came from
 * @property {object} target - Placement target (strategy, slot, nodeId)
 */

/**
 * @typedef {object} LoraConflict
 * @property {string} normalizedName - The conflicting LoRA filename
 * @property {Array<{ id: string, source: string, modelStrength: number, clipStrength: number, priority: number }>} bindings
 * @property {string} resolution - Which binding won and why
 */

/**
 * @typedef {object} LoraResolutionResult
 * @property {ResolvedLora[]} loras - Final ordered list of LoRAs to apply
 * @property {LoraConflict[]} conflicts - Detected conflicts
 * @property {string[]} warnings - Non-blocking warnings
 * @property {Array<{id: string, name: string, source: string, reason: string, detail: string}>} skipped
 * @property {string|null} characterKey - The resolved character
 * @property {string} displayName - Character display name
 */

/**
 * Resolve the full set of LoRAs for a given character/context.
 *
 * @param {object} context - SillyTavern context from getContext()
 * @param {number} [mesId] - Optional message index (for group chats)
 * @param {{settings?: object}} [options]
 * @returns {Promise<LoraResolutionResult>}
 */
export async function resolveLorasForCharacter(context, mesId, options = {}) {
    return resolveLorasForCharacterKey(
        context,
        resolveCharacterKey(context, mesId),
        options,
    );
}

/**
 * Resolve and combine LoRAs for every known character present in one scene.
 * The single-character resolver remains the compatibility fallback.
 *
 * @param {object} context
 * @param {number} [mesId]
 * @param {{settings?: object, text?: string, manualCharacterKeys?: string[]}} [options]
 * @returns {Promise<LoraResolutionResult & {characters: object[]}>}
 */
export async function resolveLorasForScene(context, mesId, options = {}) {
    const settings = options.settings || getSettings();
    const characters = resolveSceneCharacters(context, mesId, {
        settings,
        text: options.text,
        manualCharacterKeys: options.manualCharacterKeys,
    });
    const resolutions = [];
    if (characters.length === 0) {
        resolutions.push(await resolveLorasForCharacter(context, mesId, options));
    }
    for (const character of characters) {
        resolutions.push(await resolveLorasForCharacterKey(
            context,
            character.characterKey,
            { settings, sceneCharacter: character },
        ));
    }

    const byFilename = new Map();
    const conflicts = [];
    const warnings = [];
    const skipped = [];
    for (const resolution of resolutions) {
        warnings.push(...resolution.warnings);
        skipped.push(...resolution.skipped);
        conflicts.push(...resolution.conflicts);
        for (const lora of resolution.loras) {
            const key = String(lora.normalizedName || lora.name || '').toLocaleLowerCase();
            if (!key) continue;
            const existing = byFilename.get(key);
            if (!existing || lora.priority < existing.priority) {
                if (existing) {
                    skipped.push(_toSkipped(
                        existing,
                        LORA_SKIP_REASON.DUPLICATE,
                        `Trùng LoRA giữa nhiều nhân vật; binding ưu tiên ${lora.priority} được giữ`,
                    ));
                }
                byFilename.set(key, lora);
            } else {
                skipped.push(_toSkipped(
                    lora,
                    LORA_SKIP_REASON.DUPLICATE,
                    `Trùng LoRA giữa nhiều nhân vật; binding ưu tiên ${existing.priority} được giữ`,
                ));
            }
        }
    }

    const maxLoras = typeof settings.maxLoras === 'number' && settings.maxLoras > 0
        ? Math.floor(settings.maxLoras)
        : MAX_LORAS_DEFAULT;
    const ordered = [...byFilename.values()]
        .sort((a, b) => a.priority - b.priority)
        .slice(0, maxLoras);
    const characterResolutions = characters.map((character, index) => ({
        characterId: character.characterId,
        characterKey: character.characterKey,
        displayName: character.displayName,
        loras: ordered.filter(lora => lora.characterId === character.characterId),
        characterLoras: ordered.filter(lora => (
            lora.scope === 'character' && lora.characterId === character.characterId
        )),
        warnings: resolutions[index]?.warnings || [],
        skipped: resolutions[index]?.skipped || [],
        conflicts: resolutions[index]?.conflicts || [],
    }));
    const result = {
        loras: ordered,
        byRole: groupLorasByRole(ordered),
        conflicts,
        warnings,
        skipped,
        characterKey: characters[0]?.characterKey || null,
        displayName: characters.map(character => character.displayName).join(', '),
        characters,
        characterResolutions,
    };
    emit(EVENTS.LORA_RESOLVED, result);
    return result;
}

/**
 * Resolve LoRAs for an explicit avatar key. The Character/LoRA page uses this
 * to preview any selected character without pretending that character is the
 * active SillyTavern chat.
 *
 * @param {object} context
 * @param {string|null} characterKey
 * @param {{settings?: object}} [options]
 * @returns {Promise<LoraResolutionResult>}
 */
export async function resolveLorasForCharacterKey(context, characterKey, options = {}) {
    const settings = options.settings || getSettings();
    const warnings = [];
    const skipped = [];
    const descriptor = options.sceneCharacter || {
        characterKey,
        profileKey: characterKey ? buildProfileKey(characterKey) : '',
    };
    const resolvedProfile = resolveSceneCharacterProfile(settings, descriptor);
    const profile = resolvedProfile.profile;
    const displayName = descriptor.displayName
        || profile?.displayName
        || getCharacterDisplayName(context, characterKey);

    if (!characterKey) {
        warnings.push('Không xác định được nhân vật — chỉ áp dụng LoRA toàn cục');
    }

    const maxLoras = typeof settings.maxLoras === 'number' && settings.maxLoras > 0
        ? Math.floor(settings.maxLoras)
        : MAX_LORAS_DEFAULT;
    const linkedBooks = characterKey && profile?.enabled !== false
        ? await getLinkedLorebooks(context, characterKey)
        : [];
    const candidates = [];
    let order = 0;

    if (profile && Array.isArray(profile.loraBindings)) {
        _collectProfileBindings({
            profile,
            displayName,
            linkedBooks,
            candidates,
            skipped,
            nextOrder: () => order++,
        });
    }

    _collectAlwaysOnBindings(settings, candidates, skipped, () => order++);
    _collectGlobalBindings(settings, candidates, skipped, () => order++);

    candidates.sort((a, b) => a.priority - b.priority || a._order - b._order);

    const { deduplicated, conflicts, duplicates } = _deduplicateByFilename(candidates);
    skipped.push(...duplicates);

    const activeLoras = [];
    for (const candidate of deduplicated) {
        if (candidate.modelStrength === 0 && candidate.clipStrength === 0) {
            skipped.push(_toSkipped(
                candidate,
                LORA_SKIP_REASON.ZERO_STRENGTH,
                'Model strength và CLIP strength đều bằng 0',
            ));
            continue;
        }
        activeLoras.push(candidate);
    }

    const ownedBindingIds = new Set((profile?.loraBindings || [])
        .filter(binding => binding?.trigger?.type !== LORA_TRIGGER.ALWAYS_ON)
        .map(binding => binding?.id)
        .filter(Boolean));
    const loras = activeLoras.slice(0, maxLoras).map(candidate => {
        const lora = _stripInternalFields(candidate);
        const isCharacterOwned = ownedBindingIds.has(lora.id);
        return {
            ...lora,
            scope: isCharacterOwned ? 'character' : 'shared',
            characterId: isCharacterOwned ? descriptor.characterId || null : null,
        };
    });
    const dropped = activeLoras.slice(maxLoras);
    for (const candidate of dropped) {
        skipped.push(_toSkipped(
            candidate,
            LORA_SKIP_REASON.LIMIT,
            `Vượt giới hạn ${maxLoras} LoRA; binding có ưu tiên thấp hơn bị bỏ`,
        ));
    }
    if (dropped.length > 0) {
        warnings.push(
            `Giới hạn ${maxLoras} LoRA — đã bỏ ${dropped.length} LoRA ưu tiên thấp: ` +
            dropped.map(lora => lora.name).join(', '),
        );
    }

    const result = {
        loras,
        byRole: groupLorasByRole(loras),
        conflicts,
        warnings,
        skipped,
        characterKey,
        characterId: descriptor.characterId || null,
        displayName,
        characterLoras: loras.filter(lora => lora.scope === 'character'),
    };

    emit(EVENTS.LORA_RESOLVED, result);
    return result;
}

/**
 * Normalize a LoRA filename for deduplication.
 *
 * - Trims whitespace
 * - Normalizes path separators to forward slashes
 * - Lowercases
 * - Strips known extensions for comparison
 *
 * @param {string} name - Raw LoRA filename/path
 * @returns {string} Normalized name for comparison
 */
export function normalizeLoraFilename(name) {
    if (!name || typeof name !== 'string') return '';

    let normalized = name.trim();

    // Normalize path separators
    normalized = normalized.replace(/\\/g, '/');

    // Lowercase for case-insensitive comparison
    normalized = normalized.toLowerCase();

    // Strip known extensions for comparison purposes
    normalized = normalized.replace(/\.(safetensors|ckpt|pt|bin)$/i, '');

    // Collapse multiple slashes
    normalized = normalized.replace(/\/+/g, '/');

    // Remove leading/trailing slashes
    normalized = normalized.replace(/^\/|\/$/g, '');

    return normalized;
}

/**
 * Check a set of bindings for conflicts (duplicate filenames with different strengths).
 *
 * @param {Array} bindings - Array of candidate bindings
 * @returns {LoraConflict[]} Array of conflict reports
 */
export function checkConflicts(bindings) {
    if (!Array.isArray(bindings) || bindings.length === 0) return [];

    const byName = new Map();

    for (const binding of bindings) {
        if (!binding) continue;
        const loraName = binding.lora?.name || binding.name || '';
        const normalized = normalizeLoraFilename(loraName);
        if (!normalized) continue;

        if (!byName.has(normalized)) {
            byName.set(normalized, []);
        }
        byName.get(normalized).push(binding);
    }

    const conflicts = [];
    for (const [normalizedName, group] of byName) {
        if (group.length < 2) continue;

        // Check if strengths actually differ
        const hasStrengthDiff = group.some((b, i) => {
            if (i === 0) return false;
            const s0 = b.lora || b;
            const s1 = group[0].lora || group[0];
            return s0.modelStrength !== s1.modelStrength ||
                   s0.clipStrength !== s1.clipStrength;
        });

        if (hasStrengthDiff) {
            conflicts.push({
                normalizedName,
                bindings: group.map(b => ({
                    id: b.id || '(unknown)',
                    source: b._source || '(unknown)',
                    modelStrength: (b.lora || b).modelStrength ?? 1.0,
                    clipStrength: (b.lora || b).clipStrength ?? 1.0,
                    priority: b.priority ?? 100,
                    role: normalizeLoraRole(b.role),
                })),
                resolution: `Ưu tiên cao nhất thắng (priority=${group[0].priority ?? 100})`,
            });
        }
    }

    return conflicts;
}

// ─── Private helpers ──────────────────────────────────────────────────

/**
 * Convert a binding (from schema) into a resolved candidate.
 * @param {object} binding - LoRA binding from schema
 * @param {string} source - Human-readable source description
 * @param {number} [order=0] - Stable collection order
 * @returns {ResolvedLora}
 */
function _toCandidate(binding, source, order = 0) {
    const lora = binding.lora || {};
    const target = binding.target ? deepClone(binding.target) : {};

    return {
        id: binding.id || '',
        name: lora.name || '',
        normalizedName: normalizeLoraFilename(lora.name),
        modelStrength: validateStrength(lora.modelStrength),
        clipStrength: validateStrength(lora.clipStrength),
        priority: validatePriority(binding.priority),
        role: normalizeLoraRole(binding.role),
        source,
        target,
        _order: order,
    };
}

/**
 * Collect bindings owned by the selected character and record why inactive
 * bindings were skipped.
 *
 * @param {object} state
 */
function _collectProfileBindings(state) {
    const { profile, displayName, linkedBooks, candidates, skipped, nextOrder } = state;
    if (!Array.isArray(profile.loraBindings)) return;

    if (profile.enabled === false) {
        for (const binding of profile.loraBindings) {
            if (!binding) continue;
            if (binding.trigger?.type === LORA_TRIGGER.ALWAYS_ON) continue;
            skipped.push(_bindingSkipped(
                binding,
                `Nhân vật: ${displayName}`,
                LORA_SKIP_REASON.PROFILE_DISABLED,
                'Profile nhân vật đang tắt',
            ));
        }
        return;
    }

    const linkedBookIds = new Set();
    for (const book of linkedBooks) {
        if (book?.bookId) linkedBookIds.add(String(book.bookId));
        if (book?.bookName) linkedBookIds.add(String(book.bookName));
    }
    const linkedEntryUids = new Set();
    for (const book of linkedBooks) {
        if (!Array.isArray(book.entries)) continue;
        for (const entry of book.entries) {
            if (entry.uid != null) linkedEntryUids.add(String(entry.uid));
        }
    }

    for (const binding of profile.loraBindings) {
        if (!binding) continue;
        const source = `Nhân vật: ${displayName}`;
        const precheck = _validateBindingForCollection(binding, source);
        if (precheck) {
            skipped.push(precheck);
            continue;
        }

        const trigger = binding.trigger || {};
        if (trigger.type === LORA_TRIGGER.CHARACTER) {
            candidates.push(_toCandidate(binding, source, nextOrder()));
        } else if (trigger.type === LORA_TRIGGER.LINKED_LOREBOOK) {
            const bookId = trigger.bookId == null ? '' : String(trigger.bookId);
            if (bookId && linkedBookIds.has(bookId)) {
                const bookName = linkedBooks.find(book =>
                    String(book.bookId) === bookId || String(book.bookName) === bookId,
                )?.bookName || bookId;
                candidates.push(_toCandidate(
                    binding,
                    `Lorebook "${bookName}" → ${displayName}`,
                    nextOrder(),
                ));
            } else {
                skipped.push(_bindingSkipped(
                    binding,
                    source,
                    LORA_SKIP_REASON.TRIGGER_MISMATCH,
                    bookId
                        ? `Lorebook "${bookId}" không liên kết với nhân vật`
                        : 'Trigger Lorebook chưa chọn bookId',
                ));
            }
        } else if (trigger.type === LORA_TRIGGER.LOREBOOK_ENTRY) {
            if (trigger.entryUid != null && linkedEntryUids.has(String(trigger.entryUid))) {
                candidates.push(_toCandidate(
                    binding,
                    `Lorebook entry #${trigger.entryUid} → ${displayName}`,
                    nextOrder(),
                ));
            } else {
                skipped.push(_bindingSkipped(
                    binding,
                    source,
                    LORA_SKIP_REASON.TRIGGER_MISMATCH,
                    trigger.entryUid == null || trigger.entryUid === ''
                        ? 'Trigger Lorebook entry chưa nhập UID'
                        : `Không tìm thấy entry UID ${trigger.entryUid} trong Lorebook liên kết`,
                ));
            }
        } else if (trigger.type !== LORA_TRIGGER.ALWAYS_ON) {
            skipped.push(_bindingSkipped(
                binding,
                source,
                LORA_SKIP_REASON.INVALID_TRIGGER,
                `Trigger "${trigger.type || '(trống)'}" không được hỗ trợ`,
            ));
        }
        // ALWAYS_ON is collected exactly once across all profiles below.
    }
}

/**
 * Collect always-on bindings from ALL character profiles.
 * Always-on bindings fire regardless of which character is active.
 * @param {object} settings
 * @param {ResolvedLora[]} candidates
 * @param {Array} skipped
 * @param {() => number} nextOrder
 */
function _collectAlwaysOnBindings(settings, candidates, skipped, nextOrder) {
    const profiles = settings.characterProfiles || {};

    for (const [profileKey, profile] of Object.entries(profiles)) {
        if (!profile || !Array.isArray(profile.loraBindings)) continue;

        for (const binding of profile.loraBindings) {
            if (!binding) continue;
            if (binding.trigger?.type !== LORA_TRIGGER.ALWAYS_ON) continue;

            const sourceName = profile.displayName || profileKey;
            const source = `Luôn bật (${sourceName})`;
            if (profile.enabled === false) {
                skipped.push(_bindingSkipped(
                    binding,
                    source,
                    LORA_SKIP_REASON.PROFILE_DISABLED,
                    'Profile sở hữu binding luôn bật đang tắt',
                ));
                continue;
            }
            const precheck = _validateBindingForCollection(binding, source);
            if (precheck) {
                skipped.push(precheck);
                continue;
            }
            candidates.push(_toCandidate(binding, source, nextOrder()));
        }
    }
}

/**
 * Collect enabled global bindings.
 */
function _collectGlobalBindings(settings, candidates, skipped, nextOrder) {
    if (!Array.isArray(settings.globalLoras)) return;

    for (const binding of settings.globalLoras) {
        if (!binding) continue;
        const source = 'LoRA toàn cục';
        const precheck = _validateBindingForCollection(binding, source);
        if (precheck) {
            skipped.push(precheck);
            continue;
        }
        candidates.push(_toCandidate(binding, source, nextOrder()));
    }
}

/**
 * Deduplicate candidates by normalized filename.
 * First occurrence (highest priority, since already sorted) wins.
 *
 * @param {ResolvedLora[]} candidates - Sorted candidate list
 * @returns {{
 *   deduplicated: ResolvedLora[],
 *   conflicts: LoraConflict[],
 *   duplicates: Array
 * }}
 */
function _deduplicateByFilename(candidates) {
    const seen = new Map();          // normalizedName → first candidate
    const duplicateGroups = new Map(); // normalizedName → all candidates
    const deduplicated = [];
    const duplicates = [];

    for (const candidate of candidates) {
        if (!candidate.normalizedName) continue;

        if (!seen.has(candidate.normalizedName)) {
            seen.set(candidate.normalizedName, candidate);
            duplicateGroups.set(candidate.normalizedName, [candidate]);
            deduplicated.push(candidate);
        } else {
            duplicateGroups.get(candidate.normalizedName).push(candidate);
            const winner = seen.get(candidate.normalizedName);
            duplicates.push(_toSkipped(
                candidate,
                LORA_SKIP_REASON.DUPLICATE,
                `Trùng filename với "${winner.name}" từ "${winner.source}"; binding ưu tiên cao hơn được giữ`,
            ));
        }
    }

    // Build conflict reports for groups with >1 candidate
    const conflicts = [];
    for (const [normalizedName, group] of duplicateGroups) {
        if (group.length < 2) continue;

        const winner = group[0];
        conflicts.push({
            normalizedName,
            bindings: group.map(c => ({
                id: c.id,
                source: c.source,
                modelStrength: c.modelStrength,
                clipStrength: c.clipStrength,
                priority: c.priority,
                role: c.role,
            })),
            resolution: `Giữ "${winner.name}" từ "${winner.source}" (priority=${winner.priority})`,
        });
    }

    return { deduplicated, conflicts, duplicates };
}

function _validateBindingForCollection(binding, source) {
    if (binding.enabled === false) {
        return _bindingSkipped(
            binding,
            source,
            LORA_SKIP_REASON.DISABLED,
            'Binding đang tắt',
        );
    }
    const name = binding.lora?.name || binding.name || '';
    if (!normalizeLoraFilename(name)) {
        return _bindingSkipped(
            binding,
            source,
            LORA_SKIP_REASON.MISSING_NAME,
            'Chưa nhập filename LoRA',
        );
    }
    return null;
}

function _bindingSkipped(binding, source, reason, detail) {
    const lora = binding.lora || binding;
    return {
        id: binding.id || '',
        name: lora.name || '',
        source,
        role: normalizeLoraRole(binding.role),
        reason,
        detail,
    };
}

function _toSkipped(candidate, reason, detail) {
    return {
        id: candidate.id || '',
        name: candidate.name || '',
        source: candidate.source || '',
        role: normalizeLoraRole(candidate.role),
        reason,
        detail,
    };
}

function _stripInternalFields(candidate) {
    const result = { ...candidate };
    delete result._order;
    return result;
}

function normalizeLoraRole(value) {
    return Object.values(LORA_ROLE).includes(value)
        ? value
        : LORA_ROLE.UNSPECIFIED;
}

function groupLorasByRole(loras) {
    const groups = {
        [LORA_ROLE.CHARACTER]: [],
        [LORA_ROLE.STYLE]: [],
        [LORA_ROLE.DETAIL]: [],
        [LORA_ROLE.UNSPECIFIED]: [],
    };
    for (const lora of loras) {
        groups[normalizeLoraRole(lora.role)].push(lora);
    }
    return groups;
}
