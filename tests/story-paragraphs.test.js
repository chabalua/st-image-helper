import assert from 'node:assert/strict';
import test from 'node:test';

import {
    distributeCollapsedTrailingInsertions,
    findStoryParagraphSpans,
} from '../lib/story-paragraphs.js';

test('story paragraphs exclude status payloads outside content', () => {
    const source = '<content>\n\nOne.\n\nTwo.\n\n</content>\n\n<status>\n\nIgnored.\n\n</status>';
    assert.deepEqual(
        findStoryParagraphSpans(source).map(paragraph => paragraph.text),
        ['One.', 'Two.'],
    );
});

test('multiple images collapsed at the story end are distributed through prose', () => {
    const result = distributeCollapsedTrailingInsertions([
        { afterParagraph: 15, prompt: 'first' },
        { afterParagraph: 15, prompt: 'second' },
    ], 15);

    assert.deepEqual(result.map(item => item.afterParagraph), [5, 10]);
    assert.ok(result.every(
        item => item.placementFallback === 'distributed-from-trailing-collapse',
    ));
});

test('distinct model-selected image anchors remain unchanged', () => {
    const insertions = [
        { afterParagraph: 4, prompt: 'first' },
        { afterParagraph: 12, prompt: 'second' },
    ];
    assert.strictEqual(
        distributeCollapsedTrailingInsertions(insertions, 15),
        insertions,
    );
});
