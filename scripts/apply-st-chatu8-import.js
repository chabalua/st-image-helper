import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';

import { EXT_SETTINGS_KEY } from '../lib/constants.js';
import { createDefaultSettings } from '../lib/schema.js';
import {
    applyStChatu8ImportPlan,
    prepareStChatu8Import,
} from '../lib/st-chatu8-asset-importer.js';

const args = parseArgs(process.argv.slice(2));
if (!args.confirmed) {
    throw new Error('Refusing to apply without --confirmed.');
}
if (!args.settings || !args.expectedSha256) {
    throw new Error('Required: --settings <absolute path> --expected-sha256 <sha256>.');
}

const settingsPath = resolve(args.settings);
const serverUrl = String(args.server || 'http://127.0.0.1:8000').replace(/\/$/, '');
const beforeBytes = await readFile(settingsPath);
const beforeSha256 = sha256(beforeBytes);
if (beforeSha256 !== String(args.expectedSha256).toUpperCase()) {
    throw new Error(`Settings SHA-256 changed before apply: ${beforeSha256}.`);
}

const root = JSON.parse(beforeBytes.toString('utf8'));
const sourceBefore = structuredClone(root.extension_settings?.['st-chatu8']);
if (!sourceBefore) {
    throw new Error('extension_settings["st-chatu8"] is missing.');
}

root.extension_settings ||= {};
let liveSettings = root.extension_settings[EXT_SETTINGS_KEY] || createDefaultSettings();
const applyTime = new Date().toISOString();
const plan = await prepareStChatu8Import({
    source: sourceBefore,
    currentSettings: liveSettings,
    now: applyTime,
});
if (!plan.requiresConfirmation) {
    throw new Error('Fresh dry-run has no changes to apply.');
}

const http = await createSillyTavernHttpSession(serverUrl);
let persistCount = 0;
const result = await applyStChatu8ImportPlan(plan, {
    getCurrentSettings: () => liveSettings,
    setCurrentSettings: value => {
        liveSettings = value;
        root.extension_settings[EXT_SETTINGS_KEY] = value;
    },
    persist: async () => {
        persistCount++;
        const response = await fetch(`${serverUrl}/api/settings/save`, {
            method: 'POST',
            headers: http.headers,
            body: JSON.stringify(root),
        });
        const responseBody = await response.text();
        if (!response.ok) {
            throw new Error(`SillyTavern settings save failed: HTTP ${response.status}.`);
        }
        let parsedBody = null;
        try {
            parsedBody = JSON.parse(responseBody);
        } catch {
            parsedBody = null;
        }
        if (parsedBody?.result !== 'ok') {
            throw new Error('SillyTavern settings save did not return result=ok.');
        }
    },
    now: applyTime,
}, {
    confirmationToken: plan.confirmationToken,
});

const afterBytes = await readFile(settingsPath);
const afterSha256 = sha256(afterBytes);
const persistedRoot = JSON.parse(afterBytes.toString('utf8'));
const persistedSource = persistedRoot.extension_settings?.['st-chatu8'];
const persistedSettings = persistedRoot.extension_settings?.[EXT_SETTINGS_KEY];
const repeated = await prepareStChatu8Import({
    source: persistedSource,
    currentSettings: persistedSettings,
    now: new Date().toISOString(),
});
const imported = collectImportedAssets(persistedSettings?.characterLibrary);
const backupStored = Array.isArray(persistedSettings?.migration?.stChatu8Backups)
    && persistedSettings.migration.stChatu8Backups.some(item => item.id === result.backup.id);

const verification = {
    settingsPath,
    serverUrl,
    beforeSha256,
    afterSha256,
    settingsChanged: beforeSha256 !== afterSha256,
    sourceUnchanged: stableJson(sourceBefore) === stableJson(persistedSource),
    persistCount,
    sourceFingerprint: plan.sourceFingerprint,
    sourceCounts: plan.report.sourceCounts,
    appliedCounts: plan.report.plannedCounts,
    skippedDuringApply: plan.report.skippedSameFingerprint.map(item => ({
        collection: item.collection,
        originalName: item.originalName,
        existingId: item.existingId,
    })),
    backupId: result.backup.id,
    backupStored,
    imported,
    repeatedDryRun: {
        requiresConfirmation: repeated.requiresConfirmation,
        plannedCounts: repeated.report.plannedCounts,
        skippedSameFingerprint: repeated.report.skippedSameFingerprint.length,
        warnings: repeated.report.warnings,
    },
};

if (
    !verification.settingsChanged
    || !verification.sourceUnchanged
    || verification.persistCount !== 1
    || !verification.backupStored
    || repeated.requiresConfirmation
    || Object.values(repeated.report.plannedCounts).some(value => value !== 0)
) {
    throw new Error(`Post-apply verification failed: ${JSON.stringify(verification)}`);
}

process.stdout.write(`${JSON.stringify(verification, null, 2)}\n`);

async function createSillyTavernHttpSession(baseUrl) {
    const response = await fetch(`${baseUrl}/csrf-token`);
    if (!response.ok) {
        throw new Error(`Could not obtain SillyTavern CSRF token: HTTP ${response.status}.`);
    }
    const body = await response.json();
    if (!body?.token) {
        throw new Error('SillyTavern CSRF response did not contain a token.');
    }
    const setCookies = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
    const cookie = setCookies.map(value => value.split(';', 1)[0]).join('; ');
    return {
        headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': body.token,
            Cookie: cookie,
        },
    };
}

function collectImportedAssets(library = {}) {
    return {
        characters: selectImported(library.characters),
        outfits: selectImported(library.outfits),
        scenePresets: selectImported(library.scenePresets),
    };
}

function selectImported(collection = {}) {
    return Object.values(collection)
        .filter(item => item?.source?.type === 'st-chatu8')
        .map(item => ({
            id: item.id,
            displayName: item.displayName,
            originalName: item.source.originalName,
            collection: item.source.collection,
            fingerprint: item.source.fingerprint,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
}

function sha256(value) {
    return createHash('sha256').update(value).digest('hex').toUpperCase();
}

function stableJson(value) {
    return JSON.stringify(sortValue(value));
}

function sortValue(value) {
    if (Array.isArray(value)) return value.map(sortValue);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
        Object.keys(value).sort().map(key => [key, sortValue(value[key])]),
    );
}

function parseArgs(values) {
    const parsed = {};
    for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (value === '--confirmed') {
            parsed.confirmed = true;
            continue;
        }
        if (value === '--settings') parsed.settings = values[++index];
        else if (value === '--expected-sha256') parsed.expectedSha256 = values[++index];
        else if (value === '--server') parsed.server = values[++index];
    }
    return parsed;
}
