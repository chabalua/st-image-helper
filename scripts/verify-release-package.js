import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(resolve(rootDir, 'manifest.json'), 'utf8'));
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const result = spawnSync(npmCommand, ['pack', '--dry-run', '--json'], {
    cwd: rootDir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
});

if (result.error) {
    throw result.error;
}

if (result.status !== 0) {
    throw new Error(`npm pack --dry-run failed (${result.status}): ${result.stderr.trim()}`);
}

const reports = JSON.parse(result.stdout.trim());
const report = reports[0];

if (!report || !Array.isArray(report.files)) {
    throw new Error('npm pack --dry-run returned no package file inventory.');
}

const packagedPaths = report.files.map(file => file.path.replaceAll('\\', '/'));
const requiredPaths = [
    'package.json',
    'manifest.json',
    'index.js',
    'style.css',
    'lib/generation-orchestrator.js',
    'ui/components/inline-image-panel.js',
    'ui/pages/overview.js',
    'workflows/anima-local-minimal.json',
    'README.md',
    'CHANGELOG.md',
];
const forbiddenPrefixes = [
    '.codebase-memory/',
    '.github/',
    '.hermes/',
    '.ua/',
    'tests/',
    'scripts/',
    'data/',
    'backups/',
    'node_modules/',
];
const allowedTopLevelFiles = new Set([
    'package.json',
    'manifest.json',
    'index.js',
    'style.css',
    'README.md',
    'CHANGELOG.md',
]);
const allowedRuntimePrefixes = ['lib/', 'ui/', 'workflows/'];

const missing = requiredPaths.filter(path => !packagedPaths.includes(path));
if (missing.length > 0) {
    throw new Error(`Release package is missing runtime files: ${missing.join(', ')}`);
}

const forbidden = packagedPaths.filter(path =>
    forbiddenPrefixes.some(prefix => path.startsWith(prefix)));
if (forbidden.length > 0) {
    throw new Error(`Release package contains internal artifacts: ${forbidden.join(', ')}`);
}

const unexpected = packagedPaths.filter(path => {
    if (allowedTopLevelFiles.has(path)) return false;
    if (/^licen[cs]e(?:\..+)?$/i.test(path)) return false;
    return !allowedRuntimePrefixes.some(prefix => path.startsWith(prefix));
});
if (unexpected.length > 0) {
    throw new Error(`Release package contains files outside the runtime allowlist: ${unexpected.join(', ')}`);
}

if (packageJson.version !== manifest.version) {
    throw new Error(`Version mismatch: package.json=${packageJson.version}, manifest.json=${manifest.version}`);
}

if (manifest.js !== 'index.js' || manifest.css !== 'style.css') {
    throw new Error('Manifest entrypoints do not match the release package contract.');
}

const openGates = [];
if (String(manifest.display_name).toLowerCase().includes('beta')) {
    openGates.push('manifest display_name is still Beta');
}
if (packageJson.license === 'UNLICENSED') {
    openGates.push('license is still UNLICENSED');
}

console.log(`PACKAGE OK: ${report.entryCount} files, ${report.unpackedSize} unpacked bytes`);
if (openGates.length > 0) {
    console.log(`RELEASE GATES OPEN: ${openGates.join('; ')}`);
}
