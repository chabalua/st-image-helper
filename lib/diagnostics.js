/**
 * Image Helper v46 — Diagnostics
 * Preflight inspection and diagnostic reporting.
 *
 * Produces a comprehensive report before image generation:
 * - Character identity resolution
 * - Lorebook matching status
 * - LoRA binding resolution with conflicts
 * - Workflow readiness and affected nodes
 * - Blockers that prevent generation
 * - Sanitized summary (no API keys or credentials)
 */

import { resolveCharacterKey, getCharacterDisplayName } from './character-resolver.js';
import { resolveLorebookContext } from './lorebook-context-resolver.js';
import { resolveLorasForCharacter } from './lora-binding-service.js';
import { getSettings } from './store.js';
import { EVENTS, KNOWN_NODE_CLASSES } from './constants.js';
import { emit } from './events.js';

/**
 * @typedef {object} PreflightReport
 * @property {boolean} ready - True if generation can proceed
 * @property {string|null} characterKey - Resolved character avatar key
 * @property {string} displayName - Character display name
 * @property {Array} matchedLorebooks - Lorebooks linked to the character
 * @property {Array} matchedBindings - LoRA bindings matched for this character
 * @property {Array} resolvedLoras - Final resolved LoRA list after dedup/limit
 * @property {string|null} selectedWorkflow - Active workflow name
 * @property {string} patchStrategy - How workflow will be patched
 * @property {Array} affectedNodes - Workflow nodes that will be modified
 * @property {string[]} warnings - Non-blocking issues
 * @property {string[]} blockers - Issues that prevent generation
 * @property {string} sanitizedSummary - Human-readable summary without sensitive data
 */

/**
 * Run preflight diagnostics for the current context.
 *
 * This inspects everything that would happen during generation without
 * actually starting one. Useful for UI preview and troubleshooting.
 *
 * @param {object} context - SillyTavern context from getContext()
 * @param {number} [mesId] - Optional message index (for group chats)
 * @returns {Promise<PreflightReport>}
 */
export async function runPreflight(context, mesId) {
    const warnings = [];
    const blockers = [];

    // ─── 1. Context validation ───────────────────────────────────
    if (!context) {
        blockers.push('Không có context từ SillyTavern');
        return _buildReport({
            ready: false,
            blockers,
            warnings,
            sanitizedSummary: 'Lỗi: không có context',
        });
    }

    const settings = _safeGetSettings();
    if (!settings) {
        blockers.push('Không thể đọc cài đặt extension');
        return _buildReport({
            ready: false,
            blockers,
            warnings,
            sanitizedSummary: 'Lỗi: không đọc được cài đặt',
        });
    }

    if (!settings.enabled) {
        blockers.push('Extension đang bị tắt');
    }

    // ─── 2. Character resolution ─────────────────────────────────
    const characterKey = resolveCharacterKey(context, mesId);
    const displayName = getCharacterDisplayName(context, characterKey);

    if (!characterKey) {
        warnings.push('Không xác định được nhân vật hiện tại');
    }

    // ─── 3. Lorebook matching ────────────────────────────────────
    let lorebookResult = {
        books: [],
        selectedEntries: [],
        skippedEntries: [],
        skippedBooks: [],
        warnings: [],
        sourceOrder: [],
    };
    try {
        lorebookResult = await resolveLorebookContext(context, {
            settings,
            mesId,
            characterKey,
        });
        warnings.push(...lorebookResult.warnings);
    } catch (err) {
        warnings.push(`Lỗi khi phân giải Lorebook: ${err.message || err}`);
    }

    // ─── 4. LoRA resolution ──────────────────────────────────────
    let loraResult = { loras: [], conflicts: [], warnings: [] };
    try {
        loraResult = await resolveLorasForCharacter(context, mesId);
    } catch (err) {
        warnings.push(`Lỗi khi phân giải LoRA: ${err.message || err}`);
    }

    // Merge LoRA warnings
    if (Array.isArray(loraResult.warnings)) {
        warnings.push(...loraResult.warnings);
    }

    // ─── 5. Workflow inspection ──────────────────────────────────
    const { selectedWorkflow, patchStrategy, affectedNodes, workflowWarnings, workflowBlockers } =
        _inspectWorkflow(settings);
    warnings.push(...workflowWarnings);
    blockers.push(...workflowBlockers);

    // ─── 6. ComfyUI connection check ─────────────────────────────
    const connWarnings = _checkConnection(settings);
    warnings.push(...connWarnings);

    // ─── 7. Build report ─────────────────────────────────────────
    const ready = blockers.length === 0;

    const report = _buildReport({
        ready,
        characterKey,
        displayName,
        matchedLorebooks: lorebookResult.books,
        lorebookEntries: lorebookResult.selectedEntries,
        skippedLorebookEntries: lorebookResult.skippedEntries,
        skippedLorebooks: lorebookResult.skippedBooks,
        lorebookSourceOrder: lorebookResult.sourceOrder,
        matchedBindings: loraResult.loras.map(l => ({
            id: l.id,
            name: l.name,
            source: l.source,
            priority: l.priority,
        })),
        resolvedLoras: loraResult.loras,
        conflicts: loraResult.conflicts,
        selectedWorkflow,
        patchStrategy,
        affectedNodes,
        warnings,
        blockers,
        sanitizedSummary: '', // will be built below
    });

    report.sanitizedSummary = _buildSanitizedSummary(report);

    emit(EVENTS.PREFLIGHT_RESULT, report);

    return report;
}

// ─── Private helpers ──────────────────────────────────────────────────

/**
 * Safely get settings, returning null on error.
 * @returns {object|null}
 */
function _safeGetSettings() {
    try {
        return getSettings();
    } catch {
        return null;
    }
}

/**
 * Build a complete PreflightReport with defaults for missing fields.
 * @param {Partial<PreflightReport>} partial
 * @returns {PreflightReport}
 */
function _buildReport(partial) {
    return {
        ready: false,
        characterKey: null,
        displayName: 'Unknown',
        matchedLorebooks: [],
        lorebookEntries: [],
        skippedLorebookEntries: [],
        skippedLorebooks: [],
        lorebookSourceOrder: [],
        matchedBindings: [],
        resolvedLoras: [],
        conflicts: [],
        selectedWorkflow: null,
        patchStrategy: 'none',
        affectedNodes: [],
        warnings: [],
        blockers: [],
        sanitizedSummary: '',
        ...partial,
    };
}

/**
 * Inspect the active workflow and determine patch strategy.
 * @param {object} settings
 * @returns {{ selectedWorkflow: string|null, patchStrategy: string, affectedNodes: Array, workflowWarnings: string[], workflowBlockers: string[] }}
 */
function _inspectWorkflow(settings) {
    const workflowWarnings = [];
    const workflowBlockers = [];
    let selectedWorkflow = null;
    let patchStrategy = 'none';
    const affectedNodes = [];

    const activeId = settings.activeWorkflowId;
    const workflows = settings.workflows || {};

    if (!activeId) {
        workflowBlockers.push('Chưa chọn workflow');
        return { selectedWorkflow, patchStrategy, affectedNodes, workflowWarnings, workflowBlockers };
    }

    const workflow = workflows[activeId];
    if (!workflow) {
        workflowBlockers.push(`Workflow "${activeId}" không tồn tại trong cài đặt`);
        return { selectedWorkflow, patchStrategy, affectedNodes, workflowWarnings, workflowBlockers };
    }

    selectedWorkflow = workflow.name || activeId;

    // Analyze workflow JSON for known node classes
    const wfJson = workflow.workflow;
    if (!wfJson || typeof wfJson !== 'object') {
        workflowBlockers.push('Workflow JSON không hợp lệ');
        return { selectedWorkflow, patchStrategy, affectedNodes, workflowWarnings, workflowBlockers };
    }

    // Scan for known node types
    const nodeClassSet = new Set(Object.values(KNOWN_NODE_CLASSES));
    let hasLoraLoader = false;
    let hasSampler = false;
    let hasPromptNode = false;

    for (const [nodeId, node] of Object.entries(wfJson)) {
        if (!node || typeof node !== 'object') continue;

        const classType = node.class_type;
        if (!classType) continue;

        if (nodeClassSet.has(classType)) {
            affectedNodes.push({
                nodeId,
                classType,
                title: node._meta?.title || classType,
            });
        }

        if (classType === KNOWN_NODE_CLASSES.LORA_LOADER || classType === KNOWN_NODE_CLASSES.LORA_LOADER_MODEL_ONLY) {
            hasLoraLoader = true;
        }
        if (classType === KNOWN_NODE_CLASSES.KSAMPLER || classType === KNOWN_NODE_CLASSES.KSAMPLER_ADVANCED) {
            hasSampler = true;
        }
        if (classType === KNOWN_NODE_CLASSES.CLIP_TEXT_ENCODE) {
            hasPromptNode = true;
        }
    }

    // Determine patch strategy
    if (hasLoraLoader) {
        patchStrategy = 'existing-slot';
    } else {
        patchStrategy = 'auto-insert';
    }

    // Warnings for missing essential nodes
    if (!hasSampler) {
        workflowWarnings.push('Workflow không có node KSampler — có thể không tạo ảnh được');
    }
    if (!hasPromptNode) {
        workflowWarnings.push('Workflow không có node CLIPTextEncode — không thể chèn prompt');
    }

    return { selectedWorkflow, patchStrategy, affectedNodes, workflowWarnings, workflowBlockers };
}

/**
 * Check ComfyUI connection configuration for obvious issues.
 * @param {object} settings
 * @returns {string[]} Warnings
 */
function _checkConnection(settings) {
    const warnings = [];
    const comfyui = settings.comfyui || {};

    if (!comfyui.host) {
        warnings.push('Chưa cấu hình địa chỉ ComfyUI host');
    }

    if (!comfyui.port || comfyui.port <= 0 || comfyui.port > 65535) {
        warnings.push(`Cổng ComfyUI không hợp lệ: ${comfyui.port}`);
    }

    if (comfyui.protocol && !['http', 'https'].includes(comfyui.protocol)) {
        warnings.push(`Giao thức ComfyUI không hợp lệ: ${comfyui.protocol}`);
    }

    return warnings;
}

/**
 * Build a human-readable summary with no sensitive data.
 * @param {PreflightReport} report
 * @returns {string}
 */
function _buildSanitizedSummary(report) {
    const lines = [];

    lines.push('=== Báo cáo chẩn đoán Image Helper v46 ===');
    lines.push(`Trạng thái: ${report.ready ? '✅ Sẵn sàng' : '❌ Chưa sẵn sàng'}`);
    lines.push(`Nhân vật: ${report.displayName || 'Không xác định'}`);
    lines.push(`Workflow: ${report.selectedWorkflow || 'Chưa chọn'}`);
    lines.push(`Chiến lược patch: ${report.patchStrategy}`);
    lines.push(`LoRA: ${report.resolvedLoras.length} đã phân giải`);

    if (report.matchedLorebooks.length > 0) {
        lines.push(`Lorebook: ${report.matchedLorebooks.map(b => b.bookName).join(', ')}`);
        lines.push(
            `Entry Lorebook: ${report.lorebookEntries.length} dùng, ` +
            `${report.skippedLorebookEntries.length} bỏ qua`,
        );
    }

    if (report.conflicts.length > 0) {
        lines.push(`⚠️ Xung đột LoRA: ${report.conflicts.length}`);
        for (const c of report.conflicts) {
            lines.push(`  - ${c.normalizedName}: ${c.resolution}`);
        }
    }

    if (report.warnings.length > 0) {
        lines.push(`Cảnh báo (${report.warnings.length}):`);
        for (const w of report.warnings) {
            lines.push(`  ⚠ ${w}`);
        }
    }

    if (report.blockers.length > 0) {
        lines.push(`Lỗi chặn (${report.blockers.length}):`);
        for (const b of report.blockers) {
            lines.push(`  ❌ ${b}`);
        }
    }

    // SECURITY: No API keys, hosts, or credentials in summary
    return lines.join('\n');
}
