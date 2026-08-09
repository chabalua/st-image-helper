import { button, clearChildren, el, input, select } from './dom-helpers.js';
import {
    addWorkflowNode,
    cloneWorkflow,
    collectWorkflowEdges,
    createWorkflowLayout,
    duplicateWorkflowNode,
    formatWorkflowInputValue,
    isWorkflowLink,
    parseWorkflowInputValue,
    removeWorkflowNode,
    removeWorkflowNodeInput,
    setWorkflowNodeInput,
    setWorkflowNodeProperty,
} from '../lib/workflow-graph.js';
import {
    clampWorkflowZoom,
    fitWorkflowZoom,
    zoomWorkflowAroundPoint,
} from '../lib/workflow-viewport.js';
import { createDialogFocusManager } from './dialog-focus.js';

const NODE_WIDTH = 250;
const NODE_HEIGHT = 108;
const SVG_NS = 'http://www.w3.org/2000/svg';

export const WORKFLOW_EDITOR_ROOT_ATTRIBUTES = Object.freeze({
    className: 'ih46-workflow-editor-overlay',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'ih46-workflow-editor-title',
    'data-ih46': 'true',
});

export function openWorkflowEditor({ profile, onSave }) {
    let workflow = cloneWorkflow(profile?.workflow || {});
    let positions = createWorkflowLayout(workflow, profile?.graphLayout || {});
    let selectedId = Object.keys(workflow)[0] || null;
    let zoom = 1;

    const overlay = el('div', WORKFLOW_EDITOR_ROOT_ATTRIBUTES);
    const workspace = el('div', { className: 'ih46-workflow-editor-workspace' });
    const canvasFrame = el('div', { className: 'ih46-workflow-editor-canvas-frame' });
    const canvas = el('div', { className: 'ih46-workflow-editor-canvas' });
    const surface = el('div', { className: 'ih46-workflow-editor-surface' });
    const stage = el('div', { className: 'ih46-workflow-editor-stage' });
    const edgeSvg = document.createElementNS(SVG_NS, 'svg');
    edgeSvg.classList.add('ih46-workflow-editor-edges');
    const nodeLayer = el('div', { className: 'ih46-workflow-editor-nodes' });
    const inspector = el('aside', { className: 'ih46-workflow-editor-inspector' });
    const stats = el('span', { className: 'ih46-workflow-editor-stats' });
    const rawPanel = el('div', { className: 'ih46-workflow-editor-raw', hidden: true });
    const rawTextarea = el('textarea', { className: 'ih46-workflow-editor-json', spellcheck: 'false' });
    rawTextarea.value = JSON.stringify(workflow, null, 2);
    let dialogFocus = null;

    stage.append(edgeSvg, nodeLayer);
    surface.appendChild(stage);
    canvas.appendChild(surface);
    canvasFrame.appendChild(canvas);
    workspace.append(canvasFrame, inspector);

    const close = () => {
        document.removeEventListener('keydown', onKeyDown);
        overlay.remove();
        dialogFocus?.deactivate();
        dialogFocus = null;
    };

    const onKeyDown = event => {
        if (event.target?.closest?.('input, textarea, select')) return;
        if (event.key === '+' || event.key === '=') setZoom(zoom * 1.2);
        if (event.key === '-') setZoom(zoom / 1.2);
        if (event.key === '0') setZoom(1);
        if (event.key.toLowerCase() === 'f') fitGraph();
    };

    const ensurePositions = () => {
        const auto = createWorkflowLayout(workflow, positions);
        positions = Object.fromEntries(Object.keys(workflow).map(id => [id, auto[id]]));
    };

    const stageSize = () => {
        const values = Object.values(positions);
        return {
            width: Math.max(900, ...values.map(position => position.x + NODE_WIDTH + 80)),
            height: Math.max(620, ...values.map(position => position.y + NODE_HEIGHT + 80)),
        };
    };

    let zoomValue;
    const applyStageTransform = () => {
        const size = stageSize();
        surface.style.width = `${Math.ceil(size.width * zoom)}px`;
        surface.style.height = `${Math.ceil(size.height * zoom)}px`;
        stage.style.transform = `scale(${zoom})`;
        zoomValue.textContent = `${Math.round(zoom * 100)}%`;
        zoomValue.setAttribute('aria-label', `Mức zoom ${Math.round(zoom * 100)}%. Bấm để về 100%.`);
    };

    const setZoom = (value, anchor = {}) => {
        const rect = canvas.getBoundingClientRect();
        const anchorX = Number.isFinite(anchor.x) ? anchor.x : canvas.clientWidth / 2;
        const anchorY = Number.isFinite(anchor.y) ? anchor.y : canvas.clientHeight / 2;
        const viewport = zoomWorkflowAroundPoint({
            scrollLeft: canvas.scrollLeft,
            scrollTop: canvas.scrollTop,
            anchorX,
            anchorY,
            fromZoom: zoom,
            toZoom: clampWorkflowZoom(value),
        });
        zoom = viewport.zoom;
        applyStageTransform();
        requestAnimationFrame(() => {
            canvas.scrollLeft = viewport.scrollLeft;
            canvas.scrollTop = viewport.scrollTop;
        });
        return rect;
    };

    const fitGraph = () => {
        const size = stageSize();
        zoom = fitWorkflowZoom({
            viewportWidth: canvas.clientWidth,
            viewportHeight: canvas.clientHeight,
            contentWidth: size.width,
            contentHeight: size.height,
        });
        applyStageTransform();
        requestAnimationFrame(() => {
            canvas.scrollLeft = 0;
            canvas.scrollTop = 0;
        });
    };

    const renderEdges = () => {
        clearChildren(edgeSvg);
        const size = stageSize();
        edgeSvg.setAttribute('width', String(size.width));
        edgeSvg.setAttribute('height', String(size.height));
        edgeSvg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);

        const defs = document.createElementNS(SVG_NS, 'defs');
        const marker = document.createElementNS(SVG_NS, 'marker');
        marker.setAttribute('id', 'ih46-workflow-arrowhead');
        marker.setAttribute('markerWidth', '8');
        marker.setAttribute('markerHeight', '8');
        marker.setAttribute('refX', '7');
        marker.setAttribute('refY', '4');
        marker.setAttribute('orient', 'auto');
        const arrow = document.createElementNS(SVG_NS, 'path');
        arrow.setAttribute('d', 'M 0 0 L 8 4 L 0 8 z');
        marker.appendChild(arrow);
        defs.appendChild(marker);
        edgeSvg.appendChild(defs);

        for (const edge of collectWorkflowEdges(workflow)) {
            const source = positions[edge.sourceNodeId];
            const target = positions[edge.targetNodeId];
            if (!source || !target) continue;
            const x1 = source.x + NODE_WIDTH;
            const y1 = source.y + NODE_HEIGHT / 2;
            const x2 = target.x;
            const y2 = target.y + NODE_HEIGHT / 2;
            const bend = Math.max(70, Math.abs(x2 - x1) * 0.45);
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('class', 'ih46-workflow-editor-edge');
            path.setAttribute('d', `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`);
            path.setAttribute('marker-end', 'url(#ih46-workflow-arrowhead)');
            edgeSvg.appendChild(path);

            const label = document.createElementNS(SVG_NS, 'text');
            label.setAttribute('class', 'ih46-workflow-editor-edge-label');
            label.setAttribute('x', String((x1 + x2) / 2));
            label.setAttribute('y', String((y1 + y2) / 2 - 7));
            label.textContent = edge.targetInput;
            edgeSvg.appendChild(label);
        }
    };

    const beginDrag = (event, nodeId, nodeElement) => {
        if (event.button !== 0 || event.target.closest('button, input, select, textarea')) return;
        event.preventDefault();
        selectedId = nodeId;
        renderInspector();
        for (const element of nodeLayer.querySelectorAll('.ih46-workflow-editor-node')) {
            element.classList.toggle('is-selected', element.dataset.nodeId === nodeId);
        }
        const origin = { ...positions[nodeId] };
        const startX = event.clientX;
        const startY = event.clientY;
        nodeElement.setPointerCapture?.(event.pointerId);
        const move = moveEvent => {
            positions[nodeId] = {
                x: Math.max(16, origin.x + (moveEvent.clientX - startX) / zoom),
                y: Math.max(16, origin.y + (moveEvent.clientY - startY) / zoom),
            };
            nodeElement.style.left = `${positions[nodeId].x}px`;
            nodeElement.style.top = `${positions[nodeId].y}px`;
            renderEdges();
        };
        const end = () => {
            nodeElement.removeEventListener('pointermove', move);
            nodeElement.removeEventListener('pointerup', end);
            nodeElement.removeEventListener('pointercancel', end);
        };
        nodeElement.addEventListener('pointermove', move);
        nodeElement.addEventListener('pointerup', end);
        nodeElement.addEventListener('pointercancel', end);
    };

    const renderGraph = () => {
        ensurePositions();
        clearChildren(nodeLayer);
        const size = stageSize();
        stage.style.width = `${size.width}px`;
        stage.style.height = `${size.height}px`;
        nodeLayer.style.width = `${size.width}px`;
        nodeLayer.style.height = `${size.height}px`;

        for (const [nodeId, node] of Object.entries(workflow)) {
            const linkedCount = Object.values(node.inputs || {}).filter(value => isWorkflowLink(value, workflow)).length;
            const nodeElement = el('section', {
                className: ['ih46-workflow-editor-node', selectedId === nodeId ? 'is-selected' : ''],
                dataset: { nodeId },
                style: { left: `${positions[nodeId].x}px`, top: `${positions[nodeId].y}px` },
            },
            el('header', { className: 'ih46-workflow-editor-node-header' },
                el('strong', null, node._meta?.title || node.class_type || 'Unknown'),
                el('span', null, `#${nodeId}`),
            ),
            el('div', { className: 'ih46-workflow-editor-node-type' }, node.class_type || 'Unknown'),
            el('div', { className: 'ih46-workflow-editor-node-meta' },
                `${Object.keys(node.inputs || {}).length} input · ${linkedCount} link`,
            ));
            nodeElement.addEventListener('click', () => {
                selectedId = nodeId;
                renderGraph();
                renderInspector();
            });
            nodeElement.addEventListener('pointerdown', event => beginDrag(event, nodeId, nodeElement));
            nodeLayer.appendChild(nodeElement);
        }
        stats.textContent = `${Object.keys(workflow).length} node · ${collectWorkflowEdges(workflow).length} đường nối`;
        renderEdges();
        applyStageTransform();
    };

    const renderInputEditor = (nodeId, inputName, value) => {
        const row = el('div', { className: 'ih46-workflow-editor-input-row' });
        const heading = el('div', { className: 'ih46-workflow-editor-input-heading' },
            el('code', null, inputName),
            button('Xóa', () => {
                workflow = removeWorkflowNodeInput(workflow, nodeId, inputName);
                renderAll();
            }, 'ghost', { small: true, icon: 'fa-xmark' }),
        );
        row.appendChild(heading);

        if (isWorkflowLink(value, workflow)) {
            const sourceOptions = Object.keys(workflow)
                .filter(id => id !== nodeId)
                .map(id => ({ value: id, label: `#${id} · ${workflow[id].class_type || 'Unknown'}` }));
            const sourceSelect = select(sourceOptions, String(value[0]), sourceId => {
                workflow = setWorkflowNodeInput(workflow, nodeId, inputName, [sourceId, Number(value[1]) || 0]);
                renderAll();
            });
            const outputInput = input('number', Number(value[1]) || 0, outputIndex => {
                workflow = setWorkflowNodeInput(workflow, nodeId, inputName, [String(value[0]), Math.max(0, Number(outputIndex) || 0)]);
                renderGraph();
            }, { min: 0, step: 1 });
            row.append(
                el('div', { className: 'ih46-workflow-editor-link-grid' }, sourceSelect, outputInput),
                button('Ngắt đường nối', () => {
                    workflow = setWorkflowNodeInput(workflow, nodeId, inputName, '');
                    renderAll();
                }, 'secondary', { small: true, icon: 'fa-link-slash' }),
            );
        } else {
            const valueEditor = el('textarea', { className: 'ih46-input ih46-workflow-editor-value', rows: 2, spellcheck: 'false' });
            valueEditor.value = formatWorkflowInputValue(value);
            valueEditor.addEventListener('change', () => {
                workflow = setWorkflowNodeInput(workflow, nodeId, inputName, parseWorkflowInputValue(valueEditor.value));
                renderGraph();
            });
            const linkButton = button('Đổi thành đường nối', () => {
                const sourceId = Object.keys(workflow).find(id => id !== nodeId);
                if (!sourceId) return;
                workflow = setWorkflowNodeInput(workflow, nodeId, inputName, [sourceId, 0]);
                renderAll();
            }, 'ghost', { small: true, icon: 'fa-link' });
            row.append(valueEditor, linkButton);
        }
        return row;
    };

    const renderInspector = () => {
        clearChildren(inspector);
        const node = selectedId ? workflow[selectedId] : null;
        inspector.appendChild(el('h3', null, 'Thuộc tính node'));
        if (!node) {
            inspector.appendChild(el('p', { className: 'ih46-text-muted' }, 'Chọn một node trên sơ đồ để chỉnh sửa.'));
            return;
        }

        const classInput = input('text', node.class_type || '', value => {
            workflow = setWorkflowNodeProperty(workflow, selectedId, 'class_type', value);
            renderGraph();
        });
        const titleInput = input('text', node._meta?.title || '', value => {
            workflow = setWorkflowNodeProperty(workflow, selectedId, 'title', value);
            renderGraph();
        });
        inspector.append(
            el('div', { className: 'ih46-workflow-editor-node-id' }, `Node #${selectedId}`),
            el('label', { className: 'ih46-workflow-editor-field' }, el('span', null, 'class_type'), classInput),
            el('label', { className: 'ih46-workflow-editor-field' }, el('span', null, 'Tiêu đề'), titleInput),
            el('div', { className: 'ih46-workflow-editor-inspector-actions' },
                button('Nhân bản', () => {
                    const result = duplicateWorkflowNode(workflow, selectedId);
                    workflow = result.workflow;
                    positions[result.nodeId] = {
                        x: (positions[selectedId]?.x || 40) + 34,
                        y: (positions[selectedId]?.y || 40) + 34,
                    };
                    selectedId = result.nodeId;
                    renderAll();
                }, 'secondary', { small: true, icon: 'fa-clone' }),
                button('Xóa node', () => {
                    if (!window.confirm(`Xóa node #${selectedId} và các đường nối tới node này?`)) return;
                    workflow = removeWorkflowNode(workflow, selectedId);
                    delete positions[selectedId];
                    selectedId = Object.keys(workflow)[0] || null;
                    renderAll();
                }, 'danger', { small: true, icon: 'fa-trash' }),
            ),
            el('h4', { className: 'ih46-workflow-editor-subtitle' }, `Inputs (${Object.keys(node.inputs || {}).length})`),
        );
        for (const [inputName, value] of Object.entries(node.inputs || {})) {
            inspector.appendChild(renderInputEditor(selectedId, inputName, value));
        }

        const newName = input('text', '', null, { placeholder: 'Tên input, ví dụ steps' });
        const newValue = input('text', '', null, { placeholder: 'Giá trị, ví dụ 30 hoặc euler' });
        inspector.appendChild(el('div', { className: 'ih46-workflow-editor-add-input' },
            newName,
            newValue,
            button('Thêm input', () => {
                const name = newName.value.trim();
                if (!name) return;
                workflow = setWorkflowNodeInput(workflow, selectedId, name, parseWorkflowInputValue(newValue.value));
                renderAll();
            }, 'secondary', { small: true, icon: 'fa-plus' }),
        ));
    };

    const renderAll = () => {
        renderGraph();
        renderInspector();
        rawTextarea.value = JSON.stringify(workflow, null, 2);
    };

    const addNodeButton = button('Thêm node', () => {
        const result = addWorkflowNode(workflow);
        workflow = result.workflow;
        positions[result.nodeId] = {
            x: (canvas.scrollLeft + 80) / zoom,
            y: (canvas.scrollTop + 80) / zoom,
        };
        selectedId = result.nodeId;
        renderAll();
    }, 'secondary', { icon: 'fa-plus', small: true });
    const autoLayoutButton = button('Xếp lại', () => {
        positions = createWorkflowLayout(workflow);
        renderAll();
        fitGraph();
    }, 'secondary', { icon: 'fa-wand-magic-sparkles', small: true });
    const rawButton = button('JSON nâng cao', () => {
        rawTextarea.value = JSON.stringify(workflow, null, 2);
        rawPanel.hidden = !rawPanel.hidden;
    }, 'ghost', { icon: 'fa-code', small: true });
    const cancelButton = button('Đóng', close, 'ghost', { icon: 'fa-xmark', small: true });
    let saveButton;
    saveButton = button('Lưu workflow', async () => {
        saveButton.disabled = true;
        try {
            await onSave?.({ workflow: cloneWorkflow(workflow), graphLayout: { ...positions } });
            close();
        } finally {
            saveButton.disabled = false;
        }
    }, 'primary', { icon: 'fa-floppy-disk', small: true });

    const zoomOutButton = button('Thu nhỏ', () => setZoom(zoom / 1.2), 'secondary', {
        icon: 'fa-minus',
        iconOnly: true,
        ariaLabel: 'Thu nhỏ sơ đồ',
    });
    zoomOutButton.title = 'Thu nhỏ (-)';
    zoomValue = button('100%', () => setZoom(1), 'ghost', { ariaLabel: 'Đưa zoom về 100%' });
    zoomValue.classList.add('ih46-workflow-editor-zoom-value');
    zoomValue.title = 'Đưa zoom về 100% (0)';
    const zoomInButton = button('Phóng to', () => setZoom(zoom * 1.2), 'secondary', {
        icon: 'fa-plus',
        iconOnly: true,
        ariaLabel: 'Phóng to sơ đồ',
    });
    zoomInButton.title = 'Phóng to (+)';
    const fitButton = button('Vừa khung', fitGraph, 'secondary', {
        icon: 'fa-expand',
        small: true,
        ariaLabel: 'Đưa toàn bộ sơ đồ vừa khung',
    });
    fitButton.title = 'Vừa toàn bộ sơ đồ trong khung (F)';
    const zoomControls = el('div', { className: 'ih46-workflow-editor-zoom-controls' },
        zoomOutButton,
        zoomValue,
        zoomInButton,
        fitButton,
    );
    canvasFrame.appendChild(zoomControls);

    canvas.addEventListener('wheel', event => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        const rect = canvas.getBoundingClientRect();
        setZoom(zoom * Math.exp(-event.deltaY * 0.0015), {
            x: event.clientX - rect.left,
            y: event.clientY - rect.top,
        });
    }, { passive: false });

    canvas.addEventListener('pointerdown', event => {
        const isMiddleButton = event.button === 1;
        const isBackground = !event.target.closest('.ih46-workflow-editor-node, button, input, select, textarea');
        if (!isMiddleButton && (event.button !== 0 || !isBackground)) return;
        event.preventDefault();
        const origin = { left: canvas.scrollLeft, top: canvas.scrollTop };
        const start = { x: event.clientX, y: event.clientY };
        canvas.classList.add('is-panning');
        canvas.setPointerCapture?.(event.pointerId);
        const move = moveEvent => {
            canvas.scrollLeft = origin.left - (moveEvent.clientX - start.x);
            canvas.scrollTop = origin.top - (moveEvent.clientY - start.y);
        };
        const end = () => {
            canvas.classList.remove('is-panning');
            canvas.removeEventListener('pointermove', move);
            canvas.removeEventListener('pointerup', end);
            canvas.removeEventListener('pointercancel', end);
        };
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerup', end);
        canvas.addEventListener('pointercancel', end);
    });

    const header = el('header', { className: 'ih46-workflow-editor-header' },
        el('div', null,
            el('h2', { id: 'ih46-workflow-editor-title' }, profile?.name || 'Workflow'),
            stats,
        ),
        el('div', { className: 'ih46-workflow-editor-toolbar' },
            addNodeButton,
            autoLayoutButton,
            rawButton,
            cancelButton,
            saveButton,
        ),
    );

    rawPanel.append(
        el('div', { className: 'ih46-workflow-editor-raw-header' },
            el('strong', null, 'Workflow API JSON'),
            button('Áp dụng JSON vào sơ đồ', () => {
                try {
                    const parsed = JSON.parse(rawTextarea.value);
                    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error('Workflow phải là object.');
                    workflow = cloneWorkflow(parsed);
                    positions = createWorkflowLayout(workflow);
                    selectedId = Object.keys(workflow)[0] || null;
                    renderAll();
                } catch (error) {
                    window.alert(`JSON không hợp lệ: ${error.message}`);
                }
            }, 'secondary', { small: true, icon: 'fa-check' }),
        ),
        rawTextarea,
    );

    overlay.append(header, rawPanel, workspace);
    document.body.appendChild(overlay);
    dialogFocus = createDialogFocusManager(overlay, {
        onEscape: close,
        initialFocus: () => cancelButton,
    });
    dialogFocus.activate();
    document.addEventListener('keydown', onKeyDown);
    renderAll();
    return { close, fitGraph, setZoom };
}
