#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';

function readArgument(name) {
    const index = process.argv.indexOf(name);
    return index >= 0 ? process.argv[index + 1] : null;
}

function valueType(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value;
}

function stableSerialize(value) {
    if (Array.isArray(value)) {
        return `[${value.map((item) => stableSerialize(item)).join(',')}]`;
    }

    if (value && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map((key) => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
            .join(',')}}`;
    }

    return JSON.stringify(value);
}

function fingerprint(value) {
    return crypto.createHash('sha256').update(stableSerialize(value)).digest('hex');
}

function appendPath(base, key, isArray = false) {
    if (isArray) return `${base}[${key}]`;
    return base === '$' ? `$.${key}` : `${base}.${key}`;
}

function resolveRoot(value, rootPath) {
    if (!rootPath) return value;

    return rootPath.split('.').filter(Boolean).reduce((current, key) => {
        if (!current || typeof current !== 'object' || !(key in current)) {
            throw new Error(`Không tìm thấy root JSON: ${rootPath}`);
        }
        return current[key];
    }, value);
}

function describeChange(path, kind, before, after) {
    return {
        path,
        kind,
        beforeType: valueType(before),
        afterType: valueType(after),
        beforeFingerprint: before === undefined ? null : fingerprint(before),
        afterFingerprint: after === undefined ? null : fingerprint(after),
    };
}

function collectChanges(before, after, path, changes, limit) {
    if (changes.length >= limit) return;
    if (Object.is(before, after)) return;

    const beforeType = valueType(before);
    const afterType = valueType(after);
    if (beforeType !== afterType) {
        changes.push(describeChange(path, 'type-changed', before, after));
        return;
    }

    if (beforeType === 'array') {
        const maxLength = Math.max(before.length, after.length);
        for (let index = 0; index < maxLength && changes.length < limit; index += 1) {
            const itemPath = appendPath(path, index, true);
            if (index >= before.length) {
                changes.push(describeChange(itemPath, 'added', undefined, after[index]));
            } else if (index >= after.length) {
                changes.push(describeChange(itemPath, 'removed', before[index], undefined));
            } else {
                collectChanges(before[index], after[index], itemPath, changes, limit);
            }
        }
        return;
    }

    if (beforeType === 'object') {
        const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
        for (const key of keys) {
            if (changes.length >= limit) break;
            const itemPath = appendPath(path, key);
            if (!(key in before)) {
                changes.push(describeChange(itemPath, 'added', undefined, after[key]));
            } else if (!(key in after)) {
                changes.push(describeChange(itemPath, 'removed', before[key], undefined));
            } else {
                collectChanges(before[key], after[key], itemPath, changes, limit);
            }
        }
        return;
    }

    changes.push(describeChange(path, 'changed', before, after));
}

const beforePath = readArgument('--before');
const afterPath = readArgument('--after');
const rootPath = readArgument('--root');
const requestedLimit = Number.parseInt(readArgument('--limit') || '500', 10);
const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? requestedLimit : 500;

if (!beforePath || !afterPath) {
    console.error('Cách dùng: node scripts/audit-settings-diff.js --before <file> --after <file> [--root a.b] [--limit 500]');
    process.exit(1);
}

const beforeDocument = JSON.parse(fs.readFileSync(beforePath, 'utf8'));
const afterDocument = JSON.parse(fs.readFileSync(afterPath, 'utf8'));
const before = resolveRoot(beforeDocument, rootPath);
const after = resolveRoot(afterDocument, rootPath);
const changes = [];
collectChanges(before, after, '$', changes, limit);

console.log(JSON.stringify({
    root: rootPath || '$',
    beforeFingerprint: fingerprint(before),
    afterFingerprint: fingerprint(after),
    identical: changes.length === 0,
    truncated: changes.length >= limit,
    changeCount: changes.length,
    changes,
}, null, 2));
