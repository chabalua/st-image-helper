import assert from 'node:assert/strict';
import test from 'node:test';

import {
    CharacterMemoryReviewError,
    approveCharacterMemoryDraftFact,
    listApprovedCharacterMemoryFacts,
    listCharacterMemoryDraftFacts,
    patchCharacterMemoryDraftFact,
    rejectCharacterMemoryDraftFact,
    setCharacterMemoryDraft,
    setCharacterMemoryFactLocked,
} from '../lib/character-memory-review.js';
import { createCharacterMemory } from '../lib/schema.js';

function createDraft() {
    return {
        identity: {
            species: 'human',
            aliases: ['Aria', 'Ari'],
        },
        appearance: {
            hair: 'long black hair',
        },
        promptAnchors: ['blue eyes', 'beauty mark'],
        negativeAnchors: ['wrong eye color'],
        dynamicObservations: [{
            type: 'outfit',
            value: 'red evening dress',
            sourceIds: ['card:aria'],
        }],
        evidence: {
            'identity.species': {
                confidence: 0.96,
                sourceIds: ['card:aria'],
            },
            'promptAnchors.0': {
                confidence: 0.8,
                sourceIds: ['card:aria'],
            },
        },
        provenance: [{
            id: 'card:aria',
            kind: 'character-card',
            contentHash: 'abc123',
        }],
        extraction: {
            extractedAt: '2026-07-23T13:00:00.000Z',
        },
    };
}

test('CM-01C stores an extraction as draft without changing approved or locked data', () => {
    const memory = {
        ...createCharacterMemory(),
        approved: {
            identity: { name: 'Aria' },
            appearance: {},
            promptAnchors: [],
            negativeAnchors: [],
        },
        lockedPaths: ['identity.name'],
        futureMemoryField: { keep: true },
    };

    const next = setCharacterMemoryDraft(memory, createDraft());

    assert.deepEqual(next.approved, memory.approved);
    assert.deepEqual(next.lockedPaths, ['identity.name']);
    assert.equal(next.revision, 0);
    assert.deepEqual(next.futureMemoryField, { keep: true });
    assert.deepEqual(next.draft.reviewState, {});
    assert.notEqual(next.draft, memory.draft);
});

test('CM-01C lists stable draft facts and keeps scene-dynamic observations out of approval', () => {
    const memory = setCharacterMemoryDraft(createCharacterMemory(), createDraft());
    const facts = listCharacterMemoryDraftFacts(memory);

    assert.deepEqual(facts.map(fact => fact.path), [
        'identity.species',
        'identity.aliases',
        'appearance.hair',
        'promptAnchors',
        'negativeAnchors',
    ]);
    assert.equal(facts[0].confidence, 0.96);
    assert.deepEqual(facts[0].sourceIds, ['card:aria']);
    assert.equal(facts.some(fact => fact.path.includes('outfit')), false);
});

test('CM-01C editing a draft fact resets only its review state to pending', () => {
    let memory = setCharacterMemoryDraft(createCharacterMemory(), createDraft());
    memory = rejectCharacterMemoryDraftFact(memory, 'appearance.hair');

    const next = patchCharacterMemoryDraftFact(
        memory,
        'appearance.hair',
        'short silver hair',
    );

    assert.equal(next.draft.appearance.hair, 'short silver hair');
    assert.equal(next.draft.reviewState['appearance.hair'], 'pending');
    assert.deepEqual(next.approved.appearance, {});
    assert.equal(next.revision, 0);
});

test('CM-01C approval copies only the selected fact and records provenance', () => {
    const memory = setCharacterMemoryDraft(createCharacterMemory(), createDraft());

    const next = approveCharacterMemoryDraftFact(memory, 'identity.species');

    assert.deepEqual(next.approved.identity, { species: 'human' });
    assert.deepEqual(next.approved.appearance, {});
    assert.deepEqual(next.approved.promptAnchors, []);
    assert.equal(next.draft.reviewState['identity.species'], 'approved');
    assert.equal(next.revision, 1);
    assert.deepEqual(next.provenance, createDraft().provenance);
});

test('CM-01C can approve and lock a fact atomically', () => {
    const memory = setCharacterMemoryDraft(createCharacterMemory(), createDraft());

    const next = approveCharacterMemoryDraftFact(memory, 'promptAnchors', {
        lock: true,
    });

    assert.deepEqual(next.approved.promptAnchors, ['blue eyes', 'beauty mark']);
    assert.deepEqual(next.lockedPaths, ['promptAnchors']);
    assert.equal(next.revision, 1);
});

test('CM-01C rejects a draft fact without deleting an existing approved value', () => {
    const memory = setCharacterMemoryDraft({
        ...createCharacterMemory(),
        revision: 3,
        approved: {
            identity: { species: 'elf' },
            appearance: {},
            promptAnchors: [],
            negativeAnchors: [],
        },
    }, createDraft());

    const next = rejectCharacterMemoryDraftFact(memory, 'identity.species');

    assert.equal(next.draft.reviewState['identity.species'], 'rejected');
    assert.equal(next.approved.identity.species, 'elf');
    assert.equal(next.revision, 3);
});

test('CM-01C refuses to overwrite a locked approved fact until explicitly unlocked', () => {
    const memory = setCharacterMemoryDraft({
        ...createCharacterMemory(),
        revision: 2,
        approved: {
            identity: { species: 'elf' },
            appearance: {},
            promptAnchors: [],
            negativeAnchors: [],
        },
        lockedPaths: ['identity.species'],
    }, createDraft());

    assert.throws(
        () => approveCharacterMemoryDraftFact(memory, 'identity.species'),
        error => error instanceof CharacterMemoryReviewError
            && error.code === 'IH46_CHARACTER_MEMORY_FACT_LOCKED',
    );

    const unlocked = setCharacterMemoryFactLocked(memory, 'identity.species', false);
    const approved = approveCharacterMemoryDraftFact(unlocked, 'identity.species');

    assert.equal(unlocked.revision, 3);
    assert.equal(approved.approved.identity.species, 'human');
    assert.equal(approved.revision, 4);
});

test('CM-01C approved facts can be listed and locked without losing unknown fields', () => {
    const memory = {
        ...createCharacterMemory(),
        revision: 4,
        approved: {
            identity: { species: 'human' },
            appearance: { eyes: 'blue eyes' },
            promptAnchors: ['beauty mark'],
            negativeAnchors: [],
            futureApprovedField: { keep: true },
        },
        futureMemoryField: { keep: true },
    };

    const locked = setCharacterMemoryFactLocked(memory, 'appearance.eyes', true);
    const facts = listApprovedCharacterMemoryFacts(locked);

    assert.equal(locked.revision, 5);
    assert.deepEqual(locked.futureMemoryField, { keep: true });
    assert.deepEqual(locked.approved.futureApprovedField, { keep: true });
    assert.equal(
        facts.find(fact => fact.path === 'appearance.eyes')?.locked,
        true,
    );
});
