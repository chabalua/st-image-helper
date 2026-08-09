import {
    createLibraryCharacter,
    createLibraryOutfit,
    createScenePreset,
} from './character-library-schema.js';
import { migrateCharacterLibrarySettings } from './character-library-migration.js';

const MAX_STORED_BACKUPS = 5;
const SOURCE_TYPE = 'st-chatu8';

export const ST_CHATU8_IMPORT_FORMAT = Object.freeze({
    SILLY_TAVERN_SETTINGS: 'silly-tavern-settings',
    COLLECTIONS: 'st-chatu8-collections',
    EXPORT_ALL: 'st-chatu8-export-all',
    CHARACTER_PRESET: 'st-chatu8-character-preset',
    OUTFIT_PRESET: 'st-chatu8-outfit-preset',
    CHARACTER_LIST: 'st-chatu8-character-list',
    OUTFIT_LIST: 'st-chatu8-outfit-list',
    ENCRYPTED: 'st-chatu8-encrypted',
    UNKNOWN: 'unknown',
});

const COLLECTION_NAMES = Object.freeze([
    'characterPresets',
    'outfitPresets',
    'characterEnablePresets',
    'outfitEnablePresets',
    'characterCommonPresets',
]);

const ACTIVE_ID_FIELDS = Object.freeze([
    'characterPresetId',
    'outfitPresetId',
    'characterEnablePresetId',
    'outfitEnablePresetId',
    'characterCommonPresetId',
]);

const KNOWN_FIELDS = Object.freeze({
    characterPresets: new Set([
        'id', 'name', 'nameCN', 'nameEN', 'characterTraits',
        'facialFeatures', 'facialFeaturesBack', 'upperBodySFW',
        'upperBodySFWBack', 'fullBodySFW', 'fullBodySFWBack',
        'upperBodyNSFW', 'upperBodyNSFWBack', 'fullBodyNSFW',
        'fullBodyNSFWBack', 'negative', 'outfits', 'photoImageIds',
        'selectedPhotoIndex', 'photoPrompt', 'sendPhoto',
        'generationContext', 'generationWorldBook', 'generationVariables',
    ]),
    outfitPresets: new Set([
        'id', 'name', 'nameCN', 'nameEN', 'owner', 'upperBody',
        'upperBodyBack', 'fullBody', 'fullBodyBack', 'negative',
        'photoImageIds', 'selectedPhotoIndex', 'photoPrompt', 'sendPhoto',
    ]),
    characterEnablePresets: new Set(['id', 'name', 'characters']),
    outfitEnablePresets: new Set(['id', 'name', 'outfits']),
    characterCommonPresets: new Set(['id', 'name', 'characters']),
});

export class StChatu8ImportError extends Error {
    constructor(message, options = {}) {
        super(message, options.cause ? { cause: options.cause } : undefined);
        this.name = 'StChatu8ImportError';
        this.code = options.code || 'ST_CHATU8_IMPORT_ERROR';
        if ('rollbackSucceeded' in options) {
            this.rollbackSucceeded = options.rollbackSucceeded;
        }
    }
}

export function detectStChatu8ImportFormat(input) {
    const candidate = coerceJson(input, { throwOnError: false });
    if (!isPlainObject(candidate)) return ST_CHATU8_IMPORT_FORMAT.UNKNOWN;
    if (looksEncrypted(candidate)) return ST_CHATU8_IMPORT_FORMAT.ENCRYPTED;
    if (isPlainObject(candidate.extension_settings?.['st-chatu8'])) {
        return ST_CHATU8_IMPORT_FORMAT.SILLY_TAVERN_SETTINGS;
    }
    if (hasSupportedCollections(candidate)) {
        return ST_CHATU8_IMPORT_FORMAT.COLLECTIONS;
    }
    const wrapped = getWrappedPayload(candidate);
    if (wrapped && hasSupportedCollections(wrapped)) {
        return ST_CHATU8_IMPORT_FORMAT.EXPORT_ALL;
    }
    const single = getSinglePreset(candidate);
    if (single) return single.format;
    if (looksLikeCharacterPreset(candidate)) {
        return ST_CHATU8_IMPORT_FORMAT.CHARACTER_PRESET;
    }
    if (looksLikeOutfitPreset(candidate)) {
        return ST_CHATU8_IMPORT_FORMAT.OUTFIT_PRESET;
    }
    if (Array.isArray(candidate.characters)) {
        return ST_CHATU8_IMPORT_FORMAT.CHARACTER_LIST;
    }
    if (Array.isArray(candidate.outfits)) {
        return ST_CHATU8_IMPORT_FORMAT.OUTFIT_LIST;
    }
    return ST_CHATU8_IMPORT_FORMAT.UNKNOWN;
}

export async function parseStChatu8Import(input, options = {}) {
    let candidate = coerceJson(input);
    let format = detectStChatu8ImportFormat(candidate);
    let encrypted = false;

    if (
        (format === ST_CHATU8_IMPORT_FORMAT.ENCRYPTED || format === ST_CHATU8_IMPORT_FORMAT.UNKNOWN)
        && typeof options.decryptImportData === 'function'
    ) {
        try {
            candidate = coerceJson(await options.decryptImportData(cloneValue(candidate)));
            format = detectStChatu8ImportFormat(candidate);
            encrypted = true;
        } catch (cause) {
            throw new StChatu8ImportError('Không giải mã được dữ liệu export chatu8', {
                code: 'ST_CHATU8_DECRYPT_FAILED',
                cause,
            });
        }
    }

    if (format === ST_CHATU8_IMPORT_FORMAT.ENCRYPTED) {
        throw new StChatu8ImportError('Dữ liệu chatu8 đã mã hóa cần adapter decryptImportData của chatu8', {
            code: 'ST_CHATU8_DECRYPT_ADAPTER_REQUIRED',
        });
    }
    if (format === ST_CHATU8_IMPORT_FORMAT.UNKNOWN) {
        throw new StChatu8ImportError('Không nhận diện được format preset chatu8', {
            code: 'ST_CHATU8_FORMAT_UNSUPPORTED',
        });
    }

    const normalized = normalizeParsedSource(candidate, format);
    return {
        format: normalized.format,
        encrypted,
        collections: normalized.collections,
        activePresetIds: normalized.activePresetIds,
    };
}

export async function prepareStChatu8Import(options = {}) {
    const parsed = await parseStChatu8Import(options.source, {
        decryptImportData: options.decryptImportData,
    });
    const originalSettings = isPlainObject(options.currentSettings)
        ? cloneValue(options.currentSettings)
        : {};
    const baseFingerprint = await fingerprintValue(originalSettings);
    const next = migrateCharacterLibrarySettings(originalSettings).settings;
    const now = options.now || new Date().toISOString();
    const sourceFingerprint = await fingerprintValue({
        collections: parsed.collections,
        activePresetIds: parsed.activePresetIds,
    });
    const sourceEntries = collectSourceEntries(parsed.collections);
    const report = createDryRunReport(sourceEntries, parsed.activePresetIds);
    const imageLookup = await resolveImages(sourceEntries, options.imageResolver, report);
    const changes = [];
    const warnings = [];
    const characterNameIndex = buildExistingNameIndex(next.characterLibrary.characters);
    const outfitNameIndex = buildExistingNameIndex(next.characterLibrary.outfits);
    const importedCharacterIds = new Map();
    const importedOutfitIds = new Map();
    const pendingCharacterOutfits = [];

    for (const entry of sourceEntries.characterPresets) {
        recordUnknownFields(entry, report);
        const fingerprint = await fingerprintEntry(entry);
        const existing = findBySourceFingerprint(next.characterLibrary.characters, fingerprint);
        if (existing) {
            report.skippedSameFingerprint.push(createSkipRecord(entry, existing.id, fingerprint));
            indexSourceNames(characterNameIndex, entry, existing.id, existing);
            importedCharacterIds.set(entry.originalName, existing.id);
            continue;
        }

        const requestedName = preferredName(entry.originalName, entry.raw);
        const resolvedName = resolveDuplicateName(
            requestedName,
            next.characterLibrary.characters,
            entry,
            report,
        );
        const id = buildImportedId('character', fingerprint);
        const imageRefs = buildImageRefs(entry.raw, imageLookup);
        const character = createLibraryCharacter({
            id,
            displayName: resolvedName,
            aliases: collectAliases(entry.originalName, entry.raw, resolvedName),
            positivePrompt: joinPromptFields(entry.raw, [
                'characterTraits', 'facialFeatures', 'facialFeaturesBack',
                'upperBodySFW', 'upperBodySFWBack', 'fullBodySFW',
                'fullBodySFWBack', 'upperBodyNSFW', 'upperBodyNSFWBack',
                'fullBodyNSFW', 'fullBodyNSFWBack',
            ]),
            negativePrompt: stringValue(entry.raw.negative),
            imageRefs,
            thumbnailRef: selectThumbnailRef(imageRefs, entry.raw.selectedPhotoIndex),
            source: createSource(entry, parsed, now, fingerprint),
        });
        next.characterLibrary.characters[id] = character;
        report.plannedCounts.characters++;
        importedCharacterIds.set(entry.originalName, id);
        indexSourceNames(characterNameIndex, entry, id, character);
        pendingCharacterOutfits.push({ id, names: stringArray(entry.raw.outfits) });
        changes.push(createChange('characterLibrary.characters', id, entry));
    }

    for (const entry of sourceEntries.outfitPresets) {
        recordUnknownFields(entry, report);
        const fingerprint = await fingerprintEntry(entry);
        const existing = findBySourceFingerprint(next.characterLibrary.outfits, fingerprint);
        if (existing) {
            report.skippedSameFingerprint.push(createSkipRecord(entry, existing.id, fingerprint));
            indexSourceNames(outfitNameIndex, entry, existing.id, existing);
            importedOutfitIds.set(entry.originalName, existing.id);
            continue;
        }

        const requestedName = preferredName(entry.originalName, entry.raw);
        const resolvedName = resolveDuplicateName(
            requestedName,
            next.characterLibrary.outfits,
            entry,
            report,
        );
        const id = buildImportedId('outfit', fingerprint);
        const ownerCharacterId = resolveName(characterNameIndex, entry.raw.owner);
        if (stringValue(entry.raw.owner) && !ownerCharacterId) {
            warnings.push(`Không tìm thấy nhân vật chủ sở hữu "${entry.raw.owner}" cho quần áo "${entry.originalName}".`);
        }
        const imageRefs = buildImageRefs(entry.raw, imageLookup);
        const outfit = createLibraryOutfit({
            id,
            displayName: resolvedName,
            aliases: collectAliases(entry.originalName, entry.raw, resolvedName),
            ownerCharacterId,
            parts: {
                upperFront: stringValue(entry.raw.upperBody),
                lowerFront: '',
                upperBack: stringValue(entry.raw.upperBodyBack),
                lowerBack: '',
                fullFront: stringValue(entry.raw.fullBody),
                fullBack: stringValue(entry.raw.fullBodyBack),
            },
            positivePrompt: joinPromptFields(entry.raw, [
                'upperBody', 'upperBodyBack', 'fullBody', 'fullBodyBack',
            ]),
            negativePrompt: stringValue(entry.raw.negative),
            imageRefs,
            thumbnailRef: selectThumbnailRef(imageRefs, entry.raw.selectedPhotoIndex),
            source: createSource(entry, parsed, now, fingerprint),
        });
        next.characterLibrary.outfits[id] = outfit;
        report.plannedCounts.outfits++;
        importedOutfitIds.set(entry.originalName, id);
        indexSourceNames(outfitNameIndex, entry, id, outfit);
        changes.push(createChange('characterLibrary.outfits', id, entry));
    }

    for (const pending of pendingCharacterOutfits) {
        const character = next.characterLibrary.characters[pending.id];
        character.outfitIds = pending.names
            .map(name => resolveName(outfitNameIndex, name))
            .filter(Boolean);
        character.missingOutfitNames = pending.names.filter(name => !resolveName(outfitNameIndex, name));
    }

    const sceneDefinitions = [
        {
            collection: 'characterEnablePresets',
            importKind: 'character-enable',
            namesField: 'characters',
            targetField: 'enabledCharacterIds',
            nameIndex: characterNameIndex,
        },
        {
            collection: 'characterCommonPresets',
            importKind: 'character-common',
            namesField: 'characters',
            targetField: 'commonCharacterIds',
            nameIndex: characterNameIndex,
        },
        {
            collection: 'outfitEnablePresets',
            importKind: 'outfit-enable',
            namesField: 'outfits',
            targetField: 'enabledOutfitIds',
            nameIndex: outfitNameIndex,
        },
    ];

    for (const definition of sceneDefinitions) {
        for (const entry of sourceEntries[definition.collection]) {
            recordUnknownFields(entry, report);
            const fingerprint = await fingerprintEntry(entry);
            const existing = findBySourceFingerprint(next.characterLibrary.scenePresets, fingerprint);
            if (existing) {
                report.skippedSameFingerprint.push(createSkipRecord(entry, existing.id, fingerprint));
                continue;
            }

            const requestedName = preferredName(entry.originalName, entry.raw);
            const resolvedName = resolveDuplicateName(
                requestedName,
                next.characterLibrary.scenePresets,
                entry,
                report,
            );
            const sourceNames = stringArray(entry.raw[definition.namesField]);
            const resolvedIds = sourceNames
                .map(name => resolveName(definition.nameIndex, name))
                .filter(Boolean);
            const missingNames = sourceNames.filter(name => !resolveName(definition.nameIndex, name));
            if (missingNames.length) {
                warnings.push(
                    `Preset "${entry.originalName}" thiếu liên kết: ${missingNames.join(', ')}.`,
                );
            }
            const id = buildImportedId(`scene:${definition.importKind}`, fingerprint);
            const scene = createScenePreset({
                id,
                displayName: resolvedName,
                importKind: definition.importKind,
                [definition.targetField]: resolvedIds,
                missingSourceNames: missingNames,
                characterBindings: definition.namesField === 'characters'
                    ? resolvedIds.map(characterId => ({ characterId, enabled: true }))
                    : [],
                source: createSource(entry, parsed, now, fingerprint),
            });
            next.characterLibrary.scenePresets[id] = scene;
            report.plannedCounts.scenePresets++;
            changes.push(createChange('characterLibrary.scenePresets', id, entry));
        }
    }

    const plannedTotal = Object.values(report.plannedCounts)
        .reduce((sum, value) => sum + value, 0);
    if (plannedTotal > 0) {
        const applied = Array.isArray(next.migration?.appliedStChatu8Fingerprints)
            ? next.migration.appliedStChatu8Fingerprints
            : [];
        next.migration = {
            ...(next.migration || {}),
            appliedStChatu8Fingerprints: [...new Set([...applied, sourceFingerprint])],
            lastStChatu8ImportPreparedAt: now,
        };
    }

    const confirmationToken = plannedTotal > 0
        ? await fingerprintValue({ sourceFingerprint, baseFingerprint })
        : null;
    report.warnings = warnings;

    return {
        available: sourceEntries.total > 0,
        format: parsed.format,
        encrypted: parsed.encrypted,
        readOnlySource: true,
        requiresConfirmation: plannedTotal > 0,
        confirmationToken,
        sourceFingerprint,
        baseFingerprint,
        report,
        changes,
        warnings,
        nextSettings: next,
    };
}

export async function applyStChatu8ImportPlan(plan, adapter, options = {}) {
    validateAdapter(adapter);
    if (!plan?.available) {
        throw new StChatu8ImportError('Không có preset chatu8 hợp lệ để nhập', {
            code: 'ST_CHATU8_SOURCE_MISSING',
        });
    }
    if (!plan.requiresConfirmation) {
        return {
            settings: cloneValue(adapter.getCurrentSettings()),
            backup: null,
            noop: true,
        };
    }
    if (!options.confirmationToken || options.confirmationToken !== plan.confirmationToken) {
        throw new StChatu8ImportError('Cần xác nhận đúng báo cáo dry-run trước khi nhập chatu8', {
            code: 'ST_CHATU8_CONFIRMATION_REQUIRED',
        });
    }

    const previous = cloneValue(adapter.getCurrentSettings());
    if (await fingerprintValue(previous) !== plan.baseFingerprint) {
        throw new StChatu8ImportError('Cài đặt Image Helper đã thay đổi sau dry-run; vui lòng chạy lại dry-run', {
            code: 'ST_CHATU8_PLAN_STALE',
        });
    }

    const now = adapter.now || new Date().toISOString();
    const backup = await createImportBackup(previous, plan, now);
    const next = cloneValue(plan.nextSettings);
    const history = Array.isArray(next.migration?.stChatu8Backups)
        ? next.migration.stChatu8Backups
        : [];
    next.migration = {
        ...(next.migration || {}),
        lastStChatu8ImportAt: now,
        stChatu8BackupKey: backup.id,
        stChatu8Backups: [...history, backup].slice(-MAX_STORED_BACKUPS),
    };

    return commitWithRollback({
        previous,
        next,
        adapter,
        failureMessage: 'Không lưu được import chatu8; cài đặt trước đó đã được khôi phục',
        failureCode: 'ST_CHATU8_APPLY_FAILED',
        success: { settings: next, backup, noop: false },
    });
}

export async function rollbackStChatu8Import(backupId, adapter) {
    validateAdapter(adapter);
    const previous = cloneValue(adapter.getCurrentSettings());
    const backups = Array.isArray(previous.migration?.stChatu8Backups)
        ? previous.migration.stChatu8Backups
        : [];
    const backup = backups.find(item => item.id === backupId);
    if (!backup) {
        throw new StChatu8ImportError('Không tìm thấy backup import chatu8', {
            code: 'ST_CHATU8_BACKUP_NOT_FOUND',
        });
    }

    const next = cloneValue(previous);
    next.characterLibrary = cloneValue(backup.characterLibrary);
    next.migration = {
        ...(next.migration || {}),
        appliedStChatu8Fingerprints: cloneValue(backup.appliedFingerprints || []),
        lastStChatu8RollbackAt: adapter.now || new Date().toISOString(),
    };

    return commitWithRollback({
        previous,
        next,
        adapter,
        failureMessage: 'Không rollback được import chatu8; cài đặt trước rollback đã được khôi phục',
        failureCode: 'ST_CHATU8_ROLLBACK_FAILED',
        success: { settings: next, backup, noop: false },
    });
}

function normalizeParsedSource(candidate, format) {
    if (format === ST_CHATU8_IMPORT_FORMAT.SILLY_TAVERN_SETTINGS) {
        return normalizeCollections(candidate.extension_settings['st-chatu8'], format);
    }
    if (format === ST_CHATU8_IMPORT_FORMAT.COLLECTIONS) {
        return normalizeCollections(candidate, format);
    }
    if (format === ST_CHATU8_IMPORT_FORMAT.EXPORT_ALL) {
        return normalizeCollections(getWrappedPayload(candidate), format);
    }

    const single = getSinglePreset(candidate) || {
        format,
        raw: candidate,
        originalName: preferredName('', candidate),
    };
    const collections = createEmptyCollections();
    const target = collectionForFormat(single.format);
    collections[target][single.originalName] = cloneValue(single.raw);
    return {
        format: single.format,
        collections,
        activePresetIds: {},
    };
}

function normalizeCollections(source, format) {
    const collections = createEmptyCollections();
    for (const name of COLLECTION_NAMES) {
        collections[name] = normalizeCollection(source?.[name], name);
    }
    const activePresetIds = Object.fromEntries(
        ACTIVE_ID_FIELDS
            .filter(field => source?.[field] !== undefined)
            .map(field => [field, cloneValue(source[field])]),
    );
    return { format, collections, activePresetIds };
}

function normalizeCollection(value, collection) {
    if (value === undefined || value === null) return {};
    if (Array.isArray(value)) {
        return Object.fromEntries(value.map((raw, index) => {
            if (!isPlainObject(raw)) {
                throw new StChatu8ImportError(`Preset ${collection}[${index}] không phải object`, {
                    code: 'ST_CHATU8_PRESET_INVALID',
                });
            }
            const name = preferredName(`${collection}-${index + 1}`, raw);
            return [name, cloneValue(raw)];
        }));
    }
    if (!isPlainObject(value)) {
        throw new StChatu8ImportError(`Collection ${collection} không phải object hoặc array`, {
            code: 'ST_CHATU8_COLLECTION_INVALID',
        });
    }
    return Object.fromEntries(Object.entries(value).map(([name, raw]) => {
        if (!isPlainObject(raw)) {
            throw new StChatu8ImportError(`Preset ${collection}.${name} không phải object`, {
                code: 'ST_CHATU8_PRESET_INVALID',
            });
        }
        return [name, cloneValue(raw)];
    }));
}

function collectSourceEntries(collections) {
    const result = { total: 0 };
    for (const collection of COLLECTION_NAMES) {
        result[collection] = Object.entries(collections[collection] || {})
            .map(([originalName, raw]) => ({ collection, originalName, raw }));
        result.total += result[collection].length;
    }
    return result;
}

function createDryRunReport(entries, activePresetIds) {
    return {
        sourceCounts: {
            characters: entries.characterPresets.length,
            outfits: entries.outfitPresets.length,
            characterEnablePresets: entries.characterEnablePresets.length,
            outfitEnablePresets: entries.outfitEnablePresets.length,
            characterCommonPresets: entries.characterCommonPresets.length,
        },
        plannedCounts: { characters: 0, outfits: 0, scenePresets: 0 },
        activePresetIds: cloneValue(activePresetIds),
        images: {
            referenced: 0,
            uniqueReferenced: 0,
            found: 0,
            missing: 0,
            foundIds: [],
            missingIds: [],
        },
        duplicateNames: [],
        skippedSameFingerprint: [],
        unknownFields: [],
        warnings: [],
    };
}

async function resolveImages(entries, imageResolver, report) {
    const ids = [];
    for (const collection of ['characterPresets', 'outfitPresets']) {
        for (const entry of entries[collection]) {
            ids.push(...stringArray(entry.raw.photoImageIds));
        }
    }
    const uniqueIds = [...new Set(ids)];
    report.images.referenced = ids.length;
    report.images.uniqueReferenced = uniqueIds.length;
    const lookup = new Map();
    for (const id of uniqueIds) {
        let resolved = null;
        if (typeof imageResolver === 'function') {
            try {
                resolved = await imageResolver(id);
            } catch {
                resolved = null;
            }
        }
        if (resolved) {
            report.images.foundIds.push(id);
            lookup.set(id, { status: 'available', resolved: cloneValue(resolved) });
        } else {
            report.images.missingIds.push(id);
            lookup.set(id, { status: 'missing', resolved: null });
        }
    }
    report.images.found = report.images.foundIds.length;
    report.images.missing = report.images.missingIds.length;
    return lookup;
}

function buildImageRefs(raw, imageLookup) {
    return stringArray(raw.photoImageIds).map(originalId => {
        const image = imageLookup.get(originalId) || { status: 'missing', resolved: null };
        return {
            id: `st-chatu8-image:${encodeURIComponent(originalId)}`,
            source: SOURCE_TYPE,
            originalId,
            status: image.status,
            ...(image.resolved || {}),
        };
    });
}

function selectThumbnailRef(imageRefs, selectedPhotoIndex) {
    const index = Number.isInteger(selectedPhotoIndex) ? selectedPhotoIndex : 0;
    const selected = imageRefs[index];
    return selected?.status === 'available' ? cloneValue(selected) : null;
}

function createSource(entry, parsed, now, fingerprint) {
    return {
        type: SOURCE_TYPE,
        collection: entry.collection,
        originalId: stringValue(entry.raw.id) || entry.originalName,
        originalName: entry.originalName,
        importedAt: now,
        fingerprint,
        importFormat: parsed.format,
        encrypted: parsed.encrypted,
        raw: cloneValue(entry.raw),
    };
}

function recordUnknownFields(entry, report) {
    const known = KNOWN_FIELDS[entry.collection] || new Set();
    const fields = Object.keys(entry.raw).filter(field => !known.has(field)).sort();
    if (fields.length) {
        report.unknownFields.push({
            collection: entry.collection,
            presetName: entry.originalName,
            fields,
        });
    }
}

function resolveDuplicateName(requestedName, collection, entry, report) {
    const existingNames = new Set(Object.values(collection).map(item => normalizedName(item.displayName)));
    if (!existingNames.has(normalizedName(requestedName))) return requestedName;
    let index = 1;
    let resolvedName = `${requestedName} (chatu8)`;
    while (existingNames.has(normalizedName(resolvedName))) {
        index++;
        resolvedName = `${requestedName} (chatu8 ${index})`;
    }
    report.duplicateNames.push({
        collection: entry.collection,
        originalName: entry.originalName,
        requestedName,
        resolvedName,
    });
    return resolvedName;
}

function buildExistingNameIndex(collection) {
    const index = new Map();
    for (const item of Object.values(collection || {})) {
        for (const name of [item.displayName, ...(Array.isArray(item.aliases) ? item.aliases : [])]) {
            if (stringValue(name)) index.set(normalizedName(name), item.id);
        }
        if (stringValue(item.source?.originalName)) {
            index.set(normalizedName(item.source.originalName), item.id);
        }
    }
    return index;
}

function indexSourceNames(index, entry, id, asset) {
    const names = [
        entry.originalName,
        entry.raw.name,
        entry.raw.nameCN,
        entry.raw.nameEN,
        asset?.displayName,
        ...(Array.isArray(asset?.aliases) ? asset.aliases : []),
    ];
    for (const name of names) {
        if (stringValue(name)) index.set(normalizedName(name), id);
    }
}

function resolveName(index, value) {
    const name = stringValue(value);
    return name ? index.get(normalizedName(name)) || null : null;
}

function findBySourceFingerprint(collection, fingerprint) {
    return Object.values(collection || {}).find(item => (
        item?.source?.type === SOURCE_TYPE
        && item.source.fingerprint === fingerprint
    ));
}

function collectAliases(originalName, raw, displayName) {
    return [...new Set([
        stringValue(originalName),
        stringValue(raw.name),
        stringValue(raw.nameCN),
        stringValue(raw.nameEN),
    ].filter(name => name && normalizedName(name) !== normalizedName(displayName)))];
}

function preferredName(fallback, raw) {
    return stringValue(raw?.nameCN)
        || stringValue(raw?.nameEN)
        || stringValue(raw?.name)
        || stringValue(fallback)
        || 'Preset chatu8';
}

function joinPromptFields(raw, fields) {
    return [...new Set(fields.map(field => stringValue(raw[field])).filter(Boolean))].join(', ');
}

function createChange(path, id, entry) {
    return {
        path: `${path}.${id}`,
        action: 'add',
        sourceCollection: entry.collection,
        sourceName: entry.originalName,
    };
}

function createSkipRecord(entry, id, fingerprint) {
    return {
        collection: entry.collection,
        originalName: entry.originalName,
        existingId: id,
        fingerprint,
    };
}

async function fingerprintEntry(entry) {
    return fingerprintValue({ collection: entry.collection, raw: entry.raw });
}

function buildImportedId(kind, fingerprint) {
    return `${kind}:st-chatu8:${fingerprint.slice(0, 20)}`;
}

async function createImportBackup(previous, plan, now) {
    const appliedFingerprints = Array.isArray(previous.migration?.appliedStChatu8Fingerprints)
        ? previous.migration.appliedStChatu8Fingerprints
        : [];
    const idFingerprint = await fingerprintValue({
        sourceFingerprint: plan.sourceFingerprint,
        baseFingerprint: plan.baseFingerprint,
        now,
    });
    return {
        id: `st-chatu8-backup:${idFingerprint.slice(0, 20)}`,
        createdAt: now,
        sourceFingerprint: plan.sourceFingerprint,
        characterLibrary: cloneValue(previous.characterLibrary),
        appliedFingerprints: cloneValue(appliedFingerprints),
    };
}

async function commitWithRollback(options) {
    const { previous, next, adapter, failureMessage, failureCode, success } = options;
    adapter.setCurrentSettings(cloneValue(next));
    try {
        await adapter.persist();
        return success;
    } catch (cause) {
        let rollbackSucceeded = false;
        try {
            adapter.setCurrentSettings(cloneValue(previous));
            await adapter.persist();
            rollbackSucceeded = true;
        } catch {
            rollbackSucceeded = false;
        }
        throw new StChatu8ImportError(failureMessage, {
            code: failureCode,
            cause,
            rollbackSucceeded,
        });
    }
}

function validateAdapter(adapter) {
    if (
        typeof adapter?.getCurrentSettings !== 'function'
        || typeof adapter?.setCurrentSettings !== 'function'
        || typeof adapter?.persist !== 'function'
    ) {
        throw new StChatu8ImportError('Adapter import chatu8 không hợp lệ', {
            code: 'ST_CHATU8_ADAPTER_INVALID',
        });
    }
}

async function fingerprintValue(value) {
    if (!globalThis.crypto?.subtle) {
        throw new StChatu8ImportError('Trình duyệt không hỗ trợ Web Crypto SHA-256', {
            code: 'ST_CHATU8_SHA256_UNAVAILABLE',
        });
    }
    const bytes = new TextEncoder().encode(stableJson(value));
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('');
}

function stableJson(value) {
    return JSON.stringify(sortForStableJson(value));
}

function sortForStableJson(value) {
    if (Array.isArray(value)) return value.map(sortForStableJson);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map(key => [key, sortForStableJson(value[key])]),
    );
}

function getWrappedPayload(candidate) {
    for (const key of ['data', 'presets', 'settings', 'config', 'payload']) {
        if (isPlainObject(candidate[key]) && hasSupportedCollections(candidate[key])) {
            return candidate[key];
        }
    }
    if (isPlainObject(candidate['st-chatu8']) && hasSupportedCollections(candidate['st-chatu8'])) {
        return candidate['st-chatu8'];
    }
    return null;
}

function getSinglePreset(candidate) {
    const raw = isPlainObject(candidate.preset)
        ? candidate.preset
        : isPlainObject(candidate.data) && !hasSupportedCollections(candidate.data)
            ? candidate.data
            : null;
    if (!raw) return null;
    const format = formatFromKind(candidate.type || candidate.kind || candidate.collection)
        || detectStChatu8ImportFormat(raw);
    if (!isSingleFormat(format)) return null;
    return {
        format,
        raw,
        originalName: stringValue(candidate.presetName)
            || stringValue(candidate.name)
            || stringValue(candidate.id)
            || preferredName('', raw),
    };
}

function formatFromKind(value) {
    const kind = normalizedName(value).replace(/[\s_-]+/g, '');
    if (['character', 'characterpreset', 'characterpresets'].includes(kind)) {
        return ST_CHATU8_IMPORT_FORMAT.CHARACTER_PRESET;
    }
    if (['outfit', 'outfitpreset', 'outfitpresets'].includes(kind)) {
        return ST_CHATU8_IMPORT_FORMAT.OUTFIT_PRESET;
    }
    if (['characterenable', 'characterenablepreset', 'charactercommon'].includes(kind)) {
        return ST_CHATU8_IMPORT_FORMAT.CHARACTER_LIST;
    }
    if (['outfitenable', 'outfitenablepreset'].includes(kind)) {
        return ST_CHATU8_IMPORT_FORMAT.OUTFIT_LIST;
    }
    return null;
}

function collectionForFormat(format) {
    if (format === ST_CHATU8_IMPORT_FORMAT.CHARACTER_PRESET) return 'characterPresets';
    if (format === ST_CHATU8_IMPORT_FORMAT.OUTFIT_PRESET) return 'outfitPresets';
    if (format === ST_CHATU8_IMPORT_FORMAT.CHARACTER_LIST) return 'characterEnablePresets';
    if (format === ST_CHATU8_IMPORT_FORMAT.OUTFIT_LIST) return 'outfitEnablePresets';
    throw new StChatu8ImportError('Format preset đơn chatu8 không được hỗ trợ', {
        code: 'ST_CHATU8_SINGLE_FORMAT_UNSUPPORTED',
    });
}

function isSingleFormat(format) {
    return [
        ST_CHATU8_IMPORT_FORMAT.CHARACTER_PRESET,
        ST_CHATU8_IMPORT_FORMAT.OUTFIT_PRESET,
        ST_CHATU8_IMPORT_FORMAT.CHARACTER_LIST,
        ST_CHATU8_IMPORT_FORMAT.OUTFIT_LIST,
    ].includes(format);
}

function looksLikeCharacterPreset(value) {
    return isPlainObject(value) && [
        'characterTraits', 'facialFeatures', 'upperBodySFW',
        'fullBodySFW', 'generationVariables',
    ].some(field => field in value);
}

function looksLikeOutfitPreset(value) {
    return isPlainObject(value) && [
        'owner', 'upperBody', 'upperBodyBack', 'fullBody', 'fullBodyBack',
    ].some(field => field in value);
}

function looksEncrypted(value) {
    if (!isPlainObject(value)) return false;
    if (value.encrypted === true || value.isEncrypted === true || value.__encrypted === true) return true;
    const format = normalizedName(value.format || value.encoding || value.type);
    if (format.includes('encrypted') || format.includes('chatu8-encrypted')) return true;
    return typeof value.encryptedData === 'string'
        || (typeof value.payload === 'string' && format.includes('chatu8'));
}

function hasSupportedCollections(value) {
    return isPlainObject(value) && COLLECTION_NAMES.some(name => name in value);
}

function createEmptyCollections() {
    return Object.fromEntries(COLLECTION_NAMES.map(name => [name, {}]));
}

function coerceJson(value, options = {}) {
    if (typeof value !== 'string') return value;
    try {
        return JSON.parse(value);
    } catch (cause) {
        if (options.throwOnError === false) return null;
        throw new StChatu8ImportError('File import chatu8 không phải JSON hợp lệ', {
            code: 'ST_CHATU8_JSON_INVALID',
            cause,
        });
    }
}

function stringArray(value) {
    return Array.isArray(value)
        ? [...new Set(value.map(stringValue).filter(Boolean))]
        : [];
}

function stringValue(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizedName(value) {
    return stringValue(value).toLocaleLowerCase();
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}
