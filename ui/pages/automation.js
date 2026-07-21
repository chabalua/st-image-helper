import { el, card, toggle, formGroup, input } from '../dom-helpers.js';

export const AutomationPage = {
    render: async (context) => {
        const { store, shell } = context;
        const settings = store.getSettings();
        const update = patch => {
            store.updateSettings(patch);
            shell.setDirty(true);
        };
        const title = el('h2', { className: 'ih46-page-title' }, 'Tự động hóa');
        const desc = el('p', { className: 'ih46-page-desc' }, 'Các cài đặt tự động tạo ảnh.');

        const autoGen = toggle(settings.automation.enabled, value => update({ automation: { enabled: value } }), 'Tự động tạo ảnh từ thẻ [IMG_GEN]');
        const streamGen = toggle(settings.automation.streamingGeneration, value => update({ automation: { streamingGeneration: value } }), 'Tạo ảnh khi AI đang trả lời');
        const debounceInput = input(
            'number',
            settings.automation.streamingDebounceMs ?? 350,
            value => update({ automation: { streamingDebounceMs: Number(value) } }),
            { min: 0, max: 5000, step: 50 },
        );

        const mainCard = card('Hành vi',
            formGroup(null, el('div', null,
                autoGen,
                el('p', { className: 'ih46-text-muted' }, 'Các block hoàn chỉnh được tạo tuần tự từ trên xuống dưới.'),
            )),
            formGroup(null, el('div', null,
                streamGen,
                el('p', { className: 'ih46-text-muted' }, 'Chỉ enqueue khi block đã có end tag hoàn chỉnh; mỗi block chỉ chạy một lần.'),
            )),
            formGroup('Debounce streaming (ms)', debounceInput, {
                hint: 'Độ trễ sau khi phát hiện block hoàn chỉnh. Token văn xuôi phía sau không làm khởi động lại bộ đếm.',
            }),
        );

        const container = el('div', { className: 'ih46-page' }, title, desc, mainCard);
        return container;
    },
    unmount: () => {},
};
