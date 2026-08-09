/**
 * Workflow Builder: visual controls that emit ComfyUI API-format workflows.
 */

import { el, button, select, input, clearChildren, banner } from '../dom-helpers.js';
import { normalizeCatalogOptions } from '../../lib/comfyui-catalog-controls.js';
import {
    cloneWorkflow,
    extractWorkflowConfiguration,
    isWorkflowLink,
    listWorkflowNodeInputs,
    updateWorkflowConfiguration,
    updateWorkflowLora,
} from '../../lib/workflow-configuration.js';

const NODE_TYPES = {
    loadModel: {
        label: 'Nạp model',
        description: 'Chọn model và các thành phần đi kèm.',
        required: true,
        params: [
            { key: 'model', label: 'Model', type: 'select' },
            { key: 'clip', label: 'CLIP', type: 'select' },
            { key: 'clipType', label: 'Loại CLIP', type: 'select' },
            { key: 'vae', label: 'VAE', type: 'select' },
            { key: 'negativeMode', label: 'Phần loại trừ', type: 'select', options: [
                { value: 'encode', label: 'Dùng mô tả loại trừ' },
                { value: 'zero', label: 'Tắt — ConditioningZeroOut (Krea 2)' },
            ] },
        ],
    },
    ksampler: {
        label: 'Lấy mẫu chính',
        description: 'Quyết định số bước và cách dựng ảnh.',
        required: true,
        params: [
            { key: 'steps', label: 'Số bước', type: 'number', default: 8, min: 1, max: 150 },
            { key: 'sampler', label: 'Bộ lấy mẫu', type: 'select' },
            { key: 'scheduler', label: 'Lịch lấy mẫu', type: 'select' },
        ],
    },
    upscale: {
        label: 'Phóng lớn ảnh',
        description: 'Tăng kích thước trước lượt lấy mẫu tiếp theo.',
        required: false,
        params: [
            { key: 'upscaler', label: 'Cách phóng lớn', type: 'select', options: [
                { value: 'Latent Upscale', label: 'Phóng lớn không gian ẩn' },
                { value: 'Pixel Upscale', label: 'Phóng lớn điểm ảnh' },
            ] },
        ],
    },
    faceDetail: {
        label: 'Làm rõ khuôn mặt',
        description: 'Bước tùy chọn để sửa chi tiết khuôn mặt.',
        required: false,
        params: [
            { key: 'bboxThreshold', label: 'Ngưỡng nhận diện', type: 'number', default: 0.5, min: 0.1, max: 1, step: 0.05 },
            { key: 'denoise', label: 'Mức thay đổi', type: 'number', default: 0.18, min: 0, max: 1, step: 0.01 },
            { key: 'steps', label: 'Số bước', type: 'number', default: 3, min: 1, max: 20 },
        ],
    },
};

const PRESETS = [
    { name: 'Anima cơ bản', description: 'Model và một lượt lấy mẫu', negativeMode: 'encode', nodes: { loadModel: true, ksampler: true } },
    { name: 'Anima + khuôn mặt', description: 'Thêm bước làm rõ khuôn mặt', negativeMode: 'encode', nodes: { loadModel: true, ksampler: true, faceDetail: true } },
    { name: 'Krea 2 hai lượt', description: 'Phóng lớn và lấy mẫu lần hai', negativeMode: 'zero', nodes: { loadModel: true, ksampler: true, ksampler2: true, upscale: true, faceDetail: true } },
];

const DEFAULT_STATE = {
    loadModel: { enabled: true, model: '', clip: '', clipType: '', vae: '', negativeMode: 'encode' },
    ksampler: { enabled: true, steps: 8, sampler: '', scheduler: '' },
    ksampler2: { enabled: false, steps: 20, sampler: '', scheduler: '' },
    loras: [],
    upscale: { enabled: false, upscaler: 'Latent Upscale' },
    faceDetail: { enabled: false, bboxThreshold: 0.5, denoise: 0.18, steps: 3 },
};

function copyState(seed = {}) {
    const generation = seed.generation || seed;
    const inferredClipType = String(generation.clipType || inferWorkflowBuilderClipType(generation.model));
    return {
        loadModel: {
            ...DEFAULT_STATE.loadModel,
            model: String(generation.model || ''),
            clip: String(generation.clip || ''),
            clipType: String(generation.clipType || ''),
            vae: String(generation.vae || ''),
            negativeMode: generation.negativeMode === 'zero' || generation.negativeMode === 'encode'
                ? generation.negativeMode
                : inferredClipType === 'krea2' ? 'zero' : 'encode',
        },
        ksampler: {
            ...DEFAULT_STATE.ksampler,
            steps: Number.isFinite(generation.steps) ? generation.steps : DEFAULT_STATE.ksampler.steps,
            sampler: String(generation.sampler || ''),
            scheduler: String(generation.scheduler || ''),
        },
        ksampler2: { ...DEFAULT_STATE.ksampler2 },
        loras: [],
        upscale: { ...DEFAULT_STATE.upscale },
        faceDetail: { ...DEFAULT_STATE.faceDetail },
    };
}

function catalogValues(values) {
    return new Set(normalizeCatalogOptions(values || []).map(option => option.value));
}

export function createWorkflowBuilderCatalogOptions(catalog, key) {
    const empty = [{ value: '', label: 'Kết nối ComfyUI để nạp danh sách', disabled: true }];
    const source = catalog || {};
    const normalized = normalizeCatalogOptions(source[{
        model: 'models',
        vae: 'vaes',
        clip: 'clips',
        clipType: 'clipTypes',
        sampler: 'samplers',
        scheduler: 'schedulers',
        loraName: 'loras',
    }[key]] || []);

    if (key === 'model') {
        return normalized.length
            ? [{ value: '', label: '-- Chọn model --' }, ...normalized]
            : empty;
    }
    if (key === 'vae' || key === 'clip') {
        return [{ value: '', label: 'Mặc định' }, ...normalized];
    }
    if (key === 'clipType') {
        return normalized.length
            ? [{ value: '', label: 'Tự động' }, ...normalized]
            : [{ value: '', label: 'Tự động' }];
    }
    return normalized.length ? normalized : empty;
}

export function getWorkflowBuilderConnectionNotice(status, capabilities) {
    return status === 'ready' && Boolean(capabilities)
        ? null
        : 'Kết nối ComfyUI trước để nạp danh sách model, LoRA và bộ lấy mẫu.';
}

export function getWorkflowBuilderModelType(catalog, modelName) {
    const name = String(modelName || '');
    if (!name) return 'unknown';
    if (catalogValues(catalog?.checkpoints).has(name)) return 'checkpoint';
    if (catalogValues(catalog?.ggufs).has(name)) return 'gguf';
    if (catalogValues(catalog?.unets).has(name)) return 'unet';

    const option = normalizeCatalogOptions(catalog?.models || []).find(item => item.value === name);
    const label = String(option?.label || '').toLowerCase();
    if (label.startsWith('gguf:')) return 'gguf';
    if (label.startsWith('unet:')) return 'unet';
    return 'checkpoint';
}

export function inferWorkflowBuilderClipType(modelName) {
    const name = String(modelName || '').toLowerCase();
    if (name.includes('krea')) return 'krea2';
    if (name.includes('anima') || name.includes('qwen')) return 'qwen_image';
    return 'stable_diffusion';
}

export function validateWorkflowBuilderState(state, catalog) {
    const errors = [];
    const model = state?.loadModel?.model || '';
    const modelType = getWorkflowBuilderModelType(catalog, model);
    if (!model) errors.push('Hãy chọn model trước khi lưu quy trình.');
    if (model && modelType === 'unknown') errors.push('Không xác định được loại model đã chọn.');
    if ((modelType === 'unet' || modelType === 'gguf') && !state.loadModel.clip) {
        errors.push('Quy trình UNet cần chọn CLIP.');
    }
    if ((modelType === 'unet' || modelType === 'gguf') && !state.loadModel.vae) {
        errors.push('Quy trình UNet cần chọn VAE.');
    }
    state?.loras?.forEach((lora, index) => {
        if (!lora.loraName) errors.push(`LoRA ${index + 1} chưa được chọn.`);
    });
    return errors;
}

export function buildWorkflowFromBuilderState(state, catalog) {
    const errors = validateWorkflowBuilderState(state, catalog);
    if (errors.length) throw new Error(errors.join(' '));

    const wf = {};
    let id = 1;
    const addNode = (type, inputs = {}, title = type) => {
        const nodeId = String(id++);
        wf[nodeId] = { inputs: { ...inputs }, class_type: type, _meta: { title } };
        return nodeId;
    };

    const modelType = getWorkflowBuilderModelType(catalog, state.loadModel.model);
    let modelId;
    let clipId;
    let clipSlot = 0;
    let vaeId;
    let vaeSlot = 0;

    if (modelType === 'checkpoint') {
        modelId = addNode('CheckpointLoaderSimple', { ckpt_name: state.loadModel.model }, 'Load Checkpoint');
        clipId = modelId;
        clipSlot = 1;
        vaeId = modelId;
        vaeSlot = 2;
    } else {
        const loader = modelType === 'gguf' ? 'UnetLoaderGGUF' : 'UNETLoader';
        const inputs = modelType === 'gguf'
            ? { unet_name: state.loadModel.model }
            : { unet_name: state.loadModel.model, weight_dtype: 'default' };
        modelId = addNode(loader, inputs, 'Load UNet');
    }

    if (modelType !== 'checkpoint' || state.loadModel.clip) {
        clipId = addNode('CLIPLoader', {
            clip_name: state.loadModel.clip,
            type: state.loadModel.clipType || inferWorkflowBuilderClipType(state.loadModel.model),
            device: 'default',
        }, 'Load CLIP');
        clipSlot = 0;
    }
    if (modelType !== 'checkpoint' || state.loadModel.vae) {
        vaeId = addNode('VAELoader', { vae_name: state.loadModel.vae }, 'Load VAE');
        vaeSlot = 0;
    }

    for (const lora of state.loras || []) {
        if (modelType === 'checkpoint') {
            const loraId = addNode('LoraLoader', {
                model: [modelId, 0],
                clip: [clipId, clipSlot],
                lora_name: lora.loraName,
                strength_model: Number(lora.strength ?? 1),
                strength_clip: Number(lora.strength ?? 1),
            }, 'Load LoRA');
            modelId = loraId;
            clipId = loraId;
            clipSlot = 1;
        } else {
            modelId = addNode('LoraLoaderModelOnly', {
                model: [modelId, 0],
                lora_name: lora.loraName,
                strength_model: Number(lora.strength ?? 1),
            }, 'Load LoRA');
        }
    }

    const positiveId = addNode('CLIPTextEncode', { text: '%prompt%', clip: [clipId, clipSlot] }, 'Positive Prompt');
    const negativeId = state.loadModel.negativeMode === 'zero'
        ? addNode('ConditioningZeroOut', { conditioning: [positiveId, 0] }, 'Negative Conditioning Zero Out')
        : addNode('CLIPTextEncode', { text: '%negative%', clip: [clipId, clipSlot] }, 'Negative Prompt');
    let latentId = addNode('EmptyLatentImage', { width: '%width%', height: '%height%', batch_size: '%batch_size%' }, 'Empty Latent');

    latentId = addNode('KSampler', {
        seed: '%seed%',
        steps: state.ksampler.steps || 8,
        cfg: 4.5,
        sampler_name: state.ksampler.sampler || 'euler',
        scheduler: state.ksampler.scheduler || 'simple',
        denoise: 1,
        model: [modelId, 0],
        positive: [positiveId, 0],
        negative: [negativeId, 0],
        latent_image: [latentId, 0],
    }, 'KSampler');

    if (state.upscale.enabled && state.upscale.upscaler === 'Latent Upscale') {
        latentId = addNode('LatentUpscaleBy', {
            samples: [latentId, 0],
            upscale_method: 'bislerp',
            scale_by: 1.2,
        }, 'Latent Upscale');
    }

    if (state.ksampler2.enabled) {
        latentId = addNode('KSampler', {
            seed: '%seed%',
            steps: state.ksampler2.steps || 20,
            cfg: 4.5,
            sampler_name: state.ksampler2.sampler || state.ksampler.sampler || 'euler',
            scheduler: state.ksampler2.scheduler || state.ksampler.scheduler || 'simple',
            denoise: 0.5,
            model: [modelId, 0],
            positive: [positiveId, 0],
            negative: [negativeId, 0],
            latent_image: [latentId, 0],
        }, 'KSampler 2');
    }

    const decodedId = addNode('VAEDecode', { samples: [latentId, 0], vae: [vaeId, vaeSlot] }, 'VAE Decode');
    let imageId = decodedId;

    if (state.faceDetail.enabled) {
        const detectorId = addNode('UltralyticsDetectorProvider', { model_name: 'bbox/face_yolov8m.pt' }, 'Face Detector');
        imageId = addNode('FaceDetailer', {
            image: [imageId, 0], model: [modelId, 0], clip: [clipId, clipSlot], vae: [vaeId, vaeSlot],
            guide_size: 512, guide_size_for: true, max_size: 1024, seed: '%seed%',
            steps: state.faceDetail.steps || 3, cfg: 4.5,
            sampler_name: state.ksampler.sampler || 'euler', scheduler: state.ksampler.scheduler || 'simple',
            positive: [positiveId, 0], negative: [negativeId, 0], denoise: Number(state.faceDetail.denoise ?? 0.18),
            feather: 5, noise_mask: true, force_inpaint: true,
            bbox_threshold: Number(state.faceDetail.bboxThreshold ?? 0.5), bbox_dilation: 10, bbox_crop_factor: 3,
            sam_detection_hint: 'center-1', sam_dilation: 0, sam_threshold: 0.93,
            sam_bbox_expansion: 0, sam_mask_hint_threshold: 0.7, sam_mask_hint_use_negative: 'False',
            drop_size: 10, bbox_detector: [detectorId, 0], wildcard: '', cycle: 1,
        }, 'Face Detailer');
    }

    if (state.upscale.enabled && state.upscale.upscaler === 'Pixel Upscale') {
        imageId = addNode('ImageScaleBy', { image: [imageId, 0], upscale_method: 'lanczos', scale_by: 2 }, 'Pixel Upscale');
    }

    addNode('SaveImage', { filename_prefix: 'IH46', images: [imageId, 0] }, 'Save Image');
    return wf;
}

export function createWorkflowBuilder({ catalog, getState, getProfile, onStateChange, onSave, validateName }) {
    let currentCatalog = { models: [], checkpoints: [], unets: [], ggufs: [], vaes: [], clips: [], clipTypes: [], samplers: [], schedulers: [], loras: [], nodeDefinitions: {}, ...(catalog || {}) };
    const initialProfile = typeof getProfile === 'function' ? getProfile() : null;
    let sourceWorkflow = initialProfile?.workflow ? cloneWorkflow(initialProfile.workflow) : null;
    const extracted = sourceWorkflow
        ? extractWorkflowConfiguration(sourceWorkflow, typeof getState === 'function' ? getState() : {})
        : { generation: typeof getState === 'function' ? getState() : {}, loras: [] };
    const builderState = copyState(extracted.generation);
    builderState.loras = extracted.loras.map(lora => ({
        nodeId: lora.nodeId,
        loraName: lora.name,
        strength: lora.modelStrength,
        clipStrength: lora.clipStrength,
    }));
    let workflowName = String(initialProfile?.name || '');
    let workflowDescription = String(initialProfile?.description || '');
    if (!builderState.loadModel.clipType && builderState.loadModel.model) {
        builderState.loadModel.clipType = inferWorkflowBuilderClipType(builderState.loadModel.model);
    }

    const builderEl = el('div', { className: 'ih46-wf-builder', 'data-ih46': 'true' });
    const validationEl = el('div', { className: 'ih46-wf-validation', 'aria-live': 'polite' });

    const notifyChange = () => { if (onStateChange) onStateChange(builderState); };
    const getCatalogOptions = key => createWorkflowBuilderCatalogOptions(currentCatalog, key);
    const buildCurrentWorkflow = () => {
        if (!sourceWorkflow) return buildWorkflowFromBuilderState(builderState, currentCatalog);
        let workflow = updateWorkflowConfiguration(sourceWorkflow, {
            model: builderState.loadModel.model,
            clip: builderState.loadModel.clip,
            clipType: builderState.loadModel.clipType,
            vae: builderState.loadModel.vae,
            steps: builderState.ksampler.steps,
            sampler: builderState.ksampler.sampler,
            scheduler: builderState.ksampler.scheduler,
        });
        for (const lora of builderState.loras) {
            if (!lora.nodeId) continue;
            workflow = updateWorkflowLora(workflow, lora.nodeId, {
                name: lora.loraName,
                modelStrength: lora.strength,
                clipStrength: lora.clipStrength,
            });
        }
        return workflow;
    };

    const renderValidation = errors => {
        clearChildren(validationEl);
        if (errors.length) validationEl.appendChild(banner(errors.join(' '), 'error', 'fa-triangle-exclamation'));
    };

    const renderNodeRow = (nodeKey, nodeDef, state, render) => {
        const row = el('div', {
            className: 'ih46-wf-node-row' + (state.enabled ? ' enabled' : '') + (nodeDef.required ? ' required' : ''),
        });
        const cb = el('input', { type: 'checkbox', checked: state.enabled, 'aria-label': nodeDef.label });
        if (nodeDef.required) { cb.checked = true; cb.disabled = true; cb.title = 'Bước bắt buộc'; }
        cb.addEventListener('change', () => {
            state.enabled = nodeDef.required ? true : cb.checked;
            notifyChange();
            render();
        });
        row.appendChild(cb);
        row.appendChild(el(
            'div',
            { className: 'ih46-wf-node-heading' },
            el('span', { className: 'ih46-wf-node-label' }, nodeDef.label),
            el('span', { className: 'ih46-wf-node-description' }, nodeDef.description || ''),
        ));

        if (state.enabled || nodeDef.required) {
            const paramsEl = el('div', { className: 'ih46-wf-node-params' });
            nodeDef.params.forEach(param => {
                const wrap = el('div', { className: 'ih46-wf-param' });
                wrap.appendChild(el('span', { className: 'ih46-wf-param-label' }, param.label));
                if (param.type === 'select') {
                    const opts = param.options || getCatalogOptions(param.key);
                    wrap.appendChild(select(opts, String(state[param.key] ?? param.default ?? ''), value => {
                        state[param.key] = value;
                        if (param.key === 'model') {
                            state.clipType = inferWorkflowBuilderClipType(value);
                            state.negativeMode = state.clipType === 'krea2' ? 'zero' : 'encode';
                            const clipTypeSelect = builderEl.querySelector('select[aria-label="CLIP Type"]');
                            if (clipTypeSelect) clipTypeSelect.value = state.clipType;
                            const negativeModeSelect = builderEl.querySelector('select[aria-label="Negative Prompt"]');
                            if (negativeModeSelect) negativeModeSelect.value = state.negativeMode;
                        }
                        notifyChange();
                    }, { 'aria-label': param.label }));
                } else {
                    wrap.appendChild(input('number', state[param.key] ?? param.default, value => {
                        state[param.key] = param.step ? parseFloat(value) : parseInt(value);
                        notifyChange();
                    }, { min: param.min, max: param.max, step: param.step || 1, 'aria-label': `${nodeDef.label} ${param.label}` }));
                }
                paramsEl.appendChild(wrap);
            });
            row.appendChild(paramsEl);
        }
        return row;
    };

    const renderLoRASection = render => {
        const section = el('div', { className: 'ih46-wf-lora-section' });
        builderState.loras.forEach((lora, index) => {
            const row = el('div', { className: 'ih46-wf-node-row enabled' });
            const enabled = el('input', { type: 'checkbox', checked: true, disabled: true, title: 'LoRA đang bật', 'aria-label': `LoRA ${index + 1}` });
            row.appendChild(enabled);
            row.appendChild(el('span', { className: 'ih46-wf-node-label' }, 'LoRA ' + (index + 1)));
            const paramsEl = el('div', { className: 'ih46-wf-node-params' });
            const nameWrap = el('div', { className: 'ih46-wf-param' });
            nameWrap.appendChild(el('span', { className: 'ih46-wf-param-label' }, 'LoRA'));
            nameWrap.appendChild(select(getCatalogOptions('loraName'), String(lora.loraName || ''), value => { lora.loraName = value; notifyChange(); }, { 'aria-label': `LoRA ${index + 1}` }));
            paramsEl.appendChild(nameWrap);
            const strengthWrap = el('div', { className: 'ih46-wf-param' });
            strengthWrap.appendChild(el('span', { className: 'ih46-wf-param-label' }, 'Độ mạnh'));
            strengthWrap.appendChild(input('number', lora.strength ?? 1, value => { lora.strength = parseFloat(value); notifyChange(); }, { min: -2, max: 2, step: 0.1, 'aria-label': `Độ mạnh LoRA ${index + 1}` }));
            paramsEl.appendChild(strengthWrap);
            paramsEl.appendChild(button('Xóa', () => { builderState.loras.splice(index, 1); notifyChange(); render(); }, 'danger', { className: 'ih46-wf-remove-lora' }));
            row.appendChild(paramsEl);
            section.appendChild(row);
        });
        const addRow = el('div', { className: 'ih46-wf-node-row' });
        addRow.appendChild(button('Thêm LoRA', () => { builderState.loras.push({ loraName: '', strength: 1 }); notifyChange(); render(); }, 'secondary', { className: 'ih46-wf-add-lora', icon: 'fa-plus' }));
        section.appendChild(addRow);
        return section;
    };

    const renderFullNodeInputs = render => {
        if (!sourceWorkflow) return null;
        const wrapper = el('div', { className: 'ih46-wf-full-node-list' });
        for (const node of listWorkflowNodeInputs(sourceWorkflow)) {
            const fields = el('div', { className: 'ih46-wf-node-params' });
            const definition = currentCatalog.nodeDefinitions?.[node.classType] || null;
            const required = definition?.input?.required || {};
            const optional = definition?.input?.optional || {};
            const currentInputs = new Map(node.inputs.map(item => [item.name, item]));
            const inputNames = [...new Set([
                ...Object.keys(required),
                ...Object.keys(optional),
                ...currentInputs.keys(),
            ])];
            if (definition?.description) {
                fields.appendChild(el('p', { className: 'ih46-text-muted' }, definition.description));
            }
            for (const name of inputNames) {
                const spec = required[name] || optional[name] || null;
                const item = currentInputs.get(name) || {
                    name,
                    value: getNodeInputDefault(spec),
                    linked: false,
                };
                const group = el('label', { className: 'ih46-wf-param' });
                const sourceLabel = required[name]
                    ? 'bắt buộc'
                    : optional[name] ? 'tùy chọn' : 'đang có trong JSON';
                group.appendChild(el(
                    'span',
                    { className: 'ih46-wf-param-label' },
                    `${item.name} · ${sourceLabel}${describeNodeInputSpec(spec)}`,
                ));
                if (item.linked) {
                    group.appendChild(input('text', `${item.value[0]} → cổng ${item.value[1]}`, null, {
                        disabled: true,
                        title: 'Đây là liên kết giữa các nút.',
                    }));
                } else {
                    group.appendChild(createNodeInputControl(item.value, spec, nextValue => {
                        const currentNode = sourceWorkflow?.[node.nodeId];
                        if (!currentNode?.inputs) return;
                        currentNode.inputs[item.name] = parseBuilderInput(nextValue, item.value, spec);
                        notifyChange();
                    }));
                }
                fields.appendChild(group);
            }
            wrapper.appendChild(el(
                'details',
                { className: 'ih46-wf-generic-node' },
                el(
                    'summary',
                    null,
                    `${definition?.displayName || node.title} · ${node.classType} · nút ${node.nodeId}`,
                ),
                fields,
            ));
        }
        return el(
            'details',
            { className: 'ih46-wf-all-nodes' },
            el('summary', null, 'Đầy đủ đầu vào của tất cả nút'),
            el('p', { className: 'ih46-text-muted' }, 'Các liên kết được khóa để tránh làm hỏng sơ đồ. Mọi nút chưa hỗ trợ vẫn được giữ nguyên.'),
            wrapper,
        );
    };

    const applyPreset = (preset, render) => {
        builderState.loadModel.enabled = true;
        builderState.loadModel.negativeMode = preset.negativeMode || 'encode';
        builderState.ksampler.enabled = true;
        builderState.ksampler2.enabled = Boolean(preset.nodes.ksampler2);
        builderState.upscale.enabled = Boolean(preset.nodes.upscale);
        builderState.upscale.upscaler = 'Latent Upscale';
        builderState.faceDetail.enabled = Boolean(preset.nodes.faceDetail);
        builderState.loras = [];
        builderState.ksampler2.steps = 20;
        builderState.faceDetail.bboxThreshold = 0.5;
        builderState.faceDetail.denoise = 0.18;
        builderState.faceDetail.steps = 3;
        notifyChange();
        render();
    };

    const render = () => {
        const scrollHost = builderEl.closest?.('.ih46-main');
        const previousScrollTop = scrollHost?.scrollTop;
        clearChildren(builderEl);
        builderEl.appendChild(el(
            'div',
            { className: 'ih46-builder-intro' },
            el('p', { className: 'ih46-eyebrow' }, initialProfile ? 'ĐANG CHỈNH QUY TRÌNH' : 'QUY TRÌNH MỚI'),
            el('h3', null, initialProfile ? initialProfile.name : 'Tạo quy trình theo từng bước'),
            el('p', null, 'Phần thường dùng được mở sẵn. Đầu vào kỹ thuật của từng nút nằm ở cuối trang.'),
        ));
        const identity = el('div', { className: 'ih46-wf-identity' });
        const workflowNameInput = input('text', workflowName, value => { workflowName = value; notifyChange(); }, {
            placeholder: 'Nhập tên quy trình',
        });
        identity.appendChild(el('label', { className: 'ih46-wf-param' },
            el('span', { className: 'ih46-wf-param-label' }, 'Tên quy trình'),
            workflowNameInput,
        ));
        const description = el('textarea', {
            className: 'ih46-input ih46-textarea',
            rows: 2,
            placeholder: 'Mô tả ngắn',
        });
        description.value = workflowDescription;
        description.addEventListener('input', () => {
            workflowDescription = description.value;
            notifyChange();
        });
        identity.appendChild(el('label', { className: 'ih46-wf-param' },
            el('span', { className: 'ih46-wf-param-label' }, 'Mô tả'),
            description,
        ));
        builderEl.appendChild(identity);
        builderEl.appendChild(el(
            'div',
            { className: 'ih46-builder-section-heading' },
            el('span', { className: 'ih46-builder-section-number' }, '1'),
            el('div', null,
                el('strong', null, 'Chọn mẫu khởi đầu'),
                el('span', null, 'Mẫu chỉ thay đổi các bước chính; bạn vẫn có thể chỉnh từng mục bên dưới.'),
            ),
        ));
        const presetRow = el('div', { className: 'ih46-wf-presets' });
        PRESETS.forEach(preset => {
            presetRow.appendChild(button(preset.name, () => applyPreset(preset, render), 'secondary', {
                title: preset.description,
                className: 'ih46-wf-preset-btn',
            }));
        });
        builderEl.appendChild(presetRow);

        builderEl.appendChild(el(
            'div',
            { className: 'ih46-builder-section-heading' },
            el('span', { className: 'ih46-builder-section-number' }, '2'),
            el('div', null,
                el('strong', null, 'Thiết lập các bước tạo ảnh'),
                el('span', null, 'Bật bước cần dùng rồi chọn thông số.'),
            ),
        ));
        const nodesEl = el('div', { className: 'ih46-wf-nodes' });
        nodesEl.appendChild(renderNodeRow('loadModel', NODE_TYPES.loadModel, builderState.loadModel, render));
        nodesEl.appendChild(renderLoRASection(render));
        nodesEl.appendChild(renderNodeRow('ksampler', NODE_TYPES.ksampler, builderState.ksampler, render));
        nodesEl.appendChild(renderNodeRow('ksampler2', { ...NODE_TYPES.ksampler, label: 'Lấy mẫu lần hai', description: 'Tùy chọn cho quy trình hai lượt.', required: false }, builderState.ksampler2, render));
        nodesEl.appendChild(renderNodeRow('upscale', NODE_TYPES.upscale, builderState.upscale, render));
        nodesEl.appendChild(renderNodeRow('faceDetail', NODE_TYPES.faceDetail, builderState.faceDetail, render));
        builderEl.appendChild(nodesEl);
        const fullInputs = renderFullNodeInputs(render);
        if (fullInputs) builderEl.appendChild(fullInputs);

        const saveRow = el('div', { className: 'ih46-wf-save-row' });
        const save = mode => {
            const errors = validateWorkflowBuilderState(builderState, currentCatalog);
            if (!workflowName.trim()) errors.unshift('Hãy nhập tên quy trình.');
            if (
                mode === 'copy'
                && initialProfile
                && workflowName.trim().toLocaleLowerCase()
                    === String(initialProfile.name || '').trim().toLocaleLowerCase()
            ) {
                errors.unshift('Hãy nhập tên mới cho bản sao quy trình.');
            }
            const nameError = typeof validateName === 'function'
                ? validateName(workflowName.trim(), mode, initialProfile?.id || null)
                : '';
            if (nameError) errors.unshift(nameError);
            renderValidation(errors);
            if (errors.length) {
                workflowNameInput.focus();
                workflowNameInput.select();
                return;
            }
            if (onSave) onSave({
                workflow: buildCurrentWorkflow(),
                name: workflowName.trim(),
                description: workflowDescription.trim(),
                mode,
                sourceProfileId: initialProfile?.id || null,
            });
        };
        if (initialProfile) {
            saveRow.appendChild(button('Lưu thay đổi', () => save('overwrite'), 'primary', { className: 'ih46-wf-save-btn' }));
            saveRow.appendChild(button('Lưu thành bản mới', () => save('copy'), 'secondary'));
        } else {
            saveRow.appendChild(button('Lưu quy trình mới', () => save('new'), 'primary', { className: 'ih46-wf-save-btn' }));
        }
        saveRow.appendChild(validationEl);
        builderEl.appendChild(saveRow);

        if (scrollHost && Number.isFinite(previousScrollTop)) {
            const restoreScroll = () => {
                if (builderEl.isConnected) scrollHost.scrollTop = previousScrollTop;
            };
            restoreScroll();
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreScroll);
        }
    };

    render();

    return {
        element: builderEl,
        refresh: render,
        getState: () => builderState,
        updateCatalog: nextCatalog => { currentCatalog = { ...currentCatalog, ...nextCatalog }; render(); },
        buildJSON: buildCurrentWorkflow,
    };
}

function parseBuilderInput(value, previous, spec = null) {
    const type = Array.isArray(spec) ? spec[0] : null;
    if (typeof previous === 'number' || type === 'INT' || type === 'FLOAT') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : previous;
    }
    if (typeof previous === 'boolean' || type === 'BOOLEAN') return value === true || value === 'true';
    if (previous && typeof previous === 'object' && !isWorkflowLink(previous)) {
        try {
            return JSON.parse(value);
        } catch {
            return previous;
        }
    }
    return value;
}

function createNodeInputControl(value, spec, onChange) {
    const type = Array.isArray(spec) ? spec[0] : null;
    const options = Array.isArray(spec) && spec[1] && typeof spec[1] === 'object' ? spec[1] : {};
    if (Array.isArray(type)) {
        const values = type.map(item => ({ value: String(item), label: String(item) }));
        return select(values, String(value ?? ''), onChange);
    }
    if (type === 'BOOLEAN' || typeof value === 'boolean') {
        return select([
            { value: 'true', label: 'Bật' },
            { value: 'false', label: 'Tắt' },
        ], String(Boolean(value)), onChange);
    }
    if (type === 'INT' || type === 'FLOAT' || typeof value === 'number') {
        return input('number', value ?? options.default ?? 0, onChange, {
            min: Number.isFinite(options.min) ? options.min : undefined,
            max: Number.isFinite(options.max) ? options.max : undefined,
            step: Number.isFinite(options.step) ? options.step : type === 'INT' ? 1 : 0.01,
        });
    }
    const textValue = value && typeof value === 'object'
        ? JSON.stringify(value)
        : String(value ?? '');
    return input('text', textValue, onChange);
}

function getNodeInputDefault(spec) {
    if (!Array.isArray(spec)) return '';
    const type = spec[0];
    const options = spec[1] && typeof spec[1] === 'object' ? spec[1] : {};
    if (Object.prototype.hasOwnProperty.call(options, 'default')) return options.default;
    if (Array.isArray(type)) return type[0] ?? '';
    if (type === 'BOOLEAN') return false;
    if (type === 'INT' || type === 'FLOAT') return 0;
    return '';
}

function describeNodeInputSpec(spec) {
    if (!Array.isArray(spec)) return '';
    const type = spec[0];
    const options = spec[1] && typeof spec[1] === 'object' ? spec[1] : {};
    const labels = [Array.isArray(type) ? 'danh sách' : String(type || '').toLocaleLowerCase()];
    if (Number.isFinite(options.min)) labels.push(`nhỏ nhất ${options.min}`);
    if (Number.isFinite(options.max)) labels.push(`lớn nhất ${options.max}`);
    if (Number.isFinite(options.step)) labels.push(`bước ${options.step}`);
    if (Object.prototype.hasOwnProperty.call(options, 'default')) labels.push(`mặc định ${options.default}`);
    return labels.filter(Boolean).length ? ` · ${labels.filter(Boolean).join(', ')}` : '';
}
