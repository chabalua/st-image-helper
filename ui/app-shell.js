import { el, icon, button } from './dom-helpers.js';
import { Router } from './router.js';
import { OverviewPage } from './pages/overview.js';
import { CharactersPage } from './pages/characters.js';
import { ComfyUIPage } from './pages/comfyui.js';
import { PromptPage } from './pages/prompt.js';
import { AutomationPage } from './pages/automation.js';
import { AdvancedPage } from './pages/advanced.js';
import { createDefaultSettings } from '../lib/schema.js';
import { getSharedComfyUIConnectionSession } from '../lib/comfyui-connection-session.js';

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
        this.isDirty = false;
    }

    mount(container = document.body) {
        if (this.overlay) return;

        // Overlay & Dialog structure
        const closeBtn = el('button', { className: 'ih46-header-close', 'aria-label': 'Đóng', onclick: () => this.close() }, icon('fa-xmark'));
        this.header = el('div', { className: 'ih46-header' },
            el('h2', { className: 'ih46-header-title' }, 'Image Helper'),
            el('span', { className: 'ih46-header-version' }, 'Beta'),
            el('div', { className: 'ih46-header-spacer' }),
            closeBtn,
        );

        this.sidebarNav = el('ul', { className: 'ih46-sidebar-nav' });
        this.sidebar = el('nav', { className: 'ih46-sidebar' }, this.sidebarNav);

        this.mainContent = el('main', { className: 'ih46-main' });
        this.body = el('div', { className: 'ih46-body' }, this.sidebar, this.mainContent);

        this.closeBtn = button('Đóng', () => this.close(), 'primary', { icon: 'fa-xmark' });
        this.dirtyDot = el('span', { className: 'ih46-dirty-dot' });
        this.dirtyDot.style.display = 'none';

        this.footerHint = el('div', { className: 'ih46-footer-hint' }, 'Thay đổi được SillyTavern lưu tự động.');
        this.footer = el('div', { className: 'ih46-footer' },
            this.footerHint,
            this.dirtyDot,
            this.closeBtn,
        );

        this.dialog = el('div', { className: 'ih46-dialog', 'aria-modal': 'true', role: 'dialog' },
            this.header,
            this.body,
            this.footer,
        );

        this.overlay = el('div', { className: 'ih46-overlay' }, this.dialog);
        this.overlay.dataset.ih46 = 'true';

        container.appendChild(this.overlay);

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
        const btn = el('button', {
            className: 'ih46-nav-item',
            title: label,
            onclick: () => this.router.navigate(id, this.getPageContext()),
        },
        icon(faIcon, 'fa-solid'),
        el('span', { className: 'ih46-nav-label' }, label),
        );
        btn.querySelector('i').classList.add('ih46-nav-icon');

        const li = el('li', null, btn);
        this.sidebarNav.appendChild(li);
        this.navItems.set(id, btn);
    }

    setupRoutes() {
        this.addNavItem('overview', 'Tổng quan', 'fa-chart-pie');
        this.addNavItem('characters', 'Nhân vật & LoRA', 'fa-user-group');
        this.addNavItem('comfyui', 'ComfyUI & Workflow', 'fa-diagram-project');
        this.addNavItem('prompt', 'LLM tạo prompt', 'fa-book-open');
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
        for (const [id, elem] of this.navItems.entries()) {
            if (id === activeId) {
                elem.classList.add('ih46-active');
            } else {
                elem.classList.remove('ih46-active');
            }
        }
    }

    setDirty(dirty) {
        this.isDirty = dirty;
        this.dirtyDot.style.display = dirty ? 'inline-block' : 'none';
        this.footerHint.textContent = dirty
            ? 'Đã gửi thay đổi vào hàng đợi lưu tự động của SillyTavern.'
            : 'Thay đổi được SillyTavern lưu tự động.';
    }

    close() {
        if (!this.overlay) return;
        this.router?.dispose();
        this.overlay.classList.remove('ih46-visible');
        setTimeout(() => {
            if (this.overlay && this.overlay.parentNode) {
                this.overlay.parentNode.removeChild(this.overlay);
            }
            this.overlay = null;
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
