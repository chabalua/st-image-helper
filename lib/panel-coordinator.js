/**
 * Panel Coordinator — Handles inline panel interactions (generate, edit, delete, gallery).
 *
 * Extracted from index.js (lines 770-1094).
 * Uses dependency injection via a `deps` object to avoid coupling to index.js state.
 */

import { GEN_STATE } from './constants.js';
import { getSettings as getStoreSettings } from './store.js';
import {
    captureMessageOwnership,
    requireOwnedMessage,
} from './message-ownership.js';
import {
    getGenerationBindings,
    getGenerationBindingId,
    removeGenerationBindingById,
    upsertGenerationBinding,
} from './chat-image-bindings.js';
import {
    findImgGenBlock,
    removeImgGenBlock,
    replaceImgGenBlockPrompt,
} from './prompt-block-mutations.js';
import {
    clearGenerationImages,
    normalizeGalleryIndex,
    removeGenerationImageAt,
    setGenerationActiveImageIndex,
} from './inline-gallery-state.js';
import { getGenerationImageUrls } from './media-repository.js';

/**
 * Create panel handler functions with injected dependencies.
 *
 * @param {object} deps
 * @param {object} deps.context - SillyTavern context
 * @param {object} deps.mediaRepository - MediaRepository instance
 * @param {Map} deps.galleryStateSaves - Gallery persistence map
 * @param {Function} deps.commitOwnedPromptMessage - from index.js
 * @param {Function} deps.buildPromptExtra - from index.js
 * @param {Function} deps.queueMessageBlocks - from index.js
 * @param {Function} [deps.getSettings] - injectable settings reader for tests/hosts
 * @returns {object} handlers
 */
export function createPanelCoordinator(deps) {
    const {
        context,
        mediaRepository,
        galleryStateSaves,
        commitOwnedPromptMessage,
        buildPromptExtra,
        queueMessageBlocks,
        getSettings: getCurrentSettings = getStoreSettings,
    } = deps;

    function getImgGenTags(settings = getCurrentSettings()) {
        return {
            startTag: settings.automation?.triggerTag || '[IMG_GEN]',
            endTag: settings.automation?.endTag || '[/IMG_GEN]',
        };
    }

    function getPanelBlock({ mesId, bindingId }) {
        const ownership = captureMessageOwnership(context, mesId);
        const generation = getGenerationBindings(ownership.messageRef).find(
            item => getGenerationBindingId(item) === String(bindingId),
        );
        const blockId = generation?.blockId || bindingId;
        const block = findImgGenBlock(
            ownership.sourceText,
            blockId,
            getImgGenTags(),
        );
        if (!block) {
            throw new Error('IMG_GEN block không còn tồn tại trong phản hồi.');
        }
        return { ownership, block, generation };
    }

    function getPanelRawPrompt(target) {
        return getPanelBlock(target).block.content.trim();
    }

    async function handlePanelGenerate(target) {
        try {
            const { ownership, block, generation } = getPanelBlock(target);
            requireOwnedMessage(ownership, context);
            const result = queueMessageBlocks(ownership.mesId, {
                expectedBlockIds: [block.blockId],
                force: true,
                retryOfJobId: generation?.jobId || null,
            });
            if (result.queuedCount === 0) {
                throw new Error('Block này không sẵn sàng tạo ảnh hoặc đang được xử lý.');
            }
            notifyUser('info', 'Đã đưa prompt vào hàng đợi ComfyUI.');
            return result;
        } catch (error) {
            console.error('[ih46] Panel generation request failed:', error);
            notifyUser('error', error?.message || 'Không thể tạo ảnh từ block này.');
            return null;
        }
    }

    async function handlePanelEditPrompt(target) {
        try {
            const { ownership, block } = getPanelBlock(target);
            const { showRawPromptEditor } = await import('../ui/prompt-dialogs.js');
            const edited = await showRawPromptEditor(block.content.trim());
            if (edited === null) return null;
            const mutation = replaceImgGenBlockPrompt(
                ownership.sourceText,
                block.blockId,
                edited,
                getImgGenTags(),
            );
            const message = requireOwnedMessage(ownership, context);
            const existingBindings = getGenerationBindings(message);
            const previousBinding = existingBindings.find(
                item => getGenerationBindingId(item) === block.blockId,
            ) || {};
            const removedMedia = Array.isArray(previousBinding.media)
                ? previousBinding.media.map(media => ({ ...media }))
                : [];
            let bindings = removeGenerationBindingById(existingBindings, block.blockId);
            const nextBinding = {
                ...previousBinding,
                bindingId: mutation.block.blockId,
                blockId: mutation.block.blockId,
                blockIndex: mutation.block.index,
                rawPrompt: mutation.block.content.trim(),
                prompt: mutation.block.prompt,
                state: GEN_STATE.IDLE,
            };
            delete nextBinding.jobId;
            delete nextBinding.images;
            delete nextBinding.media;
            delete nextBinding.error;
            bindings = upsertGenerationBinding(bindings, nextBinding);

            const insertionMap = {
                ...(message.extra?.ih46_insertion_map || {}),
            };
            const insertion = insertionMap[block.blockId];
            delete insertionMap[block.blockId];
            if (insertion) {
                insertionMap[mutation.block.blockId] = {
                    ...insertion,
                    blockId: mutation.block.blockId,
                    blockIndex: mutation.block.index,
                };
            }
            await commitOwnedPromptMessage(
                ownership,
                mutation.text,
                buildPromptExtra(message.extra, bindings, insertionMap),
            );
            await cleanupRemovedMedia(removedMedia);
            notifyUser('success', 'Đã lưu raw prompt. Bấm Tạo ảnh để chạy prompt mới.');
            return mutation;
        } catch (error) {
            console.error('[ih46] Prompt edit failed:', error);
            notifyUser('error', error?.message || 'Không thể sửa prompt.');
            return null;
        }
    }

    async function handlePanelCopyPrompt(target) {
        try {
            const prompt = getPanelRawPrompt(target);
            await copyText(prompt);
            notifyUser('success', 'Đã sao chép raw prompt.');
            return true;
        } catch (error) {
            notifyUser('error', error?.message || 'Không thể sao chép prompt.');
            return false;
        }
    }

    function handlePanelActiveImageChange(target) {
        const key = `${String(target.mesId)}\u0000${String(target.bindingId)}`;
        const previous = galleryStateSaves.get(key) || Promise.resolve();
        const save = previous
            .catch(() => false)
            .then(() => persistPanelActiveImageChange(target));
        galleryStateSaves.set(key, save);
        const cleanup = () => {
            if (galleryStateSaves.get(key) === save) galleryStateSaves.delete(key);
        };
        void save.then(cleanup, cleanup);
        return save;
    }

    async function persistPanelActiveImageChange(target) {
        try {
            const { ownership, block } = getPanelBlock(target);
            const message = requireOwnedMessage(ownership, context);
            const bindings = getGenerationBindings(message);
            const index = bindings.findIndex(
                item => getGenerationBindingId(item) === block.blockId,
            );
            if (index === -1) return false;
            const binding = bindings[index];
            const imageCount = getGenerationImageUrls(binding).length;
            const activeImageIndex = normalizeGalleryIndex(target.activeImageIndex, imageCount);
            if (binding.activeImageIndex === activeImageIndex) return true;

            bindings[index] = setGenerationActiveImageIndex(binding, activeImageIndex);
            await commitOwnedPromptMessage(
                ownership,
                ownership.sourceText,
                buildPromptExtra(
                    message.extra,
                    bindings,
                    message.extra?.ih46_insertion_map || {},
                ),
            );
            return true;
        } catch (error) {
            console.warn('[ih46] Could not persist gallery position:', error.message || error);
            return false;
        }
    }

    async function handlePanelDeleteActiveImage(target) {
        try {
            const { ownership, block } = getPanelBlock(target);
            const message = requireOwnedMessage(ownership, context);
            const bindings = getGenerationBindings(message);
            const index = bindings.findIndex(
                item => getGenerationBindingId(item) === block.blockId,
            );
            if (index === -1) throw new Error('Không tìm thấy binding ảnh của block.');
            const binding = bindings[index];
            const imageCount = getGenerationImageUrls(binding).length;
            if (imageCount === 0) {
                notifyUser('info', 'Block này chưa có ảnh để xóa.');
                return false;
            }
            const imageIndex = normalizeGalleryIndex(target.imageIndex, imageCount);
            const { confirmPromptAction } = await import('../ui/prompt-dialogs.js');
            if (!await confirmPromptAction(
                `Xóa ảnh hiện tại (${imageIndex + 1}/${imageCount}) nhưng giữ nguyên prompt block?`,
                'Xóa ảnh hiện tại',
            )) {
                return false;
            }
            const result = removeGenerationImageAt(binding, imageIndex);
            bindings[index] = result.generation;
            await commitOwnedPromptMessage(
                ownership,
                ownership.sourceText,
                buildPromptExtra(
                    message.extra,
                    bindings,
                    message.extra?.ih46_insertion_map || {},
                ),
            );
            await cleanupRemovedMedia(result.removedMedia);
            notifyUser('success', imageCount === 1
                ? 'Đã xóa ảnh cuối cùng; prompt block vẫn được giữ.'
                : 'Đã xóa ảnh hiện tại; các ảnh còn lại vẫn được giữ.');
            return true;
        } catch (error) {
            console.error('[ih46] Active image deletion failed:', error);
            notifyUser('error', error?.message || 'Không thể xóa ảnh hiện tại.');
            return false;
        }
    }

    async function handlePanelDeleteAllImages(target) {
        try {
            const { ownership, block } = getPanelBlock(target);
            const message = requireOwnedMessage(ownership, context);
            const bindings = getGenerationBindings(message);
            const index = bindings.findIndex(
                item => getGenerationBindingId(item) === block.blockId,
            );
            if (index === -1) throw new Error('Không tìm thấy binding ảnh của block.');
            const binding = bindings[index];
            const imageCount = getGenerationImageUrls(binding).length;
            if (imageCount === 0) {
                notifyUser('info', 'Block này chưa có ảnh để xóa.');
                return false;
            }
            const { confirmPromptAction } = await import('../ui/prompt-dialogs.js');
            if (!await confirmPromptAction(
                `Xóa tất cả ${imageCount} ảnh nhưng giữ nguyên prompt block?`,
                'Xóa tất cả ảnh',
            )) {
                return false;
            }
            const result = clearGenerationImages(binding);
            bindings[index] = result.generation;
            await commitOwnedPromptMessage(
                ownership,
                ownership.sourceText,
                buildPromptExtra(
                    message.extra,
                    bindings,
                    message.extra?.ih46_insertion_map || {},
                ),
            );
            await cleanupRemovedMedia(result.removedMedia);
            notifyUser('success', 'Đã xóa tất cả ảnh; prompt block vẫn được giữ.');
            return true;
        } catch (error) {
            console.error('[ih46] Image gallery deletion failed:', error);
            notifyUser('error', error?.message || 'Không thể xóa tất cả ảnh.');
            return false;
        }
    }

    async function handlePanelDeleteBlock(target) {
        try {
            const { ownership, block } = getPanelBlock(target);
            const { confirmPromptAction } = await import('../ui/prompt-dialogs.js');
            if (!await confirmPromptAction(
                'Xóa IMG_GEN block và ảnh thuộc block này? Chính văn sẽ được giữ nguyên.',
                'Xóa block',
            )) {
                return false;
            }
            const message = requireOwnedMessage(ownership, context);
            const bindings = getGenerationBindings(message);
            const binding = bindings.find(
                item => getGenerationBindingId(item) === block.blockId,
            );
            const removedMedia = Array.isArray(binding?.media)
                ? binding.media.map(media => ({ ...media }))
                : [];
            const mutation = removeImgGenBlock(
                ownership.sourceText,
                block.blockId,
                getImgGenTags(),
            );
            const nextBindings = removeGenerationBindingById(bindings, block.blockId);
            const insertionMap = {
                ...(message.extra?.ih46_insertion_map || {}),
            };
            delete insertionMap[block.blockId];
            await commitOwnedPromptMessage(
                ownership,
                mutation.text,
                buildPromptExtra(message.extra, nextBindings, insertionMap),
            );
            await cleanupRemovedMedia(removedMedia);
            notifyUser('success', 'Đã xóa IMG_GEN block và giữ nguyên chính văn.');
            return true;
        } catch (error) {
            console.error('[ih46] Prompt block deletion failed:', error);
            notifyUser('error', error?.message || 'Không thể xóa IMG_GEN block.');
            return false;
        }
    }

    async function cleanupRemovedMedia(mediaList) {
        if (!mediaRepository || !Array.isArray(mediaList)) return;
        for (const media of mediaList) {
            try {
                await mediaRepository.deleteIfUnreferenced(media, context?.chat || []);
            } catch (error) {
                console.warn('[ih46] Could not delete unreferenced media:', error.message);
            }
        }
    }

    async function copyText(value) {
        if (globalThis.navigator?.clipboard?.writeText) {
            await globalThis.navigator.clipboard.writeText(value);
            return;
        }
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const copied = document.execCommand?.('copy');
        textarea.remove();
        if (!copied) throw new Error('Clipboard API không khả dụng.');
    }

    function notifyUser(type, message) {
        const notifier = globalThis.toastr?.[type];
        if (typeof notifier === 'function') notifier.call(globalThis.toastr, message);
        else console[type === 'error' ? 'error' : 'log'](`[ih46] ${message}`);
    }

    // Return all handlers
    return {
        getPanelRawPrompt,
        handlePanelGenerate,
        handlePanelEditPrompt,
        handlePanelCopyPrompt,
        handlePanelActiveImageChange,
        handlePanelDeleteActiveImage,
        handlePanelDeleteAllImages,
        handlePanelDeleteBlock,
        cleanupRemovedMedia,
        notifyUser,
    };
}
