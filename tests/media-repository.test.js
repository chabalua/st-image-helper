import assert from 'node:assert/strict';
import test from 'node:test';

import {
    applyMessageMediaMigration,
    getGenerationImageUrls,
    isMediaReferenced,
    MediaRepository,
    prepareMessageMediaMigration,
} from '../lib/media-repository.js';

const PIXEL = 'data:image/png;base64,aGVsbG8=';

test('P1-06 uploads data URLs through the SillyTavern image endpoint', async () => {
    const requests = [];
    const repository = new MediaRepository({
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return {
                ok: true,
                json: async () => ({ path: 'user/images/ih46/generated.png' }),
            };
        },
        getRequestHeaders: () => ({
            'Content-Type': 'application/json',
            'X-CSRF-Token': 'test-token',
        }),
        now: () => 123,
    });

    const [media] = await repository.persistImages([PIXEL], {
        folder: 'Image Helper v46',
        filenamePrefix: 'job-a',
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/images/upload');
    assert.equal(requests[0].options.headers['X-CSRF-Token'], 'test-token');
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        image: 'aGVsbG8=',
        format: 'png',
        ch_name: 'Image Helper v46',
        filename: media.id,
    });
    assert.equal(media.url, 'user/images/ih46/generated.png');
    assert.equal(media.storage, 'sillytavern');
    assert.equal(media.mimeType, 'image/png');
    assert.equal('base64' in media, false);
});

test('P1-06 deduplicates identical image uploads and keeps stable media IDs', async () => {
    let uploadCalls = 0;
    const repository = new MediaRepository({
        fetchImpl: async () => {
            uploadCalls += 1;
            return {
                ok: true,
                json: async () => ({ path: 'user/images/ih46/same.png' }),
            };
        },
        getRequestHeaders: () => ({}),
    });

    const [first] = await repository.persistImages([PIXEL]);
    const [second] = await repository.persistImages([PIXEL]);

    assert.equal(uploadCalls, 1);
    assert.equal(first.id, second.id);
    assert.equal(first.url, second.url);
});

test('P1-06 records external URLs without uploading them', async () => {
    const repository = new MediaRepository({
        fetchImpl: async () => {
            throw new Error('fetch should not run');
        },
    });
    const [media] = await repository.persistImages(['https://example.com/image.webp']);

    assert.equal(media.storage, 'external');
    assert.equal(media.url, 'https://example.com/image.webp');
    assert.equal(media.format, 'webp');
});

test('P1-06 migrates legacy and collection metadata without losing unknown fields', async () => {
    const message = {
        extra: {
            custom_field: { keep: true },
            ih46_generation: {
                jobId: 'job-a',
                blockId: 'block-a',
                images: [PIXEL],
                unknown_generation_field: 42,
            },
        },
    };
    const repository = {
        persistImages: async () => [{
            id: 'media-a',
            type: 'image',
            url: 'user/images/ih46/a.png',
            storage: 'sillytavern',
        }],
    };

    const migration = await prepareMessageMediaMigration(message, repository);
    assert.equal(message.extra.ih46_generation.images[0], PIXEL);
    applyMessageMediaMigration(message, migration);

    assert.deepEqual(message.extra.custom_field, { keep: true });
    assert.equal(message.extra.ih46_generations.length, 1);
    assert.equal(message.extra.ih46_generation.unknown_generation_field, 42);
    assert.equal('images' in message.extra.ih46_generation, false);
    assert.equal(message.extra.ih46_generation.media[0].id, 'media-a');
    assert.deepEqual(
        getGenerationImageUrls(message.extra.ih46_generation),
        ['user/images/ih46/a.png'],
    );
});

test('P1-06 migrates every collection binding and preserves existing media refs', async () => {
    const existingMedia = {
        id: 'media-existing',
        type: 'image',
        url: 'user/images/ih46/existing.png',
        storage: 'sillytavern',
    };
    const message = {
        extra: {
            ih46_generation: {
                jobId: 'job-b',
                bindingId: 'block-b',
                images: [PIXEL],
            },
            ih46_generations: [
                {
                    jobId: 'job-a',
                    bindingId: 'block-a',
                    media: [existingMedia],
                },
                {
                    jobId: 'job-b',
                    bindingId: 'block-b',
                    images: [PIXEL],
                },
            ],
        },
    };
    let uploadCalls = 0;
    const migration = await prepareMessageMediaMigration(message, {
        persistImages: async () => {
            uploadCalls += 1;
            return [{
                id: 'media-new',
                type: 'image',
                url: 'user/images/ih46/new.png',
                storage: 'sillytavern',
            }];
        },
    });
    applyMessageMediaMigration(message, migration);

    assert.equal(uploadCalls, 1);
    assert.equal(message.extra.ih46_generations[0].media[0].id, 'media-existing');
    assert.equal(message.extra.ih46_generations[1].media[0].id, 'media-new');
    assert.equal(message.extra.ih46_generation.media[0].id, 'media-new');
});

test('P1-06 leaves metadata untouched when a migration upload fails', async () => {
    const message = {
        extra: {
            ih46_generation: {
                jobId: 'job-a',
                images: [PIXEL],
            },
        },
    };
    const before = structuredClone(message);

    await assert.rejects(
        prepareMessageMediaMigration(message, {
            persistImages: async () => {
                throw new Error('upload failed');
            },
        }),
        /upload failed/,
    );
    assert.deepEqual(message, before);
});

test('P1-06 deletes only SillyTavern media with no remaining binding reference', async () => {
    const requests = [];
    const repository = new MediaRepository({
        fetchImpl: async (url, options) => {
            requests.push({ url, options });
            return { ok: true };
        },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    });
    const media = {
        id: 'media-a',
        url: 'user/images/ih46/a.png',
        storage: 'sillytavern',
    };
    const messages = [{
        extra: {
            ih46_generations: [{
                jobId: 'job-a',
                media: [media],
            }],
        },
    }];

    assert.equal(isMediaReferenced(media, messages), true);
    assert.equal(await repository.deleteIfUnreferenced(media, messages), false);
    assert.equal(await repository.deleteIfUnreferenced(media), false);
    assert.equal(requests.length, 0);

    assert.equal(await repository.deleteIfUnreferenced(media, []), true);
    assert.equal(requests[0].url, '/api/images/delete');
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        path: 'user/images/ih46/a.png',
    });
});
