import {
    createCatalogControlState,
    normalizeCatalogOptions,
} from './comfyui-catalog-controls.js';

/**
 * Build the LoRA filename control from the shared ComfyUI capability cache.
 * Existing filenames remain visible even when offline or absent from a newer
 * catalog, while new bindings require a confirmed non-empty live catalog.
 *
 * @param {Array<string|{value: string, text?: string, label?: string}>} catalog
 * @param {string} savedValue
 * @param {string} connectionStatus
 */
export function createLoraCatalogControlState(catalog, savedValue, connectionStatus) {
    const normalizedCatalog = normalizeCatalogOptions(catalog);
    const connected = connectionStatus === 'ready';
    const saved = String(savedValue || '');
    const control = createCatalogControlState(normalizedCatalog, saved, {
        connected,
        defaultOption: { value: '', label: '-- Chọn LoRA --' },
    });

    return {
        ...control,
        connected,
        canAdd: connected && normalizedCatalog.length > 0,
        missingFromCatalog: connected
            && Boolean(saved)
            && !normalizedCatalog.some(option => option.value === saved),
    };
}
