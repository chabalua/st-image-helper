/**
 * Normalize ComfyUI capability values for the shared select controls.
 * Capability payloads may contain strings or legacy { value, text } objects.
 *
 * @param {Array<string|{value: string, text?: string, label?: string}>} values
 * @returns {Array<{value: string, label: string}>}
 */
export function normalizeCatalogOptions(values) {
    const seen = new Set();
    const options = [];

    for (const item of Array.isArray(values) ? values : []) {
        const rawValue = typeof item === 'object' && item !== null ? item.value : item;
        const value = String(rawValue ?? '').trim();
        if (!value || seen.has(value)) continue;

        seen.add(value);
        const rawLabel = typeof item === 'object' && item !== null
            ? (item.text ?? item.label ?? value)
            : value;
        options.push({ value, label: String(rawLabel) });
    }

    return options;
}

/**
 * Build a select state without discarding a value saved before the current
 * ComfyUI capability snapshot. Catalog-backed choices stay locked until the
 * shared connection session has confirmed the server.
 *
 * @param {Array<string|{value: string, text?: string, label?: string}>} values
 * @param {string} savedValue
 * @param {{connected?: boolean, defaultOption?: {value: string, label: string}, emptyLabel?: string}} [options]
 */
export function createCatalogControlState(values, savedValue, options = {}) {
    const connected = options.connected === true;
    const saved = String(savedValue ?? '');
    const catalogOptions = normalizeCatalogOptions(values);
    const selectOptions = options.defaultOption ? [{ ...options.defaultOption }, ...catalogOptions] : [...catalogOptions];
    const hasSavedValue = selectOptions.some(option => option.value === saved);

    if (saved && !hasSavedValue) {
        selectOptions.unshift({
            value: saved,
            label: `${saved} (${connected ? 'không có trong catalog' : 'đã lưu'})`,
        });
    }

    if (selectOptions.length === 0) {
        selectOptions.push({
            value: '',
            label: options.emptyLabel || (connected ? 'Catalog không có dữ liệu' : 'Kết nối ComfyUI để chọn'),
        });
    }

    return {
        disabled: !connected,
        options: selectOptions,
    };
}
