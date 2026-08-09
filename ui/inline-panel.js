import { el, button, clearChildren, spinner, progressBar } from './dom-helpers.js';
import { GEN_STATE, PANEL_CLASS, PANEL_ATTR, PANEL_RENDER_KEY_ATTR } from '../lib/constants.js';
import { moveGalleryIndex, normalizeGalleryIndex } from '../lib/inline-gallery-state.js';

const LIGHTBOX_ZOOM_MIN = 0.5;
const LIGHTBOX_ZOOM_MAX = 4;
const LIGHTBOX_ZOOM_STEP = 0.25;
const SWIPE_THRESHOLD = 42;

export class InlinePanel {
    constructor(container, options) {
        this.container = container;
        this.options = {
            id: Date.now().toString(),
            initialState: GEN_STATE.IDLE,
            initialCount: 0,
            totalCount: 1,
            initialPercent: 0,
            images: [],
            prompt: '',
            initialExpanded: false,
            initialActiveIndex: 0,
            onGenerate: null,
            onEditPrompt: null,
            onCopyPrompt: null,
            onActiveImageChange: null,
            onDeleteActiveImage: null,
            onDeleteAllImages: null,
            onDeleteBlock: null,
            onRetry: null,
            onCancel: null,
            ...options,
        };
        this.state = this.options.initialState;
        this.images = normalizeImages(this.options.images);
        this.activeIndex = normalizeGalleryIndex(this.options.initialActiveIndex, this.images.length);
        this.count = this.options.initialCount;
        this.totalCount = this.options.totalCount;
        this.percent = normalizePercent(this.options.initialPercent) ?? 0;
        this.progressStage = '';
        this.progressNode = '';
        this.progressNodeType = '';
        this.prompt = String(this.options.prompt || '');
        this.expanded = Boolean(this.options.initialExpanded);
        this.promptExpanded = false;
        this.touchStart = null;
        this.lightbox = null;

        this.element = this.render();
        this.updateDOM();
    }

    setState(newState) {
        this.state = newState;
        this.updateDOM();
    }

    setProgress(count, total, details = {}) {
        if (Number.isFinite(Number(count))) this.count = Number(count);
        if (Number.isFinite(Number(total)) && Number(total) > 0) this.totalCount = Number(total);
        const explicitPercent = normalizePercent(details.percent);
        const calculatedPercent = Number.isFinite(Number(count)) && Number(total) > 0
            ? normalizePercent((Number(count) / Number(total)) * 100)
            : null;
        if (explicitPercent !== null) this.percent = explicitPercent;
        else if (calculatedPercent !== null) this.percent = calculatedPercent;
        if (details.stage !== undefined) this.progressStage = String(details.stage || '');
        if (details.node !== undefined) this.progressNode = String(details.node || '');
        if (details.nodeType !== undefined) this.progressNodeType = String(details.nodeType || '');
        this.updateDOM();
    }

    addImage(url) {
        const value = String(url || '').trim();
        if (value && !this.images.includes(value)) this.images.push(value);
        this.activeIndex = normalizeGalleryIndex(this.activeIndex, this.images.length);
        this.updateDOM();
    }

    setImages(images) {
        this.images = normalizeImages(images);
        this.activeIndex = normalizeGalleryIndex(this.activeIndex, this.images.length);
        this.updateDOM();
    }

    setPrompt(prompt) {
        this.prompt = String(prompt || '');
        this.updateDOM();
    }

    setExpanded(isExpanded) {
        this.expanded = Boolean(isExpanded);
        this.element.setAttribute('aria-expanded', String(this.expanded));
        this.header.setAttribute('aria-expanded', String(this.expanded));
        this.updateDOM();
    }

    setActiveIndex(index, options = {}) {
        const next = normalizeGalleryIndex(index, this.images.length);
        const changed = next !== this.activeIndex;
        this.activeIndex = next;
        this.updateDOM();
        this.syncLightboxImage();

        if (changed && options.notify !== false && typeof this.options.onActiveImageChange === 'function') {
            Promise.resolve(this.options.onActiveImageChange({
                index: this.activeIndex,
                url: this.images[this.activeIndex] || '',
            })).catch(error => console.warn('[ih46:inline-panel] Could not persist gallery index:', error));
        }
        if (options.focusGallery) {
            globalThis.requestAnimationFrame?.(() => this.galleryStage?.focus());
        }
    }

    moveActiveImage(delta, options = {}) {
        this.setActiveIndex(
            moveGalleryIndex(this.activeIndex, this.images.length, delta),
            options,
        );
    }

    destroy() {
        this.closeLightbox();
    }

    render() {
        // Collapsed header (always visible, compact)
        this.thumbnailPreview = el('img', {
            className: 'ih46-panel-thumb',
            src: '',
            alt: '',
            style: 'display:none',
        });
        this.statusIcon = el('span', { className: 'ih46-panel-status-dot' });
        this.statusTextEl = el('span', { className: 'ih46-gen-panel-status' });
        this.expandIcon = el('span', { className: 'ih46-panel-expand-icon' });

        this.header = el('div', {
            className: 'ih46-gen-panel-header',
            role: 'button',
            tabIndex: 0,
            'aria-expanded': String(this.expanded),
        },
        this.thumbnailPreview,
        this.statusIcon,
        this.statusTextEl,
        this.expandIcon,
        );

        this.header.addEventListener('click', () => this.setExpanded(!this.expanded));
        this.header.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                this.setExpanded(!this.expanded);
            }
        });

        // Body (visible only when expanded)
        this.mainImageContainer = el('div', { className: 'ih46-panel-main-image' });
        this.galleryStrip = el('div', { className: 'ih46-gallery-strip' });
        this.actionsContainer = el('div', { className: 'ih46-gen-panel-actions' });
        this.promptContainer = el('div', { className: 'ih46-gen-panel-prompt' });

        this.body = el(
            'div',
            { className: 'ih46-gen-panel-body' },
            this.mainImageContainer,
            this.galleryStrip,
            this.actionsContainer,
            this.promptContainer,
        );

        return el('div', {
            className: `${PANEL_CLASS} ih46-scroll-anchor`,
            [PANEL_ATTR]: 'true',
            [PANEL_RENDER_KEY_ATTR]: this.options.id,
            'data-ih46': 'true',
            'aria-expanded': String(this.expanded),
        }, this.header, this.body);
    }

    updateDOM() {
        this.renderStatus();
        this.renderImages();
        this.renderActions();
        this.renderPrompt();
    }

    renderStatus() {
        let status = '';
        let dotVisible = true;
        switch (this.state) {
            case GEN_STATE.QUEUED: status = 'Đang chờ...'; break;
            case GEN_STATE.GENERATING: status = `Đang tạo · ${Math.round(this.percent)}%`; break;
            case GEN_STATE.DOWNLOADING: status = 'Đang lưu ảnh'; break;
            case GEN_STATE.READY: status = `Hoàn tất (${this.images.length})`; break;
            case GEN_STATE.ERROR: status = 'Lỗi'; break;
            case GEN_STATE.CANCELLED: status = 'Đã hủy'; break;
            default: status = 'Sẵn sàng'; dotVisible = false; break;
        }
        this.statusIcon.style.display = dotVisible ? '' : 'none';
        this.statusTextEl.textContent = status;
        this.expandIcon.textContent = '';

        // Update thumbnail preview in collapsed header
        if (this.images.length > 0 && this.images[this.activeIndex]) {
            this.thumbnailPreview.src = this.images[this.activeIndex];
            this.thumbnailPreview.style.display = '';
        } else {
            this.thumbnailPreview.style.display = 'none';
        }
    }

    renderPrompt() {
        clearChildren(this.promptContainer);
        const details = el('details', { className: 'ih46-gen-panel-prompt-details' },
            el('summary', null, 'Raw prompt'),
            el('pre', {
                className: 'ih46-gen-panel-prompt-text',
                title: this.prompt || 'Prompt chưa sẵn sàng',
            }, this.prompt || 'Prompt chưa sẵn sàng.'),
        );
        details.open = this.promptExpanded;
        details.addEventListener('toggle', () => {
            this.promptExpanded = details.open;
        });
        this.promptContainer.appendChild(details);
    }

    renderImages() {
        clearChildren(this.mainImageContainer);
        clearChildren(this.galleryStrip);
        this.galleryStage = null;
        this.activeIndex = normalizeGalleryIndex(this.activeIndex, this.images.length);

        if (this.images.length > 0) {
            // Main large image
            const activeUrl = this.images[this.activeIndex];
            const mainImg = el('img', {
                src: activeUrl,
                alt: `Ảnh đã tạo ${this.activeIndex + 1} trên ${this.images.length}`,
                className: 'ih46-main-image',
                loading: 'lazy',
            });
            const openBtn = el('button', {
                className: 'ih46-main-image-btn',
                type: 'button',
                'aria-label': 'Mở ảnh toàn màn hình',
            }, mainImg);
            openBtn.addEventListener('click', () => this.openLightbox());
            openBtn.addEventListener('keydown', event => this.handleGalleryKeydown(event));
            this.galleryStage = openBtn;
            this.mainImageContainer.appendChild(openBtn);

            // Horizontal thumbnail strip
            this.images.forEach((url, index) => {
                const thumb = el('button', {
                    className: `ih46-strip-thumb${index === this.activeIndex ? ' active' : ''}`,
                    type: 'button',
                    'aria-label': `Chọn ảnh ${index + 1}`,
                }, el('img', { src: url, alt: '', loading: 'lazy' }));
                thumb.addEventListener('click', () => this.setActiveIndex(index));
                this.galleryStrip.appendChild(thumb);
            });

            // Counter + nav
            if (this.images.length > 1) {
                const prevBtn = el('button', {
                    className: 'ih46-strip-nav ih46-strip-prev',
                    type: 'button',
                    'aria-label': 'Ảnh trước',
                    disabled: this.activeIndex === 0,
                }, '◀');
                prevBtn.addEventListener('click', () => this.moveActiveImage(-1, { focusGallery: true }));
                const nextBtn = el('button', {
                    className: 'ih46-strip-nav ih46-strip-next',
                    type: 'button',
                    'aria-label': 'Ảnh tiếp theo',
                    disabled: this.activeIndex >= this.images.length - 1,
                }, '▶');
                nextBtn.addEventListener('click', () => this.moveActiveImage(1, { focusGallery: true }));
                const counter = el('span', { className: 'ih46-strip-counter' }, `${this.activeIndex + 1}/${this.images.length}`);
                this.galleryStrip.appendChild(el('div', { className: 'ih46-strip-controls' }, prevBtn, counter, nextBtn));
            }

            // Swipe support
            this.mainImageContainer.addEventListener('touchstart', event => this.handleTouchStart(event), { passive: true });
            this.mainImageContainer.addEventListener('touchend', event => this.handleTouchEnd(event), { passive: true });

        } else if (this.state === GEN_STATE.GENERATING || this.state === GEN_STATE.DOWNLOADING) {
            const percent = this.state === GEN_STATE.DOWNLOADING ? 100 : this.percent;
            const meter = progressBar(percent);
            const detail = describeProgress(this.progressStage, this.progressNodeType, this.progressNode);
            this.mainImageContainer.appendChild(el('div', {
                className: 'ih46-gen-panel-loading',
                role: 'status',
                'aria-live': 'polite',
            },
            el('div', { className: 'ih46-gen-panel-loading-label' },
                spinner('sm'),
                el('span', null, `${Math.round(percent)}% · ${detail}`),
            ),
            meter.container,
            ));
        } else if (this.state === GEN_STATE.ERROR) {
            this.mainImageContainer.appendChild(el('div', { className: 'ih46-text-error' }, 'Không thể tạo ảnh.'));
        } else {
            this.mainImageContainer.appendChild(el('div', { className: 'ih46-text-muted' }, 'Chưa có ảnh.'));
        }
    }

    handleGalleryKeydown(event) {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            this.moveActiveImage(-1, { focusGallery: true });
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            this.moveActiveImage(1, { focusGallery: true });
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.openLightbox();
        }
    }

    handleTouchStart(event) {
        const touch = event.touches?.[0];
        this.touchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
    }

    handleTouchEnd(event) {
        const touch = event.changedTouches?.[0];
        if (!touch || !this.touchStart) return;
        const deltaX = touch.clientX - this.touchStart.x;
        const deltaY = touch.clientY - this.touchStart.y;
        this.touchStart = null;
        if (Math.abs(deltaX) < SWIPE_THRESHOLD || Math.abs(deltaX) <= Math.abs(deltaY)) return;
        this.moveActiveImage(deltaX < 0 ? 1 : -1, { focusGallery: true });
    }

    renderActions() {
        clearChildren(this.actionsContainer);
        const active = [GEN_STATE.QUEUED, GEN_STATE.GENERATING, GEN_STATE.DOWNLOADING].includes(this.state);
        if (!active && this.state !== GEN_STATE.ERROR && this.options.onGenerate) {
            const label = this.images.length > 0 ? 'Tạo lại' : 'Tạo ảnh';
            this.actionsContainer.appendChild(button(label, this.options.onGenerate, 'primary', { icon: 'fa-wand-magic-sparkles' }));
        }
        if (this.state === GEN_STATE.ERROR && this.options.onRetry) {
            this.actionsContainer.appendChild(button('Thử lại', this.options.onRetry, 'secondary', { icon: 'fa-rotate-right' }));
        }
        if (!active && this.options.onEditPrompt) {
            this.actionsContainer.appendChild(button('Sửa prompt', this.options.onEditPrompt, 'secondary', { icon: 'fa-pencil' }));
        }
        if (this.options.onCopyPrompt) {
            this.actionsContainer.appendChild(button('Sao chép', this.options.onCopyPrompt, 'secondary', { icon: 'fa-copy' }));
        }
        if (!active && this.images.length > 0 && this.options.onDeleteActiveImage) {
            this.actionsContainer.appendChild(button('Xóa ảnh hiện tại', () => this.deleteActiveImage(), 'danger', { icon: 'fa-image' }));
        }
        if (!active && this.images.length > 1 && this.options.onDeleteAllImages) {
            this.actionsContainer.appendChild(button('Xóa tất cả ảnh', this.options.onDeleteAllImages, 'danger', { icon: 'fa-images' }));
        }
        if (!active && this.options.onDeleteBlock) {
            this.actionsContainer.appendChild(button('Xóa block', this.options.onDeleteBlock, 'danger', { icon: 'fa-trash' }));
        }
        if (active && this.options.onCancel) {
            this.actionsContainer.appendChild(button('Hủy', this.options.onCancel, 'danger', { icon: 'fa-times' }));
        }
    }

    deleteActiveImage() {
        if (typeof this.options.onDeleteActiveImage !== 'function' || this.images.length === 0) return;
        this.closeLightbox();
        return this.options.onDeleteActiveImage({
            index: this.activeIndex,
            url: this.images[this.activeIndex],
        });
    }

    openLightbox() {
        if (this.images.length === 0) return;
        this.closeLightbox();

        const image = el('img', {
            className: 'ih46-lightbox-image',
            src: this.images[this.activeIndex],
            alt: `Ảnh ${this.activeIndex + 1} toàn màn hình`,
            draggable: 'false',
        });
        const stage = el('div', { className: 'ih46-lightbox-stage' }, image);
        const counter = el('span', { className: 'ih46-lightbox-counter', 'aria-live': 'polite' });
        const closeButton = button('Đóng', () => this.closeLightbox(), 'secondary', {
            icon: 'fa-xmark',
            ariaLabel: 'Đóng trình xem ảnh',
        });
        const fitButton = button('Vừa khung', () => this.setLightboxMode('fit'), 'secondary', { icon: 'fa-compress' });
        const actualButton = button('100%', () => this.setLightboxMode('actual'), 'secondary', { icon: 'fa-expand' });
        const zoomOutButton = button('Thu nhỏ', () => this.adjustLightboxZoom(-LIGHTBOX_ZOOM_STEP), 'secondary', {
            icon: 'fa-minus',
            iconOnly: true,
            ariaLabel: 'Thu nhỏ ảnh',
        });
        const zoomInButton = button('Phóng to', () => this.adjustLightboxZoom(LIGHTBOX_ZOOM_STEP), 'secondary', {
            icon: 'fa-plus',
            iconOnly: true,
            ariaLabel: 'Phóng to ảnh',
        });
        const previousButton = button('Ảnh trước', () => this.moveActiveImage(-1), 'secondary', {
            icon: 'fa-chevron-left',
            iconOnly: true,
            ariaLabel: 'Ảnh trước',
        });
        const nextButton = button('Ảnh tiếp theo', () => this.moveActiveImage(1), 'secondary', {
            icon: 'fa-chevron-right',
            iconOnly: true,
            ariaLabel: 'Ảnh tiếp theo',
        });
        const openOriginal = el('a', {
            className: 'ih46-btn ih46-btn-secondary',
            href: this.images[this.activeIndex],
            target: '_blank',
            rel: 'noopener noreferrer',
        }, 'Mở ảnh gốc');
        const downloadOriginal = el('a', {
            className: 'ih46-btn ih46-btn-secondary',
            href: this.images[this.activeIndex],
            download: '',
        }, 'Tải ảnh gốc');
        const deleteButton = this.options.onDeleteActiveImage
            ? button('Xóa ảnh hiện tại', () => this.deleteActiveImage(), 'danger', { icon: 'fa-trash' })
            : null;
        const toolbar = el('div', { className: 'ih46-lightbox-toolbar' },
            previousButton,
            nextButton,
            counter,
            fitButton,
            actualButton,
            zoomOutButton,
            zoomInButton,
            openOriginal,
            downloadOriginal,
            deleteButton,
            closeButton,
        );
        const overlay = el('div', {
            className: 'ih46-lightbox',
            'data-ih46': 'true',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'Trình xem ảnh toàn màn hình',
        }, toolbar, stage);

        this.lightbox = {
            overlay,
            stage,
            image,
            counter,
            previousButton,
            nextButton,
            openOriginal,
            downloadOriginal,
            mode: 'fit',
            zoom: 1,
            panX: 0,
            panY: 0,
            pointer: null,
            keydown: event => this.handleLightboxKeydown(event),
        };

        overlay.addEventListener('click', event => {
            if (event.target === overlay) this.closeLightbox();
        });
        stage.addEventListener('pointerdown', event => this.startLightboxPan(event));
        stage.addEventListener('pointermove', event => this.moveLightboxPan(event));
        stage.addEventListener('pointerup', event => this.endLightboxPan(event));
        stage.addEventListener('pointercancel', event => this.endLightboxPan(event));
        stage.addEventListener('wheel', event => {
            event.preventDefault();
            this.adjustLightboxZoom(event.deltaY < 0 ? LIGHTBOX_ZOOM_STEP : -LIGHTBOX_ZOOM_STEP);
        }, { passive: false });

        document.body.classList.add('ih46-lightbox-open');
        document.body.appendChild(overlay);
        document.addEventListener('keydown', this.lightbox.keydown);
        this.syncLightboxImage();
        this.syncLightboxTransform();
        closeButton.focus?.();
    }

    closeLightbox() {
        if (!this.lightbox) return;
        document.removeEventListener('keydown', this.lightbox.keydown);
        this.lightbox.overlay.remove();
        this.lightbox = null;
        document.body.classList.remove('ih46-lightbox-open');
    }

    handleLightboxKeydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            this.closeLightbox();
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            this.moveActiveImage(-1);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            this.moveActiveImage(1);
        }
    }

    setLightboxMode(mode) {
        if (!this.lightbox) return;
        this.lightbox.mode = mode === 'actual' ? 'actual' : 'fit';
        this.lightbox.zoom = 1;
        this.lightbox.panX = 0;
        this.lightbox.panY = 0;
        this.syncLightboxTransform();
    }

    adjustLightboxZoom(delta) {
        if (!this.lightbox) return;
        this.lightbox.zoom = Math.min(
            LIGHTBOX_ZOOM_MAX,
            Math.max(LIGHTBOX_ZOOM_MIN, this.lightbox.zoom + delta),
        );
        this.syncLightboxTransform();
    }

    syncLightboxImage() {
        if (!this.lightbox || this.images.length === 0) return;
        const url = this.images[this.activeIndex];
        this.lightbox.image.src = url;
        this.lightbox.image.alt = `Ảnh ${this.activeIndex + 1} trên ${this.images.length} toàn màn hình`;
        this.lightbox.counter.textContent = `${this.activeIndex + 1} / ${this.images.length}`;
        this.lightbox.previousButton.disabled = this.activeIndex === 0;
        this.lightbox.nextButton.disabled = this.activeIndex === this.images.length - 1;
        this.lightbox.openOriginal.href = url;
        this.lightbox.downloadOriginal.href = url;
        this.lightbox.panX = 0;
        this.lightbox.panY = 0;
        this.syncLightboxTransform();
    }

    syncLightboxTransform() {
        if (!this.lightbox) return;
        const { image, stage, mode, zoom, panX, panY } = this.lightbox;
        image.classList.toggle('ih46-lightbox-image-fit', mode === 'fit');
        image.classList.toggle('ih46-lightbox-image-actual', mode === 'actual');
        image.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`;
        stage.dataset.pannable = String(mode === 'actual' || zoom > 1);
    }

    startLightboxPan(event) {
        if (!this.lightbox || this.lightbox.stage.dataset.pannable !== 'true') return;
        this.lightbox.pointer = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            panX: this.lightbox.panX,
            panY: this.lightbox.panY,
        };
        this.lightbox.stage.setPointerCapture?.(event.pointerId);
    }

    moveLightboxPan(event) {
        const pointer = this.lightbox?.pointer;
        if (!pointer || pointer.id !== event.pointerId) return;
        this.lightbox.panX = pointer.panX + event.clientX - pointer.x;
        this.lightbox.panY = pointer.panY + event.clientY - pointer.y;
        this.syncLightboxTransform();
    }

    endLightboxPan(event) {
        if (!this.lightbox?.pointer || this.lightbox.pointer.id !== event.pointerId) return;
        this.lightbox.stage.releasePointerCapture?.(event.pointerId);
        this.lightbox.pointer = null;
    }
}

/**
 * Mount an inline panel inside a given container (idempotent).
 * @param {HTMLElement} container
 * @param {Object} options
 * @returns {InlinePanel}
 */
export function mountInlinePanel(container, options) {
    const existing = container.querySelector(`[${PANEL_RENDER_KEY_ATTR}="${options.id}"]`);
    if (existing && existing.__ih46_panel) {
        const panel = existing.__ih46_panel;
        if (options.initialState) panel.setState(options.initialState);
        return panel;
    }

    const panel = new InlinePanel(container, options);
    panel.element.__ih46_panel = panel;
    container.appendChild(panel.element);
    return panel;
}

function normalizeImages(images) {
    return [...new Set((Array.isArray(images) ? images : [])
        .map(value => String(value || '').trim())
        .filter(Boolean))];
}

function normalizePercent(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : null;
}

function describeProgress(stage, nodeType, node) {
    if (stage === 'preparing') return 'Đang chuẩn bị workflow';
    if (stage === 'queued') return 'Đang chờ ComfyUI';
    if (stage === 'persisting' || stage === 'downloading') return 'Đang lưu ảnh';
    if (nodeType) return `Đang chạy ${nodeType}`;
    if (stage === 'sampling' && node) return `Đang lấy mẫu · node ${node}`;
    if (stage === 'sampling') return 'Đang lấy mẫu';
    return 'Đang tạo ảnh';
}
