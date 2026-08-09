import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const roots = ['index.js', 'lib', 'ui', 'scripts', 'tests'];
const files = roots.flatMap(collectJavaScriptFiles).sort((left, right) => left.localeCompare(right));
const failures = [];

for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file], {
        encoding: 'utf8',
    });
    if (result.status !== 0) {
        failures.push({ file, output: result.stderr || result.stdout || 'Unknown syntax error' });
    }
}

if (failures.length > 0) {
    for (const failure of failures) {
        console.error(`SYNTAX FAIL: ${failure.file}\n${failure.output}`);
    }
    process.exit(1);
}

console.log(`SYNTAX OK: ${files.length} JavaScript files`);

function collectJavaScriptFiles(target) {
    const resolved = path.resolve(target);
    const entries = readdirSafe(resolved);
    if (entries === null) return target.endsWith('.js') ? [resolved] : [];

    return entries.flatMap(entry => {
        const child = path.join(resolved, entry.name);
        if (entry.isDirectory()) return collectJavaScriptFiles(child);
        return entry.isFile() && entry.name.endsWith('.js') ? [child] : [];
    });
}

function readdirSafe(target) {
    try {
        return readdirSync(target, { withFileTypes: true });
    } catch (error) {
        if (error?.code === 'ENOTDIR') return null;
        if (error?.code === 'ENOENT') return [];
        throw error;
    }
}
