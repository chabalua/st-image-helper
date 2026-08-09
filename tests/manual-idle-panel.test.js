import assert from 'node:assert/strict';
import test from 'node:test';

import { GEN_STATE } from '../lib/constants.js';
import { resolveCurrentChatId } from '../lib/generation-events.js';
import { parseImgGenBlocks } from '../lib/img-gen-parser.js';
import {
    createQueuePanelStateBuffer,
    getQueuePanelUpdate,
    getRenderableMessageBindings,
} from '../ui/components/inline-image-panel.js';

test('G3 manual flow exposes an idle panel for an unqueued valid IMG_GEN block', () => {
    const mes = [
        'Story paragraph.',
        '[IMG_GEN]',
        'width=512',
        'height=768',
        'adult woman in a quiet library, safe for work',
        '[/IMG_GEN]',
    ].join('\n');
    const [parsed] = parseImgGenBlocks(mes).blocks;

    const bindings = getRenderableMessageBindings({ mes });

    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].bindingId, parsed.blockId);
    assert.equal(bindings[0].blockId, parsed.blockId);
    assert.equal(bindings[0].state, GEN_STATE.IDLE);
    assert.match(bindings[0].rawPrompt, /width=512/);
});

test('G3 manual panels keep saved bindings authoritative and preserve source order', () => {
    const mes = [
        '[IMG_GEN]first safe prompt[/IMG_GEN]',
        'Between.',
        '[IMG_GEN]second safe prompt[/IMG_GEN]',
    ].join('\n');
    const parsed = parseImgGenBlocks(mes).blocks;
    const saved = {
        bindingId: parsed[1].blockId,
        blockId: parsed[1].blockId,
        state: 'ready',
        unknownFutureField: { keep: true },
    };

    const bindings = getRenderableMessageBindings({
        mes,
        extra: { ih46_generations: [saved] },
    });

    assert.deepEqual(bindings.map(item => item.blockId), parsed.map(item => item.blockId));
    assert.deepEqual(bindings[1].unknownFutureField, { keep: true });
    assert.equal(bindings[1].state, 'ready');
});

test('G4 reload projection preserves persisted error and cancelled terminal states', () => {
    const mes = [
        '[IMG_GEN]first safe prompt[/IMG_GEN]',
        'Between.',
        '[IMG_GEN]second safe prompt[/IMG_GEN]',
    ].join('\n');
    const parsed = parseImgGenBlocks(mes).blocks;

    const bindings = getRenderableMessageBindings({
        mes,
        extra: {
            ih46_generations: [
                {
                    bindingId: parsed[0].blockId,
                    blockId: parsed[0].blockId,
                    state: GEN_STATE.ERROR,
                    error: 'ComfyUI unavailable',
                },
                {
                    bindingId: parsed[1].blockId,
                    blockId: parsed[1].blockId,
                    state: GEN_STATE.CANCELLED,
                    cancelReason: 'Cancelled by user',
                },
            ],
        },
    });

    assert.deepEqual(
        bindings.map(binding => binding.state),
        [GEN_STATE.ERROR, GEN_STATE.CANCELLED],
    );
    assert.equal(bindings[0].error, 'ComfyUI unavailable');
    assert.equal(bindings[1].cancelReason, 'Cancelled by user');
});

test('G3 manual panels skip invalid and no_gen blocks but retain orphaned saved galleries', () => {
    const orphaned = {
        bindingId: 'legacy-gallery',
        state: 'ready',
        images: ['user/images/ih46/existing.png'],
    };
    const mes = [
        '[IMG_GEN][no_gen]manual only[/IMG_GEN]',
        '[IMG_GEN]width=not-a-number\ninvalid prompt[/IMG_GEN]',
    ].join('\n');

    const bindings = getRenderableMessageBindings({
        mes,
        extra: { ih46_generations: [orphaned] },
    });

    assert.deepEqual(bindings, [orphaned]);
});

test('G3 temporary chats fail closed with an actionable persistence message', () => {
    assert.throws(
        () => resolveCurrentChatId({ getCurrentChatId: () => '' }),
        /Chat tạm chưa có ID để lưu ảnh/,
    );
});

test('G4 queued sibling blocks surface a waiting panel before their worker starts', () => {
    const update = getQueuePanelUpdate({
        chatId: 'chat-a',
        mesId: '7',
        blockId: 'block-two',
        state: GEN_STATE.QUEUED,
    });

    assert.equal(update.bindingId, 'block-two');
    assert.equal(update.blockId, 'block-two');
    assert.equal(update.state, GEN_STATE.QUEUED);
    assert.equal(getQueuePanelUpdate({ blockId: 'block-two', state: 'unknown' }), null);
});

test('G4 queue state survives when enqueue happens before the message DOM mounts', () => {
    const states = createQueuePanelStateBuffer();
    const queued = states.remember({
        chatId: 'chat-a',
        mesId: '7',
        blockId: 'block-two',
        state: GEN_STATE.QUEUED,
    });

    assert.equal(queued.state, GEN_STATE.QUEUED);
    assert.equal(states.recall('7', { bindingId: 'block-two' }).state, GEN_STATE.QUEUED);
    states.clear();
    assert.equal(states.recall('7', { bindingId: 'block-two' }), null);
});
