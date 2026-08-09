import { el, card, iconButton, input, select, formGroup, formRow, banner, badge, clearChildren, disclosure } from '../dom-helpers.js';
import { createWorkflowProfile } from '../../lib/schema.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { createCatalogControlState } from '../../lib/comfyui-catalog-controls.js';
import { openWorkflowEditor } from '../workflow-editor.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';
import { createWorkflowBuilder, getWorkflowBuilderConnectionNotice } from './workflow-builder.js';
import {
    extractWorkflowConfiguration,
    updateWorkflowConfiguration,
    updateWorkflowLora,
} from '../../lib/workflow-configuration.js';
import {
    createWorkflowSelectOptions,
    findWorkflowNameConflict,
    isProtectedWorkflowProfile,
    markImportedWorkflowProfile,
    removeWorkflowProfile,
} from '../../lib/workflow-registry.js';

export function getComfyUITransportNotice(capabilities) {
    if (capabilities?.transport?.mode !== 'stock') return '';
    return 'Đang dùng chế độ tương thích SillyTavern chuẩn. Tạo ảnh cơ bản vẫn hoạt động; tiến trình chi tiết và hủy job phía ComfyUI chưa được bảo đảm.';
}

export const ComfyUIPage = {
    render: async (context) => {
        const store = context.store;
        const shell = context.shell;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();

        let models = [];
        let checkpoints = [];
        let unets = [];
        let ggufs = [];
        let vaes = [];
        let clips = [];
        let clipTypes = [];
        let samplers = [];
        let schedulers = [];
        let loras = [];
        let capabilities = null;
        let connectionState = 'unknown';
        let _builder = null;
        let _activeTab = ['connect', 'builder', 'advanced'].includes(context.initialTab)
            ? context.initialTab
            : 'connect';
        let builderHasUnsavedChanges = false;

        const title = el('h2', { className: 'ih46-page-title' }, 'ComfyUI và Quy trình');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Kết nối máy tạo ảnh, dựng quy trình và chỉnh các thông số đang dùng.');

        const updateStore = (path, value) => {
            const parts = path.split('.');
            const update = {};
            let current = update;
            for (let i = 0; i < parts.length - 1; i++) {
                current[parts[i]] = {};
                current = current[parts[i]];
            }
            current[parts[parts.length - 1]] = value;
            store.updateSettings(update);
            connectionSession.syncSettings(store.getSettings());
            shell.setDirty(true);
        };

        const getUrl = () => {
            const s = store.getSettings();
            return `${s.comfyui.protocol}://${s.comfyui.host}:${s.comfyui.port}`;
        };

        // ── Tab system ──
        const tabs = [
            { id: 'connect', label: 'Kết nối' },
            { id: 'builder', label: 'Trình dựng quy trình' },
            { id: 'advanced', label: 'Cấu hình' },
        ];

        const tabBar = el('div', {
            className: 'ih46-tab-bar',
            role: 'tablist',
            'aria-label': 'Cấu hình ComfyUI',
        });
        const tabButtons = {};
        const tabContents = {};

        tabs.forEach(tab => {
            const active = tab.id === _activeTab;
            const tabId = `ih46-comfy-tab-${tab.id}`;
            const panelId = `ih46-comfy-panel-${tab.id}`;
            const tabBtn = el('button', {
                className: `ih46-tab-btn${active ? ' active' : ''}`,
                type: 'button',
                id: tabId,
                role: 'tab',
                'aria-controls': panelId,
                'aria-selected': String(active),
                tabindex: active ? '0' : '-1',
                'data-tab': tab.id,
            }, tab.label);
            tabBtn.addEventListener('click', () => switchTab(tab.id));
            tabBtn.addEventListener('keydown', event => handleTabKeydown(event, tab.id));
            tabBar.appendChild(tabBtn);
            tabButtons[tab.id] = tabBtn;
            tabContents[tab.id] = el('div', {
                className: 'ih46-tab-content',
                id: panelId,
                role: 'tabpanel',
                'aria-labelledby': tabId,
                tabindex: '0',
                hidden: !active,
            });
        });

        const switchTab = (tabId, options = {}) => {
            if (!tabButtons[tabId]) return;
            _activeTab = tabId;
            Object.entries(tabButtons).forEach(([id, tabButton]) => {
                const active = id === tabId;
                tabButton.classList.toggle('active', active);
                tabButton.setAttribute('aria-selected', String(active));
                tabButton.setAttribute('tabindex', active ? '0' : '-1');
            });
            Object.entries(tabContents).forEach(([id, panel]) => {
                panel.hidden = id !== tabId;
            });
            if (options.focus) tabButtons[tabId].focus();
        };

        const handleTabKeydown = (event, currentId) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const currentIndex = tabs.findIndex(tab => tab.id === currentId);
            const nextIndex = event.key === 'Home'
                ? 0
                : event.key === 'End'
                    ? tabs.length - 1
                    : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length)
                        % tabs.length;
            switchTab(tabs[nextIndex].id, { focus: true });
        };

        // ── Pre-allocate containers ──
        const capabilitySummary = el('div', { style: 'margin-top: 10px;' });
        const controlsContainer = el('div');
        const workflowCardContainer = el('div');
        const builderStatusContainer = el('div');
        const workflowSaveStatusContainer = el('div');
        const builderContainer = el('div', { className: 'ih46-wf-builder-container' });

        // ── Render helpers (defined BEFORE connection callback uses them) ──
        const renderCapabilitySummary = () => {
            clearChildren(capabilitySummary);
            if (!capabilities) return;
            const server = capabilities.server || {};
            const deviceNames = (server.devices || []).map(d => d.name).filter(Boolean);
            const inventory = [
                `${models.length} model`, `${clips.length} bộ mã hóa`, `${vaes.length} VAE`,
                `${loras.length} LoRA`, `${samplers.length} bộ lấy mẫu`, `${schedulers.length} lịch lấy mẫu`,
            ].join(' · ');
            const runtime = [server.comfyuiVersion ? `ComfyUI ${server.comfyuiVersion}` : 'ComfyUI', ...deviceNames].join(' · ');
            capabilitySummary.appendChild(banner([runtime, inventory].filter(Boolean).join('\n'), 'info', 'fa-server'));
            const transportNotice = getComfyUITransportNotice(capabilities);
            if (transportNotice) {
                capabilitySummary.appendChild(banner(transportNotice, 'warning', 'fa-circle-info'));
            }
        };

        const renderBuilderStatus = () => {
            clearChildren(builderStatusContainer);
            const notice = getWorkflowBuilderConnectionNotice(connectionState, capabilities);
            if (notice) {
                builderStatusContainer.appendChild(banner(notice, 'warning', 'fa-plug-circle-xmark'));
            }
        };

        const getActiveWorkflowProfile = () => {
            const settings = store.getSettings();
            return settings.workflows?.[settings.activeWorkflowId] || null;
        };

        const updateActiveWorkflow = workflow => {
            const settings = store.getSettings();
            const activeId = settings.activeWorkflowId;
            const profile = settings.workflows?.[activeId];
            if (!activeId || !profile) return false;
            store.updateSettings({
                workflows: {
                    ...settings.workflows,
                    [activeId]: {
                        ...profile,
                        workflow,
                        updatedAt: new Date().toISOString(),
                    },
                },
            });
            shell.setDirty(true);
            return true;
        };

        const updateWorkflowSetting = (key, value) => {
            const profile = getActiveWorkflowProfile();
            if (!profile?.workflow) {
                updateStore(`generation.${key}`, value);
                return;
            }
            updateActiveWorkflow(updateWorkflowConfiguration(profile.workflow, { [key]: value }));
        };

        const renderControls = () => {
            clearChildren(controlsContainer);
            const profile = getActiveWorkflowProfile();
            const savedGeneration = store.getSettings().generation || {};
            const workflowConfiguration = profile?.workflow
                ? extractWorkflowConfiguration(profile.workflow, savedGeneration)
                : {
                    generation: savedGeneration,
                    loras: [],
                    structure: {
                        negativeMode: 'encode',
                        samplers: [],
                        upscaleModes: [],
                        faceDetailerCount: 0,
                    },
                };
            const gen = workflowConfiguration.generation;
            const structure = workflowConfiguration.structure;
            const limits = capabilities?.limits || {};
            const connected = connectionState === 'ready' && Boolean(capabilities);

            const liveNumberAttrs = (name, fallback) => {
                const spec = limits[name] || {};
                const attrs = { ...fallback };
                for (const key of ['min', 'max', 'step']) if (Number.isFinite(spec[key])) attrs[key] = spec[key];
                return attrs;
            };

            const catalogSelect = (values, savedValue, onChange, options = {}) => {
                const state = createCatalogControlState(values, savedValue, { connected, ...options });
                return select(state.options, String(savedValue ?? ''), onChange, {
                    disabled: state.disabled,
                    title: state.disabled ? 'Kết nối ComfyUI để mở khóa catalog.' : '',
                });
            };

            const modelSel = catalogSelect(models, gen.model, v => updateWorkflowSetting('model', v), { emptyLabel: 'Kết nối ComfyUI để chọn model' });
            const vaeSel = catalogSelect(vaes, gen.vae, v => updateWorkflowSetting('vae', v), { defaultOption: { value: '', label: 'Mặc định' } });
            const clipSel = catalogSelect(clips, gen.clip, v => updateWorkflowSetting('clip', v), { defaultOption: { value: '', label: 'Mặc định' } });
            const samplerSel = catalogSelect(samplers, gen.sampler, v => updateWorkflowSetting('sampler', v), { emptyLabel: 'Kết nối ComfyUI để chọn sampler' });
            const schedulerSel = catalogSelect(schedulers, gen.scheduler, v => updateWorkflowSetting('scheduler', v), { emptyLabel: 'Kết nối ComfyUI để chọn scheduler' });

            const widthInp = input('number', gen.width, v => updateWorkflowSetting('width', parseInt(v)), liveNumberAttrs('width', { min: 64, max: 4096, step: 64 }));
            const heightInp = input('number', gen.height, v => updateWorkflowSetting('height', parseInt(v)), liveNumberAttrs('height', { min: 64, max: 4096, step: 64 }));
            const stepsInp = input('number', gen.steps, v => updateWorkflowSetting('steps', parseInt(v)), liveNumberAttrs('steps', { min: 1, max: 150 }));
            const cfgInp = input('number', gen.cfg, v => updateWorkflowSetting('cfg', parseFloat(v)), liveNumberAttrs('cfg', { min: 0.1, max: 30, step: 0.5 }));
            const denoiseInp = input('number', gen.denoise, v => updateWorkflowSetting('denoise', parseFloat(v)), liveNumberAttrs('denoise', { min: 0.0, max: 1.0, step: 0.05 }));
            const seedInp = input('number', gen.seed, v => updateWorkflowSetting('seed', parseInt(v)), { min: -1 });
            const batchInp = input('number', 1, null, { min: 1, max: 1, disabled: true, title: 'Tạm khóa ở 1.' });

            const posAdd = el('textarea', { className: 'ih46-input ih46-textarea', rows: 2, placeholder: 'Ví dụ: masterpiece, best quality' });
            posAdd.value = String(gen.positivePromptAddition ?? '');
            posAdd.addEventListener('input', () => updateStore('generation.positivePromptAddition', posAdd.value));
            const negAdd = el('textarea', { className: 'ih46-input ih46-textarea', rows: 2, placeholder: 'Ví dụ: low quality, blurry, watermark' });
            negAdd.value = String(gen.negativePromptAddition ?? '');
            negAdd.addEventListener('input', () => updateStore('generation.negativePromptAddition', negAdd.value));

            const upscaleLabel = structure.upscaleModes.length === 0
                ? 'Phóng lớn: không'
                : structure.upscaleModes.includes('latent') && structure.upscaleModes.includes('pixel')
                    ? 'Phóng lớn: latent + điểm ảnh'
                    : structure.upscaleModes.includes('latent')
                        ? 'Phóng lớn: latent'
                        : 'Phóng lớn: điểm ảnh';
            const workflowSteps = profile
                ? el(
                    'div',
                    {
                        className: 'ih46-config-workflow-steps',
                        role: 'group',
                        'aria-label': 'Các bước đã nạp từ quy trình',
                    },
                    el('span', { className: 'ih46-config-workflow-steps-label' }, 'Các bước đã nạp'),
                    badge(
                        structure.negativeMode === 'zero'
                            ? 'Loại trừ: ConditioningZeroOut'
                            : 'Loại trừ: dùng mô tả',
                        structure.negativeMode === 'zero' ? 'warning' : 'neutral',
                    ),
                    badge(`${structure.samplers.length} lượt lấy mẫu`, structure.samplers.length > 0 ? 'connected' : 'warning'),
                    badge(upscaleLabel, structure.upscaleModes.length > 0 ? 'connected' : 'neutral'),
                    badge(
                        structure.faceDetailerCount > 0
                            ? `Làm rõ mặt: ${structure.faceDetailerCount} bước`
                            : 'Làm rõ mặt: không',
                        structure.faceDetailerCount > 0 ? 'connected' : 'neutral',
                    ),
                )
                : null;

            controlsContainer.appendChild(card('Thông số tạo ảnh',
                profile
                    ? banner(`Đang đọc và cập nhật trực tiếp quy trình: ${profile.name}`, 'info', 'fa-diagram-project')
                    : banner('Chưa chọn quy trình; các giá trị tạm được lưu trong cấu hình chung.', 'warning'),
                !connected ? banner('Kết nối ComfyUI để mở khóa catalog.', 'warning', 'fa-plug-circle-xmark') : null,
                workflowSteps,
                disclosure('Model và thành phần đi kèm', el('div', null,
                    formGroup('Model', modelSel),
                    formRow(formGroup('VAE', vaeSel), formGroup('CLIP', clipSel)),
                    formRow(formGroup('Bộ lấy mẫu', samplerSel), formGroup('Lịch lấy mẫu', schedulerSel)),
                ), true),
                disclosure('Kích thước và chất lượng', el('div', null,
                    formRow(formGroup('Chiều rộng', widthInp), formGroup('Chiều cao', heightInp), formGroup('Số ảnh mỗi lượt', batchInp)),
                    formRow(formGroup('Số bước', stepsInp), formGroup('Độ bám mô tả (CFG)', cfgInp), formGroup('Mức thay đổi', denoiseInp)),
                    formGroup('Hạt giống (-1 là ngẫu nhiên)', seedInp),
                ), true),
                disclosure('Mô tả bổ sung', el('div', null,
                    formRow(
                        formGroup('Muốn thêm vào ảnh', posAdd, { hint: 'Nối sau mô tả ảnh.' }),
                        formGroup('Điều muốn tránh', negAdd, { hint: 'Nối vào phần loại trừ.' }),
                    ),
                ), false),
            ));

            if (workflowConfiguration.loras.length > 0) {
                const loraRows = el('div', { className: 'ih46-config-lora-list' });
                for (const lora of workflowConfiguration.loras) {
                    const loraSelect = catalogSelect(
                        loras,
                        lora.name,
                        value => {
                            const latest = getActiveWorkflowProfile();
                            if (!latest?.workflow) return;
                            updateActiveWorkflow(updateWorkflowLora(latest.workflow, lora.nodeId, { name: value }));
                        },
                        { emptyLabel: 'Kết nối ComfyUI để chọn LoRA' },
                    );
                    const modelStrength = input('number', lora.modelStrength, value => {
                        const latest = getActiveWorkflowProfile();
                        if (!latest?.workflow) return;
                        updateActiveWorkflow(updateWorkflowLora(latest.workflow, lora.nodeId, {
                            modelStrength: parseFloat(value),
                        }));
                    }, { min: -2, max: 2, step: 0.05 });
                    const clipStrength = lora.clipStrength === null
                        ? null
                        : input('number', lora.clipStrength, value => {
                            const latest = getActiveWorkflowProfile();
                            if (!latest?.workflow) return;
                            updateActiveWorkflow(updateWorkflowLora(latest.workflow, lora.nodeId, {
                                clipStrength: parseFloat(value),
                            }));
                        }, { min: -2, max: 2, step: 0.05 });
                    loraRows.appendChild(el(
                        'section',
                        { className: 'ih46-config-lora-row' },
                        el('h4', { className: 'ih46-config-lora-title' }, `${lora.title} · nút ${lora.nodeId}`),
                        formGroup('Tệp LoRA', loraSelect),
                        formRow(
                            formGroup('Độ mạnh model', modelStrength),
                            clipStrength ? formGroup('Độ mạnh bộ mã hóa', clipStrength) : null,
                        ),
                    ));
                }
                controlsContainer.appendChild(card(
                    'LoRA cố định trong quy trình',
                    el('p', { className: 'ih46-section-help' }, 'Đổi tệp và độ mạnh ngay tại đây. Không cần mở trình sửa nút.'),
                    loraRows,
                ));
            }
        };

        const mountBuilder = () => {
            clearChildren(builderContainer);
            builderHasUnsavedChanges = false;
            _builder = createWorkflowBuilder({
                catalog: {
                    models,
                    checkpoints,
                    unets,
                    ggufs,
                    vaes,
                    clips,
                    clipTypes,
                    samplers,
                    schedulers,
                    loras,
                    nodeDefinitions: capabilities?.nodeDefinitions || {},
                },
                getState: () => store.getSettings().generation || {},
                getProfile: getActiveWorkflowProfile,
                onStateChange: () => {
                    builderHasUnsavedChanges = true;
                    shell.setDirty(true);
                },
                validateName: (name, mode, sourceProfileId) => {
                    const latestWorkflows = store.getSettings().workflows || {};
                    const sourceProfile = latestWorkflows[sourceProfileId] || null;
                    const ignoredId = mode === 'overwrite' && !isProtectedWorkflowProfile(sourceProfile)
                        ? sourceProfileId
                        : '';
                    const conflict = findWorkflowNameConflict(latestWorkflows, name, ignoredId);
                    return conflict ? `Đã có quy trình tên "${name}". Hãy nhập tên khác.` : '';
                },
                onSave: result => {
                    const settings = store.getSettings();
                    const currentWorkflows = settings.workflows || {};
                    const activeId = settings.activeWorkflowId;
                    const activeProfile = currentWorkflows[activeId] || null;
                    let nextProfile;
                    let nextId;
                    if (result.mode === 'overwrite' && activeProfile && !isProtectedWorkflowProfile(activeProfile)) {
                        nextId = activeId;
                        nextProfile = {
                            ...activeProfile,
                            name: result.name,
                            description: result.description,
                            workflow: result.workflow,
                            updatedAt: new Date().toISOString(),
                        };
                    } else {
                        if (result.mode === 'overwrite' && isProtectedWorkflowProfile(activeProfile)) {
                            const accepted = window.confirm('Quy trình mặc định được bảo vệ. Lưu thay đổi thành một bản mới?');
                            if (!accepted) return;
                        }
                        nextProfile = markImportedWorkflowProfile(createWorkflowProfile(result.name, result.workflow));
                        nextProfile.description = result.description;
                        nextId = nextProfile.id;
                    }

                    store.updateSettings({
                        workflows: { ...currentWorkflows, [nextId]: nextProfile },
                        activeWorkflowId: nextId,
                    });
                    builderHasUnsavedChanges = false;
                    shell.setDirty(true);
                    renderWorkflowCard();
                    renderControls();
                    mountBuilder();
                    clearChildren(workflowSaveStatusContainer);
                    workflowSaveStatusContainer.appendChild(banner(
                        result.mode === 'overwrite' && nextId === activeId
                            ? `Đã cập nhật quy trình "${nextProfile.name}".`
                            : `Đã lưu quy trình mới "${nextProfile.name}".`,
                        'success',
                        'fa-circle-check',
                    ));
                    switchTab('advanced');
                },
            });
            builderContainer.appendChild(_builder.element);
        };

        const fileInput = el('input', { type: 'file', accept: '.json', style: 'display: none' });
        fileInput.addEventListener('change', async (e) => {
            if (!e.target.files.length) return;
            try {
                const text = await e.target.files[0].text();
                const json = JSON.parse(text);
                const profile = markImportedWorkflowProfile(createWorkflowProfile(e.target.files[0].name.replace('.json', ''), json));
                const currentWorkflows = store.getSettings().workflows || {};
                store.updateSettings({ workflows: { ...currentWorkflows, [profile.id]: profile }, activeWorkflowId: profile.id });
                shell.setDirty(true);
                renderWorkflowCard();
                renderControls();
                mountBuilder();
            } catch (err) { alert('Lỗi nhập workflow JSON: ' + err.message); }
            finally { fileInput.value = ''; }
        });

        const renderWorkflowCard = () => {
            clearChildren(workflowCardContainer);
            const settings = store.getSettings();
            const workflows = settings.workflows || {};
            const activeId = settings.activeWorkflowId;
            const wfOptions = createWorkflowSelectOptions(workflows);
            wfOptions.unshift({ value: '', label: '-- Chọn quy trình --' });

            const wfSelect = select(wfOptions, activeId || '', v => {
                if (
                    builderHasUnsavedChanges
                    && !window.confirm('Trình dựng có thay đổi chưa lưu. Bỏ thay đổi và chuyển quy trình?')
                ) {
                    wfSelect.value = activeId || '';
                    return;
                }
                updateStore('activeWorkflowId', v);
                renderWorkflowCard();
                renderControls();
                mountBuilder();
            });
            const activeProfile = activeId ? workflows[activeId] : null;
            const activeWorkflow = activeProfile?.workflow || null;
            const isProtected = isProtectedWorkflowProfile(activeProfile);

            const importBtn = iconButton('Nhập tệp JSON', () => fileInput.click(), 'primary', { icon: 'fa-file-import' });
            const deleteBtn = iconButton('Xóa', () => {
                if (!activeId || !activeProfile || isProtected) return;
                if (!window.confirm(`Xóa quy trình "${activeProfile.name || activeId}"?`)) return;
                const result = removeWorkflowProfile(store.getSettings().workflows || {}, store.getSettings().activeWorkflowId, activeId);
                if (!result.removed) return;
                store.replaceWorkflowRegistry(result.workflows, result.activeWorkflowId);
                shell.setDirty(true);
                renderWorkflowCard();
                renderControls();
                mountBuilder();
            }, 'danger', { icon: 'fa-trash', disabled: !activeProfile || isProtected });

            const editorBtn = iconButton('Mở trình sửa nút', () => {
                if (!activeId || !activeProfile) return;
                openWorkflowEditor({
                    profile: activeProfile,
                    onSave: result => {
                        const latestWorkflows = store.getSettings().workflows || {};
                        const latestProfile = latestWorkflows[activeId];
                        if (!latestProfile) throw new Error('Quy trình không còn tồn tại.');
                        store.updateSettings({ workflows: { ...latestWorkflows, [activeId]: { ...latestProfile, workflow: result.workflow, graphLayout: result.graphLayout, updatedAt: new Date().toISOString() } } });
                        shell.setDirty(true);
                        renderWorkflowCard();
                        renderControls();
                        mountBuilder();
                    },
                });
            }, 'primary', { icon: 'fa-diagram-project', disabled: !activeWorkflow });

            const builderBtn = iconButton('Mở trong Trình dựng', () => {
                if (
                    builderHasUnsavedChanges
                    && !window.confirm('Nạp lại quy trình sẽ bỏ các thay đổi chưa lưu trong Trình dựng. Tiếp tục?')
                ) {
                    return;
                }
                mountBuilder();
                switchTab('builder');
            }, 'secondary', { icon: 'fa-cubes' });

            workflowCardContainer.appendChild(card('Quản lý quy trình',
                formGroup('Quy trình đang dùng', wfSelect),
                el('div', { className: 'ih46-workflow-actions' }, importBtn, editorBtn, builderBtn, deleteBtn),
                !activeWorkflow ? banner('Chọn hoặc nhập một quy trình, hoặc tạo mới bằng Trình dựng.', 'info') : null,
                fileInput,
            ));
        };
        // ── Connection status (NOW after renderControls is defined) ──
        ComfyUIPage._disposeConnectionStatus?.();
        const connectionStatusControl = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
            onSnapshot: snapshot => {
                connectionState = snapshot.status;
                capabilities = snapshot.capabilities;
                models = Array.isArray(capabilities?.models) ? capabilities.models : [];
                checkpoints = Array.isArray(capabilities?.checkpoints) ? capabilities.checkpoints : [];
                unets = Array.isArray(capabilities?.unets) ? capabilities.unets : [];
                ggufs = Array.isArray(capabilities?.ggufs) ? capabilities.ggufs : [];
                vaes = Array.isArray(capabilities?.vaes) ? capabilities.vaes : [];
                clips = Array.isArray(capabilities?.clips) ? capabilities.clips : [];
                clipTypes = Array.isArray(capabilities?.clipTypes) ? capabilities.clipTypes : [];
                loras = Array.isArray(capabilities?.loras) ? capabilities.loras : [];
                samplers = Array.isArray(capabilities?.samplers) ? capabilities.samplers : [];
                schedulers = Array.isArray(capabilities?.schedulers) ? capabilities.schedulers : [];
                renderCapabilitySummary();
                renderControls();
                renderBuilderStatus();
                if (_builder) _builder.updateCatalog({
                    models,
                    checkpoints,
                    unets,
                    ggufs,
                    vaes,
                    clips,
                    clipTypes,
                    samplers,
                    schedulers,
                    loras,
                    nodeDefinitions: capabilities?.nodeDefinitions || {},
                });
            },
        });
        ComfyUIPage._disposeConnectionStatus = connectionStatusControl.dispose;

        // ── TAB 1: Kết nối ──
        const apiInput = input('text', getUrl(), val => {
            try {
                const url = new URL(val);
                updateStore('comfyui.protocol', url.protocol.replace(':', ''));
                updateStore('comfyui.host', url.hostname);
                updateStore('comfyui.port', url.port || (url.protocol === 'https:' ? '443' : '80'));
            } catch (e) { /* ignore */ }
        }, { placeholder: 'http://127.0.0.1:8188' });

        const authInput = input('password', store.getSettings().comfyui.apiKey || '', v => updateStore('comfyui.apiKey', v), {
            placeholder: 'Để trống nếu không có Basic Auth', autocomplete: 'off',
        });

        tabContents.connect.appendChild(card('Kết nối máy chủ ComfyUI',
            formGroup('Địa chỉ máy chủ', apiInput, { hint: 'Ví dụ: http://127.0.0.1:8188' }),
            formGroup('Xác thực cơ bản (tùy chọn)', authInput),
            connectionStatusControl.element,
            capabilitySummary,
        ));

        // ── TAB 2: Trình dựng quy trình ──
        mountBuilder();
        renderBuilderStatus();
        tabContents.builder.appendChild(builderStatusContainer);
        tabContents.builder.appendChild(builderContainer);

        // ── TAB 3: Cấu hình ──
        tabContents.advanced.appendChild(workflowCardContainer);
        tabContents.advanced.appendChild(workflowSaveStatusContainer);
        tabContents.advanced.appendChild(controlsContainer);
        renderWorkflowCard();
        renderControls();

        const container = el('div', { className: 'ih46-page ih46-page-wide ih46-comfy-page' }, title, desc, tabBar,
            tabContents.connect, tabContents.builder, tabContents.advanced,
        );

        return container;
    },
    unmount: () => {
        ComfyUIPage._disposeConnectionStatus?.();
        ComfyUIPage._disposeConnectionStatus = null;
    },
};
