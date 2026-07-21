/**
 * Image Helper v46 — Character/LoRA profile editing helpers.
 *
 * These helpers always clone before patching and recursively merge objects.
 * That keeps fields written by future v46 builds, SillyTavern, or third-party
 * migration tools intact when the current UI edits only the fields it knows.
 */

import { createCharacterProfile, createLoraBinding, deepClone } from './schema.js';

/**
 * Return an editable profile with required v46 fields while preserving every
 * unknown field from the stored profile.
 *
 * @param {object|null|undefined} profile
 * @param {string} displayName
 * @returns {object}
 */
export function prepareCharacterProfile(profile, displayName = '') {
    const prepared = mergePreservingUnknown(
        createCharacterProfile(displayName),
        profile && typeof profile === 'object' ? profile : {},
    );

    if (!Array.isArray(prepared.promptLorebooks)) prepared.promptLorebooks = [];
    if (!Array.isArray(prepared.loraBindings)) prepared.loraBindings = [];
    return prepared;
}

/**
 * Patch a profile without dropping fields outside the current form.
 *
 * @param {object} profile
 * @param {object} patch
 * @returns {object}
 */
export function patchCharacterProfile(profile, patch) {
    return mergePreservingUnknown(
        prepareCharacterProfile(profile, profile?.displayName || ''),
        patch || {},
    );
}

/**
 * Return an editable LoRA binding with current defaults and preserved unknown
 * fields.
 *
 * @param {object|null|undefined} binding
 * @returns {object}
 */
export function prepareLoraBinding(binding) {
    return mergePreservingUnknown(
        createLoraBinding(),
        binding && typeof binding === 'object' ? binding : {},
    );
}

/**
 * Patch a LoRA binding without replacing its unknown nested metadata.
 *
 * @param {object} binding
 * @param {object} patch
 * @returns {object}
 */
export function patchLoraBinding(binding, patch) {
    return mergePreservingUnknown(prepareLoraBinding(binding), patch || {});
}

/**
 * Recursively merge source into a cloned target. Arrays are replaced as values;
 * plain objects are merged so unknown sibling fields survive.
 *
 * @param {any} target
 * @param {any} source
 * @returns {any}
 */
export function mergePreservingUnknown(target, source) {
    if (!isPlainObject(target) || !isPlainObject(source)) {
        return deepClone(source);
    }

    const result = deepClone(target);
    for (const [key, value] of Object.entries(source)) {
        if (isPlainObject(value) && isPlainObject(result[key])) {
            result[key] = mergePreservingUnknown(result[key], value);
        } else {
            result[key] = deepClone(value);
        }
    }
    return result;
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
