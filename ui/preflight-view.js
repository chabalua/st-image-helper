import { badge, el } from './dom-helpers.js';

function renderMessages(title, messages, className) {
    if (!messages.length) return null;

    return el('div', { className },
        el('strong', null, `${title} (${messages.length})`),
        el('ul', null, ...messages.map(message => el('li', null, message))),
    );
}

/**
 * Render a combined preflight summary without exposing credentials or raw
 * settings in the DOM.
 * @param {ReturnType<import('../lib/preflight-summary.js').summarizePreflight>} summary
 * @returns {HTMLElement}
 */
export function renderPreflightSummary(summary) {
    const details = summary.details;
    const blockers = renderMessages('Lỗi chặn', summary.blockers, 'ih46-text-error');
    const warnings = renderMessages('Cảnh báo', summary.warnings, 'ih46-text-muted');

    return el('div', { className: 'ih46-preflight', role: 'status', 'aria-live': 'polite' },
        el('div', { className: 'ih46-flex-center ih46-gap-3' },
            badge(summary.ready ? 'Sẵn sàng tạo ảnh' : 'Chưa sẵn sàng', summary.ready ? 'connected' : 'error'),
        ),
        el('div', { className: 'ih46-preflight-item' },
            el('span', { className: 'ih46-preflight-label' }, `Nhân vật: ${details.character}`),
        ),
        el('div', { className: 'ih46-preflight-item' },
            el('span', { className: 'ih46-preflight-label' }, `Workflow: ${details.workflow}`),
        ),
        el('div', { className: 'ih46-preflight-item' },
            el('span', { className: 'ih46-preflight-label' },
                `Patch: ${details.patchStrategy} · LoRA: ${details.loraCount} · Node liên quan: ${details.affectedNodeCount}`,
            ),
        ),
        el('div', { className: 'ih46-preflight-item' },
            el('span', { className: 'ih46-preflight-label' },
                `Lorebook: ${details.lorebookCount} · Entry dùng: ${details.lorebookEntryCount} · Bỏ qua: ${details.skippedLorebookEntryCount}`,
            ),
        ),
        el('div', { className: 'ih46-preflight-item' },
            el('span', { className: 'ih46-preflight-label' }, `ComfyUI: ${details.connection}`),
        ),
        blockers,
        warnings,
    );
}
