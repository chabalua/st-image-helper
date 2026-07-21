import { COMFYUI_CONNECTION_STATUS } from '../../lib/comfyui-connection-session.js';
import { badge, banner, button, clearChildren, el } from '../dom-helpers.js';

const PRESENTATION = {
    [COMFYUI_CONNECTION_STATUS.UNKNOWN]: {
        label: 'Chưa kết nối',
        variant: 'neutral',
        button: 'Kết nối ComfyUI',
    },
    [COMFYUI_CONNECTION_STATUS.CONNECTING]: {
        label: 'Đang kết nối…',
        variant: 'warning',
        button: 'Đang kết nối…',
    },
    [COMFYUI_CONNECTION_STATUS.READY]: {
        label: 'Đã kết nối',
        variant: 'connected',
        button: 'Làm mới kết nối',
    },
    [COMFYUI_CONNECTION_STATUS.ERROR]: {
        label: 'Lỗi kết nối',
        variant: 'error',
        button: 'Thử kết nối lại',
    },
};

export function createComfyUIConnectionStatus(options) {
    const { session, getSettings, onSnapshot } = options;
    const statusHost = el('span');
    const errorHost = el('div');
    let connectButton;

    const render = snapshot => {
        const presentation = PRESENTATION[snapshot.status] || PRESENTATION.unknown;
        clearChildren(statusHost);
        statusHost.appendChild(badge(presentation.label, presentation.variant));

        connectButton.disabled = snapshot.status === COMFYUI_CONNECTION_STATUS.CONNECTING;
        connectButton.textContent = presentation.button;
        connectButton.setAttribute('aria-label', presentation.button);

        clearChildren(errorHost);
        if (snapshot.status === COMFYUI_CONNECTION_STATUS.ERROR && snapshot.error) {
            errorHost.appendChild(banner(snapshot.error, 'error', 'fa-circle-xmark'));
        }
        onSnapshot?.(snapshot);
    };

    connectButton = button('Kết nối ComfyUI', () => {
        void session.connect(getSettings());
    }, 'secondary', { icon: 'fa-plug-circle-check' });

    session.syncSettings(getSettings());
    const unsubscribe = session.subscribe(render);

    return {
        element: el('div', { className: 'ih46-connection-status' },
            el('div', { className: 'ih46-flex-center ih46-gap-3' }, connectButton, statusHost),
            errorHost,
        ),
        dispose: unsubscribe,
    };
}
