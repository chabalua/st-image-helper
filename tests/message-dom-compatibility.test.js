import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('P2-04D.5a hidden prompt commits do not rerender dependent SillyTavern message DOM', async () => {
    const source = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const commitStart = source.indexOf('async function commitOwnedPromptMessage');
    const commitEnd = source.indexOf('\n// Panel handler delegation', commitStart);
    const commitSource = source.slice(commitStart, commitEnd);

    assert.ok(commitStart >= 0 && commitEnd > commitStart);
    assert.match(commitSource, /updateMessageBlock\?\.\([\s\S]*rerenderMessage:\s*false/);
    assert.doesNotMatch(commitSource, /updateMessageBlock\?\.\(Number\(ownership\.mesId\), message\);/);
});
