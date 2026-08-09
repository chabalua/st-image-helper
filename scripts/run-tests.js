import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const testDirectory = path.resolve('tests');
const testFiles = readdirSync(testDirectory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.js'))
    .map(entry => path.join(testDirectory, entry.name))
    .sort((left, right) => left.localeCompare(right));

if (testFiles.length === 0) {
    console.error('Không tìm thấy tệp tests/*.test.js.');
    process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...testFiles], {
    stdio: 'inherit',
});

if (result.error) {
    console.error(result.error.message);
    process.exit(1);
}

process.exit(result.status ?? 1);
