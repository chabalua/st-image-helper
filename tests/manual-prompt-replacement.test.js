import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('P2-04D.5c manual prompt generation atomically replaces old blocks', async () => {
    const source = await readFile(new URL('../lib/insertion-coordinator.js', import.meta.url), 'utf8');

    assert.doesNotMatch(source, /Phản hồi này đã có IMG_GEN block/);
    assert.match(source, /removeAllImgGenBlocks\(/);
    assert.match(source, /\{ sourceText: replacement\.text, runtimePromptOptions \}/);
    assert.match(source, /replaceBlockIds: replacement\.blocks\.map/);
    assert.match(source, /await commitOwnedPromptMessage\(ownership, inserted\.text, nextExtra\);\s*await cleanupRemovedMedia\(removedMedia\);/);
    assert.match(source, /cancelOwnedJobsForBlocks\(/);
});

test('P2-04D.5f manual st-chatu8 generation asks for runtime requirements before calling the LLM', async () => {
    const [source, dialogs] = await Promise.all([
        readFile(new URL('../lib/insertion-coordinator.js', import.meta.url), 'utf8'),
        readFile(new URL('../ui/prompt-dialogs.js', import.meta.url), 'utf8'),
    ]);

    assert.match(source, /showStChatu8PromptRequestDialog/);
    assert.match(source, /runtimePromptOptions/);
    assert.match(dialogs, /Số lượng prompt ảnh/);
    assert.match(dialogs, /Góc nhìn mong muốn/);
    assert.match(dialogs, /Yêu cầu phụ/);
});
