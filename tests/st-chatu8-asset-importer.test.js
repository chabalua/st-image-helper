import assert from 'node:assert/strict';
import test from 'node:test';

import { createDefaultSettings } from '../lib/schema.js';
import {
    applyStChatu8ImportPlan,
    detectStChatu8ImportFormat,
    parseStChatu8Import,
    prepareStChatu8Import,
    rollbackStChatu8Import,
    ST_CHATU8_IMPORT_FORMAT,
    StChatu8ImportError,
} from '../lib/st-chatu8-asset-importer.js';

const IMPORT_TIME = '2026-07-26T09:00:00.000Z';

test('G3 detects local settings, direct collections, single presets, and encrypted adapters', async () => {
    const source = createStChatu8Source();
    assert.equal(
        detectStChatu8ImportFormat({ extension_settings: { 'st-chatu8': source } }),
        ST_CHATU8_IMPORT_FORMAT.SILLY_TAVERN_SETTINGS,
    );
    assert.equal(
        detectStChatu8ImportFormat(source),
        ST_CHATU8_IMPORT_FORMAT.COLLECTIONS,
    );
    assert.equal(
        detectStChatu8ImportFormat(source.characterPresets.Hero),
        ST_CHATU8_IMPORT_FORMAT.CHARACTER_PRESET,
    );
    assert.equal(
        detectStChatu8ImportFormat(source.outfitPresets.Casual),
        ST_CHATU8_IMPORT_FORMAT.OUTFIT_PRESET,
    );

    const parsed = await parseStChatu8Import(
        { encrypted: true, payload: 'fixture' },
        { decryptImportData: async () => source },
    );
    assert.equal(parsed.encrypted, true);
    assert.equal(parsed.format, ST_CHATU8_IMPORT_FORMAT.COLLECTIONS);
    assert.equal(Object.keys(parsed.collections.characterPresets).length, 1);
});

test('G3 dry-run maps every supported collection, preserves raw fields, and reports images', async () => {
    const source = createStChatu8Source();
    const sourceBefore = structuredClone(source);
    const current = createDefaultSettings();
    current.fixtureUnknownRoot = { keep: true };

    const plan = await prepareStChatu8Import({
        source,
        currentSettings: current,
        now: IMPORT_TIME,
        imageResolver: async imageId => (
            imageId === 'photo-found'
                ? { storage: 'copied', mediaId: 'media:photo-found' }
                : null
        ),
    });

    assert.equal(plan.available, true);
    assert.equal(plan.requiresConfirmation, true);
    assert.equal(plan.report.sourceCounts.characters, 1);
    assert.equal(plan.report.sourceCounts.outfits, 1);
    assert.equal(plan.report.sourceCounts.characterEnablePresets, 1);
    assert.equal(plan.report.sourceCounts.outfitEnablePresets, 1);
    assert.equal(plan.report.sourceCounts.characterCommonPresets, 1);
    assert.equal(plan.report.plannedCounts.characters, 1);
    assert.equal(plan.report.plannedCounts.outfits, 1);
    assert.equal(plan.report.plannedCounts.scenePresets, 3);
    assert.equal(plan.report.images.referenced, 2);
    assert.equal(plan.report.images.found, 1);
    assert.equal(plan.report.images.missing, 1);
    assert.deepEqual(plan.report.images.missingIds, ['photo-missing']);
    assert.ok(plan.report.unknownFields.some(item => (
        item.collection === 'characterPresets'
        && item.presetName === 'Hero'
        && item.fields.includes('futureCharacterField')
    )));

    const characters = Object.values(plan.nextSettings.characterLibrary.characters);
    const outfits = Object.values(plan.nextSettings.characterLibrary.outfits);
    const scenes = Object.values(plan.nextSettings.characterLibrary.scenePresets);
    assert.equal(characters[0].displayName, 'Anh hùng');
    assert.deepEqual(characters[0].aliases, ['Hero']);
    assert.equal(characters[0].source.type, 'st-chatu8');
    assert.equal(characters[0].source.originalName, 'Hero');
    assert.equal(characters[0].source.raw.futureCharacterField.keep, true);
    assert.equal(characters[0].imageRefs[0].status, 'available');
    assert.equal(characters[0].imageRefs[1].status, 'missing');
    assert.equal(outfits[0].parts.upperFront, 'white shirt');
    assert.equal(outfits[0].parts.fullFront, 'white shirt, blue jeans');
    assert.equal(outfits[0].ownerCharacterId, characters[0].id);
    assert.equal(scenes.length, 3);
    assert.ok(scenes.some(scene => scene.importKind === 'character-enable'));
    assert.ok(scenes.some(scene => scene.importKind === 'character-common'));
    assert.ok(scenes.some(scene => scene.importKind === 'outfit-enable'));
    assert.equal(plan.nextSettings.fixtureUnknownRoot.keep, true);
    assert.deepEqual(source, sourceBefore);
});

test('G3 skips an identical fingerprint and keeps a same-name different preset with a source suffix', async () => {
    const source = createStChatu8Source();
    const first = await prepareStChatu8Import({
        source,
        currentSettings: createDefaultSettings(),
        now: IMPORT_TIME,
    });
    const repeated = await prepareStChatu8Import({
        source,
        currentSettings: first.nextSettings,
        now: '2026-07-26T09:05:00.000Z',
    });

    assert.equal(repeated.report.plannedCounts.characters, 0);
    assert.equal(repeated.report.plannedCounts.outfits, 0);
    assert.equal(repeated.report.plannedCounts.scenePresets, 0);
    assert.equal(repeated.report.skippedSameFingerprint.length, 5);

    const changed = createStChatu8Source();
    changed.characterPresets.Hero.characterTraits = 'different content';
    const duplicateName = await prepareStChatu8Import({
        source: changed,
        currentSettings: first.nextSettings,
        now: '2026-07-26T09:10:00.000Z',
    });
    const heroNames = Object.values(duplicateName.nextSettings.characterLibrary.characters)
        .map(item => item.displayName);
    assert.deepEqual(heroNames.sort(), ['Anh hùng', 'Anh hùng (chatu8)'].sort());
    assert.ok(duplicateName.report.duplicateNames.some(item => (
        item.collection === 'characterPresets'
        && item.resolvedName === 'Anh hùng (chatu8)'
    )));
});

test('G3 refuses an unconfirmed or stale apply plan', async () => {
    let live = createDefaultSettings();
    const plan = await prepareStChatu8Import({
        source: createStChatu8Source(),
        currentSettings: live,
        now: IMPORT_TIME,
    });
    const adapter = createAdapter(() => live, value => { live = value; });

    await assert.rejects(
        applyStChatu8ImportPlan(plan, adapter),
        error => error instanceof StChatu8ImportError && error.code === 'ST_CHATU8_CONFIRMATION_REQUIRED',
    );

    live.fixtureChangedAfterDryRun = true;
    await assert.rejects(
        applyStChatu8ImportPlan(plan, adapter, {
            confirmationToken: plan.confirmationToken,
        }),
        error => error instanceof StChatu8ImportError && error.code === 'ST_CHATU8_PLAN_STALE',
    );
});

test('G3 apply is transactional and restores exact settings if persistence fails', async () => {
    let live = createDefaultSettings();
    live.fixtureBeforeApply = { exact: true };
    const before = structuredClone(live);
    let persistCount = 0;
    const plan = await prepareStChatu8Import({
        source: createStChatu8Source(),
        currentSettings: live,
        now: IMPORT_TIME,
    });

    await assert.rejects(
        applyStChatu8ImportPlan(plan, {
            ...createAdapter(() => live, value => { live = value; }),
            persist: async () => {
                persistCount++;
                if (persistCount === 1) throw new Error('fixture save failed');
            },
        }, {
            confirmationToken: plan.confirmationToken,
        }),
        error => (
            error instanceof StChatu8ImportError
            && error.code === 'ST_CHATU8_APPLY_FAILED'
            && error.rollbackSucceeded === true
        ),
    );

    assert.equal(persistCount, 2);
    assert.deepEqual(live, before);
});

test('G3 applies once and explicit rollback restores the previous character library', async () => {
    let live = createDefaultSettings();
    live.characterLibrary.futureLibraryField = { keep: true };
    const beforeLibrary = structuredClone(live.characterLibrary);
    const adapter = createAdapter(() => live, value => { live = value; });
    const plan = await prepareStChatu8Import({
        source: createStChatu8Source(),
        currentSettings: live,
        now: IMPORT_TIME,
    });
    const applied = await applyStChatu8ImportPlan(plan, adapter, {
        confirmationToken: plan.confirmationToken,
    });

    assert.equal(applied.noop, false);
    assert.equal(Object.keys(live.characterLibrary.characters).length, 1);
    assert.equal(live.migration.stChatu8Backups.length, 1);

    await rollbackStChatu8Import(applied.backup.id, adapter);
    assert.deepEqual(live.characterLibrary, beforeLibrary);
    assert.equal(live.migration.lastStChatu8RollbackAt, IMPORT_TIME);
});

function createAdapter(getCurrentSettings, setCurrentSettings) {
    return {
        getCurrentSettings,
        setCurrentSettings,
        persist: async () => {},
        now: IMPORT_TIME,
    };
}

function createStChatu8Source() {
    return {
        characterPresetId: 'Hero',
        outfitPresetId: 'Casual',
        characterEnablePresetId: 'Enabled cast',
        outfitEnablePresetId: 'Enabled clothes',
        characterCommonPresetId: 'Common cast',
        characterPresets: {
            Hero: {
                nameCN: 'Anh hùng',
                nameEN: 'Hero',
                characterTraits: 'brave',
                facialFeatures: 'green eyes',
                facialFeaturesBack: 'long hair from behind',
                upperBodySFW: 'white shirt',
                upperBodySFWBack: 'shirt from behind',
                fullBodySFW: 'white shirt, blue jeans',
                fullBodySFWBack: 'full outfit from behind',
                upperBodyNSFW: '',
                upperBodyNSFWBack: '',
                fullBodyNSFW: '',
                fullBodyNSFWBack: '',
                negative: 'blurry',
                outfits: ['Casual'],
                photoImageIds: ['photo-found', 'photo-missing'],
                selectedPhotoIndex: 0,
                photoPrompt: 'portrait reference',
                sendPhoto: true,
                generationContext: 'fixture context',
                generationWorldBook: 'fixture book',
                generationVariables: { mood: 'calm' },
                futureCharacterField: { keep: true },
            },
        },
        outfitPresets: {
            Casual: {
                nameCN: 'Đồ thường',
                nameEN: 'Casual',
                owner: 'Hero',
                upperBody: 'white shirt',
                upperBodyBack: 'shirt from behind',
                fullBody: 'white shirt, blue jeans',
                fullBodyBack: 'full outfit from behind',
                photoImageIds: [],
                selectedPhotoIndex: 0,
                photoPrompt: '',
                sendPhoto: false,
            },
        },
        characterEnablePresets: {
            'Enabled cast': { characters: ['Hero'] },
        },
        outfitEnablePresets: {
            'Enabled clothes': { outfits: ['Casual'] },
        },
        characterCommonPresets: {
            'Common cast': { characters: ['Hero'] },
        },
    };
}
