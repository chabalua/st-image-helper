import { el, icon } from './dom-helpers.js';
import { Router } from './router.js';
import { OverviewPage } from './pages/overview.js';
import { CharactersPage } from './pages/characters.js';
import { ComfyUIPage } from './pages/comfyui.js';
import { PromptPage } from './pages/prompt.js';
import { AutomationPage } from './pages/automation.js';
import { AdvancedPage } from './pages/advanced.js';
import { createDefaultSettings } from '../lib/schema.js';
import { getSharedComfyUIConnectionSession } from '../lib/comfyui-connection-session.js';
import { createDialogFocusManager } from './dialog-focus.js';

export class AppShell {
    constructor(hostAdapter, store, connectionSession = getSharedComfyUIConnectionSession()) {
        this.hostAdapter = hostAdapter;
        const fallbackSettings = createDefaultSettings();
        this.store = store || {
            getSettings: () => fallbackSettings,
            updateSettings: () => fallbackSettings,
            replaceWorkflowRegistry: (workflows, activeWorkflowId) => {
                fallbackSettings.workflows = workflows;
                fallbackSettings.activeWorkflowId = activeWorkflowId;
                return fallbackSettings;
            },
            resetSettings: () => fallbackSettings,
        };
        this.connectionSession = connectionSession;
        this.dialog = null;
        this.overlay = null;
        this.router = null;
        this.navItems = new Map();
        this.routeOrder = [];
        this.dialogFocus = null;
        this.isDirty = false;
    }

    mount(container = document.body) {
        if (this.overlay) return;

        // Overlay & Dialog structure
        const closeBtn = el('button', { className: 'ih46-header-close', 'aria-label': 'Đóng', onclick: () => this.close() }, icon('fa-xmark'));
        this.header = el('div', { className: 'ih46-header' },
            el('h2', { className: 'ih46-header-title', id: 'ih46-settings-title' }, 'Image Helper'),
            el('span', { className: 'ih46-header-version' }, 'Bản thử nghiệm'),
            el('div', { className: 'ih46-header-spacer' }),
            closeBtn,
        );

        this.sidebarNav = el('ul', { className: 'ih46-sidebar-nav' });
        this.sidebar = el('nav', { className: 'ih46-sidebar', 'aria-label': 'Mục cài đặt' }, this.sidebarNav);

        this.sectionSwitcher = el('div', {
            className: 'ih46-section-switcher',
            role: 'tablist',
            'aria-label': 'Mục cài đặt',
        });

        this.mainContent = el('main', {
            className: 'ih46-main',
            id: 'ih46-settings-panel',
            role: 'tabpanel',
            tabindex: '-1',
        });
        this.body = el('div', { className: 'ih46-body' }, this.sidebar, this.mainContent);

        this.dirtyDot = el('span', { className: 'ih46-dirty-dot' });
        this.dirtyDot.style.display = 'none';

        this.footerHint = el('div', { className: 'ih46-footer-hint' }, 'SillyTavern tự động lưu các thay đổi.');
        this.footer = el('div', { className: 'ih46-footer' },
            this.footerHint,
            this.dirtyDot,
        );

        this.dialog = el('div', {
            className: 'ih46-dialog ih46-focus-trap',
            'aria-modal': 'true',
            'aria-labelledby': 'ih46-settings-title',
            role: 'dialog',
            tabindex: '-1',
        },
        this.header,
        this.sectionSwitcher,
        this.body,
        this.footer,
        );

        this.overlay = el('div', { className: 'ih46-overlay' }, this.dialog);
        this.overlay.dataset.ih46 = 'true';
        this.overlay.addEventListener('mousedown', event => {
            if (event.target === this.overlay) this.close();
        });

        container.appendChild(this.overlay);

        this.dialogFocus = createDialogFocusManager(this.dialog, {
            onEscape: () => this.close(),
            initialFocus: () => closeBtn,
        });
        this.dialogFocus.activate();

        // Initialize Router
        this.router = new Router(this.mainContent, (id) => this.updateNavState(id));

        // Setup pages
        this.setupRoutes();

        // Animate in
        requestAnimationFrame(() => {
            this.overlay.classList.add('ih46-visible');
        });

        // Navigate to default route
        this.router.navigate('overview', this.getPageContext());
    }

    getPageContext() {
        return {
            shell: this,
            store: this.store,
            hostAdapter: this.hostAdapter,
            connectionSession: this.connectionSession,
        };
    }

    addNavItem(id, label, faIcon) {
        const navigate = () => this.router.navigate(id, this.getPageContext());
        const btn = el('button', {
            className: 'ih46-nav-item',
            title: label,
            'aria-controls': 'ih46-settings-panel',
            onclick: navigate,
        },
        icon(faIcon, 'fa-solid'),
        el('span', { className: 'ih46-nav-label' }, label),
        );
        btn.querySelector('i').classList.add('ih46-nav-icon');

        const li = el('li', null, btn);
        this.sidebarNav.appendChild(li);

        const mobileBtn = el('button', {
            className: 'ih46-section-tab',
            type: 'button',
            role: 'tab',
            'aria-controls': 'ih46-settings-panel',
            'aria-selected': 'false',
            tabindex: '-1',
            'data-route': id,
            title: label,
            onclick: navigate,
        }, icon(faIcon, 'fa-solid'), el('span', null, label));
        mobileBtn.addEventListener('keydown', event => this.handleSectionTabKeydown(event, id));
        this.sectionSwitcher.appendChild(mobileBtn);

        this.routeOrder.push(id);
        this.navItems.set(id, [btn, mobileBtn]);
    }

    setupRoutes() {
        this.addNavItem('overview', 'Tổng quan', 'fa-chart-pie');
        this.addNavItem('characters', 'Nhân vật', 'fa-user-group');
        this.addNavItem('comfyui', 'ComfyUI', 'fa-diagram-project');
        this.addNavItem('prompt', 'AI tạo mô tả ảnh', 'fa-book-open');
        this.addNavItem('automation', 'Tự động hóa', 'fa-robot');
        this.addNavItem('advanced', 'Nâng cao', 'fa-screwdriver-wrench');

        this.router.addRoute('overview', OverviewPage);
        this.router.addRoute('characters', CharactersPage);
        this.router.addRoute('comfyui', ComfyUIPage);
        this.router.addRoute('prompt', PromptPage);
        this.router.addRoute('automation', AutomationPage);
        this.router.addRoute('advanced', AdvancedPage);
    }

    updateNavState(activeId) {
        for (const [id, elements] of this.navItems.entries()) {
            const active = id === activeId;
            const [sidebarButton, mobileButton] = elements;
            for (const element of elements) {
                if (active) element.classList.add('ih46-active');
                else element.classList.remove('ih46-active');
            }
            if (active) sidebarButton.setAttribute('aria-current', 'page');
            else sidebarButton.removeAttribute('aria-current');
            mobileButton.setAttribute('aria-selected', String(active));
            mobileButton.setAttribute('tabindex', active ? '0' : '-1');
            if (active) mobileButton.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        }
    }

    handleSectionTabKeydown(event, currentId) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const currentIndex = Math.max(0, this.routeOrder.indexOf(currentId));
        const nextIndex = event.key === 'Home'
            ? 0
            : event.key === 'End'
                ? this.routeOrder.length - 1
                : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + this.routeOrder.length)
                    % this.routeOrder.length;
        const nextId = this.routeOrder[nextIndex];
        const nextButton = this.navItems.get(nextId)?.[1];
        nextButton?.focus?.();
        nextButton?.click?.();
    }

    setDirty(dirty) {
        this.isDirty = dirty;
        this.dirtyDot.style.display = dirty ? 'inline-block' : 'none';
        this.footerHint.textContent = dirty
            ? 'Đã gửi thay đổi vào hàng đợi lưu tự động của SillyTavern.'
            : 'SillyTavern tự động lưu các thay đổi.';
    }

    close() {
        if (!this.overlay) return;
        this.router?.dispose();
        this.dialogFocus?.deactivate({ restore: false });
        this.overlay.classList.remove('ih46-visible');
        setTimeout(() => {
            if (this.overlay && this.overlay.parentNode) {
                this.overlay.parentNode.removeChild(this.overlay);
            }
            this.overlay = null;
            this.dialogFocus?.restoreFocus();
            this.dialogFocus = null;
        }, 200); // matches --ih46-transition-slow
    }
}

let activeShell = null;

export async function createSettingsUI(context, store) {
    if (activeShell) {
        activeShell.close();
    }
    activeShell = new AppShell(context, store);
    activeShell.mount(document.body);
    return activeShell;
}
