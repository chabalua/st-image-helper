import { el, card, iconButton, input, select, formGroup, formRow, banner, clearChildren, disclosure } from '../dom-helpers.js';
import { createWorkflowProfile } from '../../lib/schema.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { createCatalogControlState } from '../../lib/comfyui-catalog-controls.js';
import { openWorkflowEditor } from '../workflow-editor.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';
import {
    isProtectedWorkflowProfile,
    markImportedWorkflowProfile,
    removeWorkflowProfile,
} from '../../lib/workflow-registry.js';

export const ComfyUIPage = {
    render: async (context) => {
        const store = context.store;
        const shell = context.shell;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();

        let models = [];
        let vaes = [];
        let clips = [];
        let samplers = [];
        let schedulers = [];
        let capabilities = null;
        let connectionState = 'unknown';

        const title = el('h2', { className: 'ih46-page-title' }, 'ComfyUI & Workflow');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Kết nối ComfyUI, chọn models và quản lý workflow.');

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

        const apiInput = input('text', getUrl(), (val) => {
            try {
                const url = new URL(val);
                updateStore('comfyui.protocol', url.protocol.replace(':', ''));
                updateStore('comfyui.host', url.hostname);
                updateStore('comfyui.port', url.port || (url.protocol === 'https:' ? '443' : '80'));
            } catch (e) {
                // Ignore invalid URLs while typing
            }
        }, { placeholder: 'http://127.0.0.1:8188' });

        const authInput = input('password', store.getSettings().comfyui.apiKey || '', value => updateStore('comfyui.apiKey', value), {
            placeholder: 'Để trống nếu ComfyUI không có Basic Auth',
            autocomplete: 'off',
        });

        const capabilitySummary = el('div', { style: 'margin-top: 10px;' });

        const renderCapabilitySummary = () => {
            clearChildren(capabilitySummary);
            if (!capabilities) return;
            const server = capabilities.server || {};
            const deviceNames = (server.devices || []).map(device => device.name).filter(Boolean);
            const limits = capabilities.limits || {};
            const formatLimit = (label, spec) => {
                if (!spec) return null;
                const range = [
                    spec.min !== undefined ? `min ${spec.min}` : null,
                    spec.max !== undefined ? `max ${spec.max}` : null,
                    spec.step !== undefined ? `step ${spec.step}` : null,
                ].filter(Boolean).join(', ');
                return range ? `${label}: ${range}` : null;
            };
            const inventory = [
                `${models.length} model`,
                `${clips.length} CLIP`,
                `${vaes.length} VAE`,
                `${Array.isArray(capabilities.loras) ? capabilities.loras.length : 0} LoRA`,
                `${samplers.length} sampler`,
                `${schedulers.length} scheduler`,
            ].join(' · ');
            const runtime = [
                server.comfyuiVersion ? `ComfyUI ${server.comfyuiVersion}` : 'ComfyUI',
                ...deviceNames,
            ].join(' · ');
            const constraints = [
                formatLimit('Width', limits.width),
                formatLimit('Height', limits.height),
                formatLimit('Steps', limits.steps),
                formatLimit('CFG', limits.cfg),
                formatLimit('Denoise', limits.denoise),
                formatLimit('Seed', limits.seed),
                formatLimit('Batch', limits.batchSize),
            ].filter(Boolean).join(' · ');
            capabilitySummary.appendChild(banner(
                [runtime, inventory, constraints].filter(Boolean).join('\n'),
                'info',
                'fa-server',
            ));
        };

        const controlsContainer = el('div');

        const renderControls = () => {
            clearChildren(controlsContainer);
            const gen = store.getSettings().generation || {};
            const limits = capabilities?.limits || {};
            const connected = connectionState === 'ready' && Boolean(capabilities);
            const liveNumberAttrs = (name, fallback) => {
                const spec = limits[name] || {};
                const attrs = { ...fallback };
                for (const key of ['min', 'max', 'step']) {
                    if (Number.isFinite(spec[key])) attrs[key] = spec[key];
                }
                return attrs;
            };

            const catalogSelect = (values, savedValue, onChange, options = {}) => {
                const state = createCatalogControlState(values, savedValue, {
                    connected,
                    ...options,
                });
                return select(state.options, String(savedValue ?? ''), onChange, {
                    disabled: state.disabled,
                    title: state.disabled ? 'Kết nối ComfyUI để mở khóa lựa chọn từ catalog.' : '',
                });
            };

            const modelSel = catalogSelect(models, gen.model, (v) => updateStore('generation.model', v), {
                emptyLabel: 'Kết nối ComfyUI để chọn model',
            });
            const vaeSel = catalogSelect(vaes, gen.vae, (v) => updateStore('generation.vae', v), {
                defaultOption: { value: '', label: 'Mặc định' },
            });
            const clipSel = catalogSelect(clips, gen.clip, (v) => updateStore('generation.clip', v), {
                defaultOption: { value: '', label: 'Mặc định' },
            });
            const samplerSel = catalogSelect(samplers, gen.sampler, (v) => updateStore('generation.sampler', v), {
                emptyLabel: 'Kết nối ComfyUI để chọn sampler',
            });
            const schedulerSel = catalogSelect(schedulers, gen.scheduler, (v) => updateStore('generation.scheduler', v), {
                emptyLabel: 'Kết nối ComfyUI để chọn scheduler',
            });

            const widthInp = input('number', gen.width, (v) => updateStore('generation.width', parseInt(v)), liveNumberAttrs('width', { min: 64, max: 4096, step: 64 }));
            const heightInp = input('number', gen.height, (v) => updateStore('generation.height', parseInt(v)), liveNumberAttrs('height', { min: 64, max: 4096, step: 64 }));
            const stepsInp = input('number', gen.steps, (v) => updateStore('generation.steps', parseInt(v)), liveNumberAttrs('steps', { min: 1, max: 150 }));
            const cfgInp = input('number', gen.cfg, (v) => updateStore('generation.cfg', parseFloat(v)), liveNumberAttrs('cfg', { min: 0.1, max: 30, step: 0.5 }));
            const denoiseInp = input('number', gen.denoise, (v) => updateStore('generation.denoise', parseFloat(v)), liveNumberAttrs('denoise', { min: 0.0, max: 1.0, step: 0.05 }));
            const seedAttrs = liveNumberAttrs('seed', { min: -1 });
            seedAttrs.min = -1;
            if (seedAttrs.max > Number.MAX_SAFE_INTEGER) seedAttrs.max = Number.MAX_SAFE_INTEGER;
            const seedInp = input('number', gen.seed, (v) => updateStore('generation.seed', parseInt(v)), seedAttrs);
            const batchInp = input('number', 1, null, {
                min: 1,
                max: 1,
                disabled: true,
                title: 'SillyTavern hiện chỉ nhận một ảnh cho mỗi lượt tạo.',
            });
            const promptAdditionInput = (value, path, placeholder) => {
                const control = el('textarea', {
                    className: 'ih46-input ih46-textarea',
                    rows: 2,
                    placeholder,
                    spellcheck: 'false',
                });
                control.value = String(value ?? '');
                control.addEventListener('input', () => updateStore(path, control.value));
                return control;
            };
            const positiveAdditionInp = promptAdditionInput(
                gen.positivePromptAddition,
                'generation.positivePromptAddition',
                'Ví dụ: masterpiece, best quality, high detail',
            );
            const negativeAdditionInp = promptAdditionInput(
                gen.negativePromptAddition,
                'generation.negativePromptAddition',
                'Ví dụ: low quality, blurry, watermark',
            );

            controlsContainer.appendChild(
                card('Thông số sinh ảnh',
                    !connected ? banner(
                        'Các lựa chọn theo catalog đang bị khóa. Hãy dùng nút Kết nối ComfyUI ở trên; giá trị đã lưu vẫn được giữ nguyên.',
                        'warning',
                        'fa-plug-circle-xmark',
                    ) : null,
                    disclosure('Model & Pipeline', el('div', null,
                        formGroup('Model', modelSel),
                        formRow(
                            formGroup('VAE', vaeSel),
                            formGroup('CLIP', clipSel),
                        ),
                        formRow(
                            formGroup('Sampler', samplerSel),
                            formGroup('Scheduler', schedulerSel),
                        ),
                    ), true),
                    disclosure('Kích thước & Chất lượng', el('div', null,
                        formRow(
                            formGroup('Width', widthInp),
                            formGroup('Height', heightInp),
                            formGroup('Batch Size', batchInp, {
                                hint: 'Tạm khóa ở 1 vì proxy SillyTavern chỉ trả về một ảnh.',
                            }),
                        ),
                        formRow(
                            formGroup('Steps', stepsInp),
                            formGroup('CFG', cfgInp),
                            formGroup('Denoise', denoiseInp),
                        ),
                        formGroup('Seed (-1 = Random)', seedInp),
                    ), true),
                    disclosure('Prompt bổ sung', el('div', null,
                        formRow(
                            formGroup('Positive bổ sung', positiveAdditionInp, {
                                hint: 'Luôn nối sau prompt ảnh khi gửi vào %prompt%; không sửa block IMG_GEN trong chat.',
                            }),
                            formGroup('Negative bổ sung', negativeAdditionInp, {
                                hint: 'Luôn nối vào %negative%; không sửa block IMG_GEN trong chat.',
                            }),
                        ),
                    ), false),
                ),
            );
        };

        const workflowCardContainer = el('div');

        const fileInput = el('input', { type: 'file', accept: '.json', style: 'display: none' });
        fileInput.addEventListener('change', async (e) => {
            if (!e.target.files.length) return;
            const file = e.target.files[0];
            try {
                const text = await file.text();
                const json = JSON.parse(text);
                const profile = markImportedWorkflowProfile(
                    createWorkflowProfile(file.name.replace('.json', ''), json),
                );
                const currentWorkflows = store.getSettings().workflows || {};
                const workflows = { ...currentWorkflows, [profile.id]: profile };
                store.updateSettings({ workflows, activeWorkflowId: profile.id });
                shell.setDirty(true);
                renderWorkflowCard();
            } catch (err) {
                alert('Lỗi nhập workflow JSON: ' + err.message);
            } finally {
                fileInput.value = '';
            }
        });

        const renderWorkflowCard = () => {
            clearChildren(workflowCardContainer);
            const currentSettings = store.getSettings();
            const workflows = currentSettings.workflows || {};
            const activeId = currentSettings.activeWorkflowId;

            const wfOptions = Object.entries(workflows).map(([id, workflow]) => ({ value: id, label: workflow.name }));
            wfOptions.unshift({ value: '', label: '-- Chọn Workflow --' });

            const wfSelect = select(wfOptions, activeId || '', (v) => {
                updateStore('activeWorkflowId', v);
                renderWorkflowCard();
            });

            const importBtn = iconButton('Thêm workflow từ JSON', () => fileInput.click(), 'primary', { icon: 'fa-file-import' });
            const activeProfile = activeId ? workflows[activeId] : null;
            const activeWorkflow = activeProfile?.workflow || null;
            const isProtectedWorkflow = isProtectedWorkflowProfile(activeProfile);
            const deleteBtn = iconButton('Xóa workflow', () => {
                if (!activeId || !activeProfile || isProtectedWorkflow) return;
                const confirmed = window.confirm(
                    `Xóa workflow "${activeProfile.name || activeId}"?\n\nThao tác này không thể hoàn tác.`,
                );
                if (!confirmed) return;

                const latestSettings = store.getSettings();
                const result = removeWorkflowProfile(
                    latestSettings.workflows || {},
                    latestSettings.activeWorkflowId,
                    activeId,
                );
                if (!result.removed) return;

                store.replaceWorkflowRegistry(result.workflows, result.activeWorkflowId);
                shell.setDirty(true);
                renderWorkflowCard();
            }, 'danger', {
                icon: 'fa-trash',
                disabled: !activeProfile || isProtectedWorkflow,
            });
            deleteBtn.title = isProtectedWorkflow
                ? 'Workflow đi kèm Image Helper được bảo vệ và không thể xóa.'
                : 'Xóa workflow đã chọn khỏi Image Helper.';
            const editorBtn = iconButton('Sửa workflow trong trình chỉnh node', () => {
                if (!activeId || !activeProfile) return;
                openWorkflowEditor({
                    profile: activeProfile,
                    onSave: result => {
                        const latestSettings = store.getSettings();
                        const latestWorkflows = latestSettings.workflows || {};
                        const latestProfile = latestWorkflows[activeId];
                        if (!latestProfile) throw new Error('Workflow không còn tồn tại.');
                        store.updateSettings({
                            workflows: {
                                ...latestWorkflows,
                                [activeId]: {
                                    ...latestProfile,
                                    workflow: result.workflow,
                                    graphLayout: result.graphLayout,
                                    updatedAt: new Date().toISOString(),
                                },
                            },
                        });
                        shell.setDirty(true);
                        renderWorkflowCard();
                    },
                });
            }, 'primary', { icon: 'fa-diagram-project', disabled: !activeWorkflow });

            workflowCardContainer.appendChild(
                card('Quản lý Workflow',
                    formGroup('Workflow đang hoạt động', wfSelect),
                    el('div', { className: 'ih46-workflow-actions' }, importBtn, editorBtn, deleteBtn),
                    !activeWorkflow ? banner('Hãy chọn hoặc nhập một workflow API-format.', 'warning') : null,
                    fileInput,
                ),
            );
        };
        renderWorkflowCard();

        ComfyUIPage._disposeConnectionStatus?.();
        const connectionStatusControl = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
            onSnapshot: snapshot => {
                connectionState = snapshot.status;
                capabilities = snapshot.capabilities;
                models = Array.isArray(capabilities?.models) ? capabilities.models : [];
                vaes = Array.isArray(capabilities?.vaes) ? capabilities.vaes : [];
                clips = Array.isArray(capabilities?.clips) ? capabilities.clips : [];
                samplers = Array.isArray(capabilities?.samplers) ? capabilities.samplers : [];
                schedulers = Array.isArray(capabilities?.schedulers) ? capabilities.schedulers : [];
                renderCapabilitySummary();
                renderControls();
            },
        });
        ComfyUIPage._disposeConnectionStatus = connectionStatusControl.dispose;

        const settingsCard = card('Kết nối máy chủ',
            formGroup('API URL', apiInput, { hint: 'URL của ComfyUI (vd: http://127.0.0.1:8188)' }),
            formGroup('Basic Auth (tùy chọn)', authInput),
            connectionStatusControl.element,
            capabilitySummary,
        );

        const container = el('div', { className: 'ih46-page' }, title, desc, settingsCard, controlsContainer, workflowCardContainer);

        return container;
    },
    unmount: () => {
        ComfyUIPage._disposeConnectionStatus?.();
        ComfyUIPage._disposeConnectionStatus = null;
    },
};
