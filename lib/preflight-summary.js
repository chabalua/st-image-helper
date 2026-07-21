/**
 * Combine context diagnostics, workflow validation, and live connection state
 * into one UI-safe preflight result.
 */

function uniqueMessages(values) {
    return [...new Set(values.filter(value => typeof value === 'string' && value.trim()))];
}

/**
 * @param {object|null} diagnostics
 * @param {object|null} workflow
 * @param {{ready: boolean, error?: string}|null} connection
 * @returns {{
 *   ready: boolean,
 *   blockers: string[],
 *   warnings: string[],
 *   details: {
 *     character: string,
 *     workflow: string,
 *     patchStrategy: string,
 *     loraCount: number,
 *     lorebookCount: number,
 *     lorebookEntryCount: number,
 *     skippedLorebookEntryCount: number,
 *     affectedNodeCount: number,
 *     connection: string
 *   }
 * }}
 */
export function summarizePreflight(diagnostics, workflow = null, connection = null) {
    const blockers = [...(diagnostics?.blockers || [])];
    const warnings = [...(diagnostics?.warnings || [])];

    if (workflow && workflow.valid !== true) {
        blockers.push(workflow.error || 'Workflow không vượt qua kiểm tra pipeline');
    }
    if (workflow?.warnings) {
        warnings.push(...workflow.warnings);
    }

    if (connection && connection.ready !== true) {
        blockers.push(connection.error || 'Không thể kết nối ComfyUI');
    }

    const ready = diagnostics?.ready === true
        && (!workflow || workflow.valid === true)
        && (!connection || connection.ready === true);

    return {
        ready,
        blockers: uniqueMessages(blockers),
        warnings: uniqueMessages(warnings),
        details: {
            character: diagnostics?.displayName || 'Không xác định',
            workflow: diagnostics?.selectedWorkflow || 'Chưa chọn',
            patchStrategy: diagnostics?.patchStrategy || 'none',
            loraCount: Array.isArray(workflow?.appliedLoras)
                ? workflow.appliedLoras.length
                : (diagnostics?.resolvedLoras?.length || 0),
            lorebookCount: diagnostics?.matchedLorebooks?.length || 0,
            lorebookEntryCount: diagnostics?.lorebookEntries?.length || 0,
            skippedLorebookEntryCount: diagnostics?.skippedLorebookEntries?.length || 0,
            affectedNodeCount: diagnostics?.affectedNodes?.length || 0,
            connection: connection
                ? (connection.ready ? 'Đã kết nối' : 'Không kết nối được')
                : 'Chưa kiểm tra',
        },
    };
}
