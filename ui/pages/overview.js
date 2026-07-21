import { el, card, badge, icon } from '../dom-helpers.js';
import { getSharedComfyUIConnectionSession } from '../../lib/comfyui-connection-session.js';
import { resolveCharacterKey, getCharacterDisplayName } from '../../lib/character-resolver.js';
import { createComfyUIConnectionStatus } from '../components/comfyui-connection-status.js';

export const OverviewPage = {
    render: async (context) => {
        const title = el('h2', { className: 'ih46-page-title' }, 'Tổng quan');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Trạng thái hiện tại của Image Helper và ComfyUI.');

        const store = context.store;
        const host = context.hostAdapter;
        const connectionSession = context.connectionSession || getSharedComfyUIConnectionSession();
        OverviewPage._disposeConnectionStatus?.();
        const connectionStatus = createComfyUIConnectionStatus({
            session: connectionSession,
            getSettings: () => store.getSettings(),
        });
        OverviewPage._disposeConnectionStatus = connectionStatus.dispose;

        const infoCard = card('Trạng thái kết nối',
            el('div', { className: 'ih46-flex-center ih46-gap-3', style: { marginBottom: '16px' } },
                icon('fa-server', 'fa-solid ih46-text-muted'),
                el('span', null, 'ComfyUI (Local)'),
                connectionStatus.element,
            ),
        );

        const characterKey = resolveCharacterKey(host);
        const characterName = characterKey ? getCharacterDisplayName(host, characterKey) : 'Chưa mở chat nhân vật';

        const charCard = card('Nhân vật hiện tại',
            el('div', { className: 'ih46-flex-center ih46-gap-3' },
                icon('fa-user', 'fa-solid ih46-text-muted'),
                el('span', null, characterName),
                characterKey ? badge('Đã nhận diện', 'connected') : badge('Chưa chọn', 'neutral'),
            ),
        );

        const container = el('div', { className: 'ih46-page' },
            title,
            desc,
            el('div', { className: 'ih46-form-row' }, infoCard, charCard),
        );

        return container;
    },
    unmount: () => {
        OverviewPage._disposeConnectionStatus?.();
        OverviewPage._disposeConnectionStatus = null;
    },
};
