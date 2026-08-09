import { el, card, button, banner, clearChildren, spinner } from '../dom-helpers.js';
import { runPreflight } from '../../lib/diagnostics.js';
import { summarizePreflight } from '../../lib/preflight-summary.js';
import { renderPreflightSummary } from '../preflight-view.js';
import {
    applyV45MigrationPlan,
    persistExtensionSettings,
    prepareV45Migration,
    readV45Settings,
    rollbackV45Backup,
} from '../../lib/v45-migration-service.js';

export const AdvancedPage = {
    render: async (context) => {
        const store = context.store;
        const shell = context.shell;
        const host = context.hostAdapter;
        const title = el('h2', { className: 'ih46-page-title' }, 'Nâng cao và Chẩn đoán');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Di chuyển, sao lưu và kiểm tra lỗi.');

        const migrationRead = readV45Settings(host.extensionSettings);
        const migrationResult = el('div', { className: 'ih46-migration-result' });
        let activePlan = null;
        let latestBackupId = getLatestBackupId(store.getSettings());
        const migrationAdapter = {
            getCurrentSettings: () => store.getSettingsSnapshot(),
            setCurrentSettings: settings => store.replaceSettings(settings, { persist: false }),
            persist: () => persistExtensionSettings(host),
        };

        const renderPlan = plan => {
            clearChildren(migrationResult);
            if (!plan.available) {
                migrationResult.appendChild(banner(plan.warnings.join(' · '), 'warning'));
                return;
            }
            migrationResult.append(
                banner(
                    `Nguồn: ${plan.source.name} · ${plan.source.path}[${plan.source.index}]`,
                    'info',
                ),
                plan.alreadyApplied
                    ? banner('Nguồn này đã được áp dụng. Chạy lại sẽ không nhân đôi dữ liệu.', 'success')
                    : el(
                        'div',
                        { className: 'ih46-migration-summary' },
                        el('strong', null, `${plan.changes.length} thay đổi · ${plan.skipped.length} mục bỏ qua`),
                        renderMigrationItems(plan.changes, 'Thay đổi sẽ áp dụng'),
                        renderMigrationItems(plan.skipped, 'Giữ nguyên / không hỗ trợ'),
                    ),
            );
            for (const warning of plan.warnings) {
                migrationResult.appendChild(banner(warning, 'warning'));
            }
        };

        let analyzeBtn;
        let applyBtn;
        let rollbackBtn;
        analyzeBtn = button('1. Phân tích v45.1', () => {
            activePlan = prepareV45Migration({
                extensionSettings: host.extensionSettings,
                currentSettings: store.getSettingsSnapshot(),
                characters: host.characters || [],
            });
            renderPlan(activePlan);
            applyBtn.disabled = !activePlan.available || activePlan.alreadyApplied;
        }, 'secondary', { icon: 'fa-magnifying-glass' });

        applyBtn = button('2. Áp dụng kế hoạch', async () => {
            if (!activePlan || activePlan.alreadyApplied) return;
            analyzeBtn.disabled = true;
            applyBtn.disabled = true;
            rollbackBtn.disabled = true;
            try {
                const result = await applyV45MigrationPlan(activePlan, migrationAdapter);
                latestBackupId = result.backup?.id || latestBackupId;
                shell.setDirty(false);
                clearChildren(migrationResult);
                migrationResult.appendChild(banner(
                    `Migration hoàn tất. Backup ${result.backup.id} đã được lưu và loại ${result.backup.secretsOmitted} trường nhạy cảm.`,
                    'success',
                ));
                activePlan = prepareV45Migration({
                    extensionSettings: host.extensionSettings,
                    currentSettings: store.getSettingsSnapshot(),
                    characters: host.characters || [],
                });
            } catch (error) {
                clearChildren(migrationResult);
                const rollbackText = error.rollbackSucceeded === false
                    ? ' Rollback cũng không lưu được; hãy tránh đóng trang và sao lưu settings ngay.'
                    : '';
                migrationResult.appendChild(banner(
                    `Migration thất bại: ${error.message}.${rollbackText}`,
                    'error',
                ));
            } finally {
                analyzeBtn.disabled = false;
                applyBtn.disabled = true;
                rollbackBtn.disabled = !latestBackupId;
            }
        }, 'primary', {
            icon: 'fa-arrow-right-arrow-left',
            disabled: true,
        });

        rollbackBtn = button('Khôi phục backup gần nhất', async () => {
            if (!latestBackupId) return;
            rollbackBtn.disabled = true;
            analyzeBtn.disabled = true;
            applyBtn.disabled = true;
            try {
                await rollbackV45Backup(latestBackupId, migrationAdapter);
                shell.setDirty(false);
                activePlan = null;
                clearChildren(migrationResult);
                migrationResult.appendChild(banner(
                    `Đã khôi phục backup ${latestBackupId}. API key v46 hiện tại được giữ nguyên.`,
                    'success',
                ));
            } catch (error) {
                clearChildren(migrationResult);
                migrationResult.appendChild(banner(
                    `Không khôi phục được backup: ${error.message}`,
                    'error',
                ));
            } finally {
                analyzeBtn.disabled = false;
                rollbackBtn.disabled = !latestBackupId;
            }
        }, 'danger', {
            icon: 'fa-rotate-left',
            disabled: !latestBackupId,
        });

        const backupCard = card('Sao lưu & Di chuyển',
            el('p', { className: 'ih46-text-muted' }, 'Quy trình hai bước: xem dry-run trước, sau đó mới áp dụng. Không tự sửa script v45.1.'),
            migrationRead.found
                ? banner(
                    `Đã tìm thấy ${migrationRead.source.name} trong ${migrationRead.source.path}.`,
                    'success',
                )
                : banner(migrationRead.warnings.join(' · '), 'warning'),
            banner('API key/token không được nhập, ghi vào backup hoặc hiển thị trong báo cáo.', 'info'),
            el('div', { className: 'ih46-flex-center ih46-gap-3' }, analyzeBtn, applyBtn, rollbackBtn),
            migrationResult,
        );

        const diagnosticResult = el('div');
        let diagnosticBtn;
        diagnosticBtn = button('Chạy chẩn đoán', async () => {
            diagnosticBtn.disabled = true;
            clearChildren(diagnosticResult);
            diagnosticResult.appendChild(el('div', { className: 'ih46-flex-center ih46-gap-3' },
                spinner('sm'),
                el('span', null, 'Đang kiểm tra context, lorebook, LoRA và workflow…'),
            ));

            try {
                const diagnostics = await runPreflight(context.hostAdapter);
                const summary = summarizePreflight(diagnostics);
                clearChildren(diagnosticResult);
                diagnosticResult.appendChild(renderPreflightSummary(summary));
            } catch (error) {
                clearChildren(diagnosticResult);
                diagnosticResult.appendChild(banner(`Chẩn đoán thất bại: ${error.message || error}`, 'error'));
            } finally {
                diagnosticBtn.disabled = false;
            }
        }, 'secondary', { icon: 'fa-stethoscope' });

        const debugCard = card('Chẩn đoán',
            el('p', { className: 'ih46-text-muted' }, 'Kiểm tra nhận diện nhân vật, lorebook, LoRA và workflow mà không tạo ảnh. Báo cáo không hiển thị API key.'),
            diagnosticBtn,
            diagnosticResult,
            banner('Khôi phục mặc định đang bị khóa cho tới khi có bước xác nhận và sao lưu an toàn.', 'warning'),
            button('Khôi phục cài đặt gốc (chưa khả dụng)', null, 'danger', {
                icon: 'fa-trash',
                disabled: true,
                title: 'Chưa có quy trình xác nhận và sao lưu an toàn.',
            }),
        );

        const container = el('div', { className: 'ih46-page' }, title, desc, backupCard, debugCard);
        return container;
    },
    unmount: () => {},
};

function renderMigrationItems(items, title) {
    if (!items.length) return null;
    return el(
        'div',
        { className: 'ih46-migration-group' },
        el('strong', null, title),
        el(
            'ul',
            { className: 'ih46-migration-list' },
            ...items.slice(0, 30).map(item => el(
                'li',
                null,
                el('code', null, item.path),
                ` — ${item.reason}`,
                item.from || item.to
                    ? el('span', { className: 'ih46-text-muted' }, ` (${item.from || '—'} → ${item.to || '—'})`)
                    : null,
            )),
        ),
        items.length > 30
            ? el('p', { className: 'ih46-text-muted' }, `Còn ${items.length - 30} mục khác.`)
            : null,
    );
}

function getLatestBackupId(settings) {
    const backups = Array.isArray(settings?.migration?.v45Backups)
        ? settings.migration.v45Backups
        : [];
    return backups.at(-1)?.id || null;
}
