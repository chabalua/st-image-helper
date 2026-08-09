/**
 * Image Helper v46 — Generation Service
 * Orchestrates the full generation pipeline:
 * 1. Resolve current character and active bindings
 * 2. Parse and materialize workflow with parameters
 * 3. Patch workflow with active LoRAs
 * 4. Submit to ComfyUI via client
 */

import {
    getWorkflowClassTypes,
    materializeParameters,
    parseWorkflow,
    validateWorkflow,
} from './workflow-service.js';
import { patchWorkflow } from './workflow-patcher.js';
import { resolveCharacterKey } from './character-resolver.js';
import { resolveLorasForCharacter } from './lora-binding-service.js';
import { ComfyUIClient } from './comfyui-client.js';
import { isLikelyComfyUIConnectionError } from './comfyui-connection-session.js';

const STOCK_COMPATIBILITY_WARNING = 'Máy chủ đang dùng proxy ComfyUI chuẩn: Image Helper chỉ xác minh được cấu trúc cục bộ; node và asset sống chưa được xác nhận trước khi gửi.';
const UNAVAILABLE_COMPATIBILITY_WARNING = 'Client ComfyUI hiện tại không hỗ trợ kiểm tra tương thích sống; job chỉ được kiểm tra cấu trúc cục bộ.';

function createAbortError() {
    const error = new Error('Generation cancelled before ComfyUI submission.');
    error.name = 'AbortError';
    return error;
}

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
     * @param {object|null} [generationSnapshot] - Immutable LoRA/context snapshot
     * @returns {Promise<object>} Preflight result
     */
    async preflight(workflowRaw, params, context = {}, generationSnapshot = null) {
        try {
            // 1. Resolve character
            const characterKey = resolveCharacterKey(context);

            // 2. Use the job-start snapshot when supplied. The fallback keeps
            // direct/manual preflight calls backward compatible.
            let loras = Array.isArray(generationSnapshot?.loras)
                ? generationSnapshot.loras
                : [];
            if (!Array.isArray(generationSnapshot?.loras) && characterKey) {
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
     * Validate the exact patched workflow against the connected ComfyUI before
     * any generation request is submitted. Enhanced transport can prove node
     * and enum compatibility; stock transport remains usable but is explicit
     * about the reduced assurance level.
     * @param {object} patchedWorkflow
     * @param {{url: string, auth: string}} connection
     * @returns {Promise<object>}
     */
    async verifyLiveCompatibility(patchedWorkflow, connection) {
        const classTypes = getWorkflowClassTypes(patchedWorkflow).slice(0, 100);
        if (typeof this.client.getCapabilities !== 'function') {
            return {
                valid: true,
                verified: false,
                mode: 'unavailable',
                classTypes,
                errors: [],
                warnings: [UNAVAILABLE_COMPATIBILITY_WARNING],
            };
        }

        const capabilities = await this.client.getCapabilities(
            connection.url,
            connection.auth,
            classTypes,
        );
        const mode = capabilities?.transport?.mode || 'unknown';

        if (mode !== 'enhanced') {
            return {
                valid: true,
                verified: false,
                mode,
                classTypes,
                errors: [],
                warnings: [STOCK_COMPATIBILITY_WARNING],
            };
        }

        const validation = validateWorkflow(
            patchedWorkflow,
            capabilities?.nodeDefinitions || {},
        );
        return {
            valid: validation.valid,
            verified: validation.valid,
            mode,
            classTypes,
            errors: validation.errors,
            warnings: validation.warnings,
        };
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
        const {
            workflowRaw,
            params,
            context,
            connection,
            signal,
            onProgress,
            timeoutMs,
            generationSnapshot,
        } = request;

        const preflightData = await this.preflight(
            workflowRaw,
            params,
            context,
            generationSnapshot,
        );

        if (!preflightData.valid) {
            throw new Error(`Generation aborted due to invalid workflow: ${preflightData.error}`);
        }

        if (signal?.aborted) throw createAbortError();

        let liveCompatibility;
        try {
            liveCompatibility = await this.verifyLiveCompatibility(
                preflightData.patchedWorkflow,
                connection,
            );
        } catch (error) {
            if (isLikelyComfyUIConnectionError(error)) {
                this.connectionSession?.reportConnectionError(error, connection);
            }
            throw error;
        }

        preflightData.liveCompatibility = liveCompatibility;
        preflightData.warnings = [
            ...(preflightData.warnings || []),
            ...(liveCompatibility.warnings || []),
        ];

        if (!liveCompatibility.valid) {
            const error = new Error(
                'ComfyUI không tương thích với workflow đang hoạt động. '
                + 'Job chưa được gửi.\n'
                + liveCompatibility.errors.join('\n')
                + '\nHãy mở Cấu hình > ComfyUI, chọn giá trị có trên máy chủ '
                + 'hoặc cài đúng node/asset rồi thử lại.',
            );
            error.name = 'WorkflowCompatibilityError';
            error.code = 'COMFYUI_WORKFLOW_INCOMPATIBLE';
            error.liveCompatibility = liveCompatibility;
            throw error;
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
