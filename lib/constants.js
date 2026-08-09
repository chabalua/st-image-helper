/**
 * Image Helper v46 — Constants
 * All namespaced identifiers, defaults, and configuration constants.
 */

/** Extension identity */
export const EXT_NAME = 'image-helper-v46';
export const EXT_VERSION = '46.0.0';
export const EXT_DISPLAY_NAME = 'Image Helper Beta';
export const EXT_SETTINGS_KEY = 'imageHelperV46';
export const EXT_CSS_PREFIX = 'ih46';
export const EXT_DOM_PREFIX = 'ih46';

/** Schema version for settings migration */
export const SCHEMA_VERSION = 46;

/** Additive Character Memory contract version (independent from settings schema). */
export const CHARACTER_MEMORY_VERSION = 1;

/** v45 detection */
export const V45_SETTINGS_KEY = 'Trợ_lý_tạo_ảnh';
export const V45_SCRIPT_NAME = 'Trợ lý tạo ảnh';

/** Inline chat panel */
export const PANEL_ATTR = 'data-ih46-panel';
export const PANEL_CLASS = 'ih46-gen-panel';
export const PANEL_RENDER_KEY_ATTR = 'data-ih46-render-key';

/** Generation states */
export const GEN_STATE = Object.freeze({
    IDLE: 'idle',
    QUEUED: 'queued',
    GENERATING: 'generating',
    DOWNLOADING: 'downloading',
    READY: 'ready',
    ERROR: 'error',
    CANCELLED: 'cancelled',
});

/** LoRA binding strategies */
export const LORA_STRATEGY = Object.freeze({
    EXISTING_SLOT: 'existing-slot',
    AUTO_INSERT: 'auto-insert',
    AUTO: 'auto',
});

/** LoRA trigger types */
export const LORA_TRIGGER = Object.freeze({
    CHARACTER: 'character',
    LINKED_LOREBOOK: 'linked-lorebook',
    LOREBOOK_ENTRY: 'lorebook-entry',
    ALWAYS_ON: 'always-on',
});

/**
 * Semantic LoRA roles used by Character Memory-aware resolution.
 * `unspecified` preserves the behavior of bindings written before CM-01.
 */
export const LORA_ROLE = Object.freeze({
    CHARACTER: 'character',
    STYLE: 'style',
    DETAIL: 'detail',
    UNSPECIFIED: 'unspecified',
});

/** Workflow node class types we know how to handle */
export const KNOWN_NODE_CLASSES = Object.freeze({
    UNET_LOADER: 'UNETLoader',
    CHECKPOINT_LOADER: 'CheckpointLoaderSimple',
    CLIP_LOADER: 'CLIPLoader',
    VAE_LOADER: 'VAELoader',
    LORA_LOADER: 'LoraLoader',
    LORA_LOADER_MODEL_ONLY: 'LoraLoaderModelOnly',
    KSAMPLER: 'KSampler',
    KSAMPLER_ADVANCED: 'KSamplerAdvanced',
    FACE_DETAILER: 'FaceDetailer',
    CLIP_TEXT_ENCODE: 'CLIPTextEncode',
    SAVE_IMAGE: 'SaveImage',
    PREVIEW_IMAGE: 'PreviewImage',
    EMPTY_LATENT: 'EmptyLatentImage',
    VAE_DECODE: 'VAEDecode',
    LATENT_UPSCALE: 'LatentUpscaleBy',
});

/** Placeholder pattern used in v45 workflows */
export const PLACEHOLDER_RE = /^%([a-zA-Z_][a-zA-Z0-9_]*)%$/;

/** ComfyUI defaults */
export const COMFYUI_DEFAULTS = Object.freeze({
    host: '127.0.0.1',
    port: 8188,
    protocol: 'http',
    timeout: 120000,     // 2 minutes
    maxRetries: 2,
    pollInterval: 1000,  // 1 second
});

/** Maximum LoRAs to apply in a single generation */
export const MAX_LORAS_DEFAULT = 5;

/** Maximum image dimensions */
export const MAX_IMAGE_WIDTH = 4096;
export const MAX_IMAGE_HEIGHT = 4096;
export const MAX_IMAGE_SIZE_BYTES = 50 * 1024 * 1024; // 50MB

/** Sidebar navigation sections */
export const NAV_SECTIONS = Object.freeze([
    { id: 'overview', icon: 'fa-grip', label: 'Tổng quan' },
    { id: 'characters-lora', icon: 'fa-users', label: 'Nhân vật & LoRA' },
    { id: 'comfyui-workflow', icon: 'fa-diagram-project', label: 'ComfyUI & Workflow' },
    { id: 'prompt-lorebook', icon: 'fa-book', label: 'Prompt & Lorebook' },
    { id: 'automation', icon: 'fa-bolt', label: 'Tự động hóa' },
    { id: 'advanced', icon: 'fa-gear', label: 'Nâng cao & Chẩn đoán' },
]);

/** Event names (namespaced) */
export const EVENTS = Object.freeze({
    SETTINGS_CHANGED: 'ih46:settings-changed',
    CHARACTER_RESOLVED: 'ih46:character-resolved',
    LORA_RESOLVED: 'ih46:lora-resolved',
    WORKFLOW_LOADED: 'ih46:workflow-loaded',
    GENERATION_START: 'ih46:generation-start',
    GENERATION_PROGRESS: 'ih46:generation-progress',
    GENERATION_COMPLETE: 'ih46:generation-complete',
    GENERATION_ERROR: 'ih46:generation-error',
    GENERATION_RETRY: 'ih46:generation-retry',
    GENERATION_CANCEL: 'ih46:generation-cancel',
    GENERATION_STATE_CHANGED: 'ih46:generation-state-changed',
    GENERATION_QUEUE_CHANGED: 'ih46:generation-queue-changed',
    COMFYUI_CONNECTED: 'ih46:comfyui-connected',
    COMFYUI_DISCONNECTED: 'ih46:comfyui-disconnected',
    PREFLIGHT_RESULT: 'ih46:preflight-result',
    DISPOSE: 'ih46:dispose',
});
