export const WORKFLOW_ZOOM_MIN = 0.25;
export const WORKFLOW_ZOOM_MAX = 2.5;

export function clampWorkflowZoom(value, min = WORKFLOW_ZOOM_MIN, max = WORKFLOW_ZOOM_MAX) {
    const zoom = Number(value);
    if (!Number.isFinite(zoom)) return 1;
    return Math.min(max, Math.max(min, zoom));
}

export function fitWorkflowZoom({
    viewportWidth,
    viewportHeight,
    contentWidth,
    contentHeight,
    padding = 64,
    min = WORKFLOW_ZOOM_MIN,
    max = 1,
}) {
    const availableWidth = Math.max(1, Number(viewportWidth) - padding * 2);
    const availableHeight = Math.max(1, Number(viewportHeight) - padding * 2);
    const width = Math.max(1, Number(contentWidth));
    const height = Math.max(1, Number(contentHeight));
    return clampWorkflowZoom(Math.min(availableWidth / width, availableHeight / height), min, max);
}

export function zoomWorkflowAroundPoint({
    scrollLeft,
    scrollTop,
    anchorX,
    anchorY,
    fromZoom,
    toZoom,
}) {
    const current = clampWorkflowZoom(fromZoom);
    const next = clampWorkflowZoom(toZoom);
    const x = Math.max(0, Number(anchorX) || 0);
    const y = Math.max(0, Number(anchorY) || 0);
    const worldX = (Math.max(0, Number(scrollLeft) || 0) + x) / current;
    const worldY = (Math.max(0, Number(scrollTop) || 0) + y) / current;
    return {
        zoom: next,
        scrollLeft: Math.max(0, worldX * next - x),
        scrollTop: Math.max(0, worldY * next - y),
    };
}
