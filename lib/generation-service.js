/**
 * Image Helper v46 — Generation Service
 * Orchestrates the full generation pipeline:
 * 1. Resolve current character and active bindings
 * 2. Parse and materialize workflow with parameters
 * 3. Patch workflow with active LoRAs
 * 4. Submit to ComfyUI via client
 */

import { parseWorkflow, materializeParameters, validateWorkflow } from './workflow-service.js';
import { patchWorkflow } from './workflow-patcher.js';
import { resolveCharacterKey } from './character-resolver.js';
import { resolveLorasForCharacter } from './lora-binding-service.js';
import { ComfyUIClient } from './comfyui-client.js';
import { isLikelyComfyUIConnectionError } from './comfyui-connection-session.js';

export class GenerationService {
    /**
     * @param {object} store - The v46 settings store adapter
     * @param {ComfyUIClient} client - The ComfyUI proxy client
     * @param {object|null} connectionSession - Shared ephemeral connection session
     */
    constructor(store, client = new ComfyUIClient(), connectionSession = null) {
        this.store = store;
        this.client = client;
        this.connectionSession = connectionSession;
    }

    /**
     * Preflight check to compute what would be sent to ComfyUI.
     * @param {string|object} workflowRaw - Raw workflow JSON string or object
     * @param {Record<string, any>} params - Parameters to materialize placeholders
     * @param {object} [context] - Context containing chat/character state
     * @returns {Promise<object>} Preflight result
     */
    async preflight(workflowRaw, params, context = {}) {
        try {
            // 1. Resolve character
            const characterKey = resolveCharacterKey(context);

            // 2. Resolve LoRAs
            let loras = [];
            if (characterKey) {
                const resolution = await resolveLorasForCharacter(context);
                loras = resolution.loras;
            }

            // 3. Parse and Materialize
            const parsed = parseWorkflow(workflowRaw);
            const safeParams = {
                ...params,
                // Runtime boundary: parameter-map overrides must not bypass the
                // single-image contract enforced by the SillyTavern proxy.
                batch_size: 1,
            };
            const { workflow: materialized, unresolvedPlaceholders } = materializeParameters(parsed, safeParams);

            if (unresolvedPlaceholders.length > 0) {
                return {
                    valid: false,
                    error: `Unresolved placeholders: ${unresolvedPlaceholders.map(p => p.placeholder).join(', ')}`,
                    unresolvedPlaceholders,
                    loras,
                };
            }

            // 4. Patch
            const patchOptions = {
                strategy: 'auto',
                forceModelOnly: false, // Default to auto-detect
            };
            const patchResult = patchWorkflow(materialized, loras, patchOptions);

            // 5. Validate
            const validation = validateWorkflow(patchResult.patchedWorkflow);

            return {
                valid: validation.valid,
                error: validation.errors.length > 0 ? validation.errors.join('\n') : null,
                warnings: [...patchResult.warnings, ...validation.warnings],
                patchedWorkflow: patchResult.patchedWorkflow,
                appliedLoras: patchResult.applied,
                overflowLoras: patchResult.overflow,
                loras,
            };
        } catch (error) {
            return {
                valid: false,
                error: error.message,
                unresolvedPlaceholders: [],
                loras: [],
            };
        }
    }

    /**
     * Execute an image generation pipeline.
     * @param {object} request
     * @param {string|object} request.workflowRaw - Original workflow (string or object)
     * @param {Record<string, any>} request.params - Parameters for placeholders
     * @param {object} request.context - Context for character/lorebook resolution
     * @param {object} request.connection - { url, auth } for ComfyUI
     * @param {AbortSignal} [request.signal] - Cancellation signal
     * @returns {Promise<{images: Array<{base64: string}>, preflight: object}>}
     */
    async generate(request) {
        const { workflowRaw, params, context, connection, signal, onProgress, timeoutMs } = request;

        const preflightData = await this.preflight(workflowRaw, params, context);

        if (!preflightData.valid) {
            throw new Error(`Generation aborted due to invalid workflow: ${preflightData.error}`);
        }

        let images;
        try {
            images = await this.client.generate(
                connection.url,
                connection.auth,
                preflightData.patchedWorkflow,
                signal,
                timeoutMs || 300000,
                onProgress,
            );
        } catch (error) {
            if (isLikelyComfyUIConnectionError(error)) {
                this.connectionSession?.reportConnectionError(error, connection);
            }
            throw error;
        }

        return {
            images,
            preflight: preflightData,
        };
    }
}
