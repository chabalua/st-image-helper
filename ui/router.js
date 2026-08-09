export class Router {
    constructor(container, onNavigate) {
        this.container = container;
        this.routes = new Map();
        this.currentRoute = null;
        this.currentRouteId = null;
        this.scrollPositions = new Map();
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

        if (this.currentRouteId) {
            this.scrollPositions.set(this.currentRouteId, Number(this.container.scrollTop) || 0);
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
        this.currentRouteId = id;
        this.container.scrollTop = this.scrollPositions.get(id) || 0;
        if (this.onNavigate) {
            this.onNavigate(id);
        }
    }

    dispose() {
        if (this.currentRoute?.unmount) {
            this.currentRoute.unmount();
        }
        this.currentRoute = null;
        this.currentRouteId = null;
        this.scrollPositions.clear();
    }
}
