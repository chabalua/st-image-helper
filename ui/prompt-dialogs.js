function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export async function showStChatu8PromptRequestDialog(defaults = {}) {
    const { Popup, POPUP_RESULT, POPUP_TYPE } = await import('../../../../popup.js');
    const root = element('div', 'ih46-prompt-preview ih46-runtime-prompt-dialog');
    root.append(
        element('h3', '', 'Yêu cầu tạo prompt ảnh'),
        element(
            'p',
            'ih46-text-muted',
            'Các giá trị này chỉ áp dụng cho lần chạy hiện tại và được lưu làm mặc định cho lần sau.',
        ),
    );

    const countInput = document.createElement('input');
    countInput.type = 'number';
    countInput.min = '1';
    countInput.max = '8';
    countInput.step = '1';
    countInput.value = String(normalizeImageCount(defaults.targetImageCount));
    countInput.className = 'text_pole';
    countInput.setAttribute('aria-label', 'Số lượng prompt ảnh');

    const viewpointInput = document.createElement('input');
    viewpointInput.type = 'text';
    viewpointInput.value = String(defaults.viewpointRequirement || '');
    viewpointInput.placeholder = 'Ví dụ: góc thấp, từ phía sau, POV người thứ nhất…';
    viewpointInput.className = 'text_pole';
    viewpointInput.setAttribute('aria-label', 'Góc nhìn mong muốn');

    const additionalInput = document.createElement('textarea');
    additionalInput.rows = 4;
    additionalInput.value = String(defaults.additionalRequirement || '');
    additionalInput.placeholder = 'Ví dụ: ưu tiên nhân vật chính, chọn cao trào cuối đoạn…';
    additionalInput.className = 'text_pole textarea_compact';
    additionalInput.setAttribute('aria-label', 'Yêu cầu phụ');

    root.append(
        runtimeField('Số lượng prompt ảnh', countInput, 'Liên kết với {@getvar::生图数量@}.'),
        runtimeField('Góc nhìn mong muốn', viewpointInput, 'Được thêm vào {{用户需求}} và các biến 视角 nếu preset có dùng.'),
        runtimeField('Yêu cầu phụ', additionalInput, 'Được thêm vào {{用户需求}} của preset.'),
    );
    const validation = element('div', 'ih46-text-error');
    validation.setAttribute('role', 'alert');
    root.appendChild(validation);

    let request = null;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Tạo prompt',
        cancelButton: 'Hủy',
        wide: true,
        allowVerticalScrolling: true,
        onClosing: currentPopup => {
            if (currentPopup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const numericCount = Number(countInput.value);
            if (!Number.isInteger(numericCount) || numericCount < 1 || numericCount > 8) {
                validation.textContent = 'Số lượng prompt ảnh phải là số nguyên từ 1 đến 8.';
                return false;
            }
            validation.textContent = '';
            request = {
                targetImageCount: numericCount,
                viewpointRequirement: viewpointInput.value.trim(),
                additionalRequirement: additionalInput.value.trim(),
            };
            return true;
        },
    });
    const result = await popup.show();
    return result === POPUP_RESULT.AFFIRMATIVE ? request : null;
}

function runtimeField(labelText, control, hintText) {
    const label = element('label', 'ih46-prompt-preview-field');
    label.append(element('span', '', labelText), control);
    if (hintText) label.appendChild(element('small', 'ih46-text-muted', hintText));
    return label;
}

function normalizeImageCount(value) {
    const count = Number(value);
    if (!Number.isFinite(count)) return 1;
    return Math.max(1, Math.min(8, Math.round(count)));
}

export async function showPromptInsertionPreview(options) {
    const { Popup, POPUP_RESULT, POPUP_TYPE } = await import('../../../../popup.js');
    const root = element('div', 'ih46-prompt-preview');
    root.appendChild(element('h3', '', 'Xem trước prompt ảnh'));
    root.appendChild(element(
        'p',
        'ih46-text-muted',
        'Image Helper chỉ bọc thẻ IMG_GEN. Nội dung raw prompt bên trong do Engine Prompt quyết định.',
    ));

    const storyDetails = element('details', 'ih46-prompt-preview-details');
    const storySummary = element('summary', '', 'Chính văn đã đánh số');
    const story = element('pre', 'ih46-prompt-preview-raw', numberParagraphs(options.sourceText));
    storyDetails.append(storySummary, story);
    root.appendChild(storyDetails);

    if (options.compilation?.rawResponse) {
        const rawDetails = element('details', 'ih46-prompt-preview-details');
        rawDetails.append(
            element('summary', '', 'Phản hồi thô từ LLM'),
            element('pre', 'ih46-prompt-preview-raw', options.compilation.rawResponse),
        );
        root.appendChild(rawDetails);
    }

    const warningList = Array.isArray(options.compilation?.warnings)
        ? options.compilation.warnings
        : [];
    if (warningList.length > 0) {
        const warning = element('div', 'ih46-prompt-preview-warning');
        warning.textContent = warningList
            .map(item => item?.message || String(item))
            .join('\n');
        root.appendChild(warning);
    }

    const editors = options.insertions.map((insertion, index) => {
        const card = element('section', 'ih46-prompt-preview-card');
        card.appendChild(element('strong', '', `Ảnh ${index + 1}`));

        const paragraphLabel = element('label', 'ih46-prompt-preview-field');
        paragraphLabel.appendChild(element('span', '', 'Chèn sau đoạn'));
        const paragraphInput = document.createElement('input');
        paragraphInput.type = 'number';
        paragraphInput.min = '1';
        paragraphInput.max = String(options.paragraphCount);
        paragraphInput.value = String(insertion.afterParagraph);
        paragraphInput.className = 'text_pole';
        paragraphLabel.appendChild(paragraphInput);

        const promptLabel = element('label', 'ih46-prompt-preview-field');
        promptLabel.appendChild(element('span', '', 'Raw prompt'));
        const promptInput = document.createElement('textarea');
        promptInput.rows = 8;
        promptInput.className = 'text_pole textarea_compact';
        promptInput.value = String(insertion.prompt || '');
        promptLabel.appendChild(promptInput);

        card.append(paragraphLabel, promptLabel);
        root.appendChild(card);
        return { paragraphInput, promptInput, insertion };
    });

    const validation = element('div', 'ih46-text-error');
    validation.setAttribute('role', 'alert');
    root.appendChild(validation);

    let editedInsertions = null;
    const popup = new Popup(root, POPUP_TYPE.CONFIRM, '', {
        okButton: 'Áp dụng vào phản hồi',
        cancelButton: 'Hủy',
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        onClosing: currentPopup => {
            if (currentPopup.result !== POPUP_RESULT.AFFIRMATIVE) return true;
            const next = [];
            for (const editor of editors) {
                const afterParagraph = Number(editor.paragraphInput.value);
                const prompt = editor.promptInput.value.trim();
                if (
                    !Number.isInteger(afterParagraph)
                    || afterParagraph < 1
                    || afterParagraph > options.paragraphCount
                ) {
                    validation.textContent = `Vị trí chèn phải nằm trong khoảng 1-${options.paragraphCount}.`;
                    return false;
                }
                if (!prompt) {
                    validation.textContent = 'Raw prompt không được để trống.';
                    return false;
                }
                next.push({
                    ...editor.insertion,
                    afterParagraph,
                    prompt,
                });
            }
            validation.textContent = '';
            editedInsertions = next;
            return true;
        },
    });
    const result = await popup.show();
    return result === POPUP_RESULT.AFFIRMATIVE ? editedInsertions : null;
}

export async function showRawPromptEditor(rawPrompt) {
    const { Popup } = await import('../../../../popup.js');
    return Popup.show.input(
        'Sửa raw prompt',
        'Giữ nguyên kiểu prompt bạn muốn; Positive/Negative không bắt buộc.',
        String(rawPrompt || ''),
        {
            rows: 14,
            okButton: 'Lưu',
            cancelButton: 'Hủy',
            wide: true,
        },
    );
}

export async function confirmPromptAction(message, okButton) {
    const { Popup, POPUP_RESULT } = await import('../../../../popup.js');
    const result = await Popup.show.confirm('Image Helper v46', message, {
        okButton,
        cancelButton: 'Hủy',
    });
    return result === POPUP_RESULT.AFFIRMATIVE;
}

function numberParagraphs(source) {
    return String(source || '')
        .split(/\r?\n\s*\r?\n+/)
        .map(paragraph => paragraph.trim())
        .filter(Boolean)
        .map((paragraph, index) => `[P${index + 1}] ${paragraph}`)
        .join('\n\n');
}
