import { el, badge, button, icon } from '../dom-helpers.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { resolveCharacterKey, getCharacterDisplayName } from '../../lib/character-resolver.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';

export const OverviewPage = {
    render: async (context) => {
        const title = el('h2', { className: 'ih46-page-title' }, 'Tổng quan');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Ba bước để bắt đầu tạo ảnh. Trạng thái quan trọng được gom tại một chỗ.');

        const store = context.store;
        const host = context.hostAdapter;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();
        OverviewPage._disposeConnectionStatus?.();
        const connectionStatus = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
        });
        OverviewPage._disposeConnectionStatus = connectionStatus.dispose;

        const characterKey = resolveCharacterKey(host);
        const characterName = characterKey ? getCharacterDisplayName(host, characterKey) : 'Chưa mở chat nhân vật';
        const settings = store.getSettings();
        const activeWorkflow = settings.workflows?.[settings.activeWorkflowId] || null;
        const navigate = (route, pageOptions = {}) => context.shell.router.navigate(route, {
            ...context.shell.getPageContext(),
            ...pageOptions,
        });

        const quickStart = el(
            'section',
            { className: 'ih46-overview-start', 'aria-labelledby': 'ih46-quick-start-title' },
            el('div', { className: 'ih46-overview-start-heading' },
                el('div', null,
                    el('p', { className: 'ih46-eyebrow' }, 'BẮT ĐẦU NHANH'),
                    el('h3', { id: 'ih46-quick-start-title' }, 'Chuẩn bị tạo ảnh'),
                    el('p', null, 'Làm lần lượt từ trái sang phải. Mỗi bước chỉ mở đúng phần bạn cần.'),
                ),
            ),
            el('ol', { className: 'ih46-quick-steps' },
                el('li', { className: 'ih46-quick-step' },
                    el('span', { className: 'ih46-quick-step-number' }, '1'),
                    el('div', { className: 'ih46-quick-step-copy' },
                        el('strong', null, 'Kết nối ComfyUI'),
                        el('span', null, 'Kiểm tra máy chủ và nạp danh sách model.'),
                    ),
                    button('Mở kết nối', () => navigate('comfyui', { initialTab: 'connect' }), 'secondary', { icon: 'fa-plug' }),
                ),
                el('li', { className: 'ih46-quick-step' },
                    el('span', { className: 'ih46-quick-step-number' }, '2'),
                    el('div', { className: 'ih46-quick-step-copy' },
                        el('strong', null, 'Chọn quy trình'),
                        el('span', null, activeWorkflow ? `Đang dùng: ${activeWorkflow.name}` : 'Chưa có quy trình đang dùng.'),
                    ),
                    button('Chọn quy trình', () => navigate('comfyui', { initialTab: 'advanced' }), 'secondary', { icon: 'fa-diagram-project' }),
                ),
                el('li', { className: 'ih46-quick-step' },
                    el('span', { className: 'ih46-quick-step-number' }, '3'),
                    el('div', { className: 'ih46-quick-step-copy' },
                        el('strong', null, 'Kiểm tra nhân vật'),
                        el('span', null, characterKey ? characterName : 'Mở một cuộc chat để nhận diện nhân vật.'),
                    ),
                    button('Mở nhân vật', () => navigate('characters'), 'secondary', { icon: 'fa-user-group' }),
                ),
            ),
        );

        const statusBar = el(
            'section',
            { className: 'ih46-overview-status', 'aria-label': 'Trạng thái hiện tại' },
            el('div', { className: 'ih46-overview-status-item' },
                icon('fa-server', 'fa-solid ih46-overview-status-icon'),
                el('div', null,
                    el('span', { className: 'ih46-overview-status-label' }, 'ComfyUI'),
                    el('strong', null, 'Máy chủ tạo ảnh'),
                ),
                connectionStatus.element,
            ),
            el('div', { className: 'ih46-overview-status-item' },
                icon('fa-user', 'fa-solid ih46-overview-status-icon'),
                el('div', null,
                    el('span', { className: 'ih46-overview-status-label' }, 'Nhân vật hiện tại'),
                    el('strong', null, characterName),
                ),
                characterKey ? badge('Đã nhận diện', 'connected') : badge('Chưa chọn', 'neutral'),
            ),
        );

        const container = el('div', { className: 'ih46-page ih46-page-wide ih46-overview-page' },
            title,
            desc,
            quickStart,
            statusBar,
        );

        return container;
    },
    unmount: () => {
        OverviewPage._disposeConnectionStatus?.();
        OverviewPage._disposeConnectionStatus = null;
    },
};
