export class Router {
    constructor(container, onNavigate) {
        this.container = container;
        this.routes = new Map();
        this.currentRoute = null;
        this.onNavigate = onNavigate;
    }

    addRoute(id, pageModule) {
        this.routes.set(id, pageModule);
    }

    async navigate(id, context = {}) {
        if (!this.routes.has(id)) {
            console.error(`Route not found: ${id}`);
            return;
        }

        if (this.currentRoute && this.currentRoute.unmount) {
            this.currentRoute.unmount();
        }

        // clearChildren
        while (this.container.firstChild) {
            this.container.removeChild(this.container.firstChild);
        }

        const page = this.routes.get(id);
        const element = await page.render(context);
        this.container.appendChild(element);

        this.currentRoute = page;
        if (this.onNavigate) {
            this.onNavigate(id);
        }
    }

    dispose() {
        if (this.currentRoute?.unmount) {
            this.currentRoute.unmount();
        }
        this.currentRoute = null;
    }
}
