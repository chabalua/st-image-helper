// DOM-independent router test
import { Router } from '../../ui/router.js';

// Mock DOM container
class MockElement {
    constructor() {
        this.children = [];
        this.firstChild = null;
        this.scrollTop = 0;
    }
    appendChild(child) {
        this.children.push(child);
        this.firstChild = child;
    }
    removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
            this.children.splice(idx, 1);
        }
        this.firstChild = this.children.length > 0 ? this.children[0] : null;
    }
}

const mockPage = {
    render: async () => new MockElement(),
    unmount: () => {},
};

async function runTests() {
    console.log('Running router tests...');
    const container = new MockElement();

    let navigatedTo = null;
    const router = new Router(container, (id) => { navigatedTo = id; });

    router.addRoute('test1', mockPage);
    router.addRoute('test2', mockPage);

    await router.navigate('test1');
    if (navigatedTo !== 'test1') throw new Error('Failed to navigate to test1');
    if (container.children.length !== 1) throw new Error('Failed to mount page');
    if (container.scrollTop !== 0) throw new Error('First visit must start at the top');

    container.scrollTop = 420;
    await router.navigate('test2');
    if (navigatedTo !== 'test2') throw new Error('Failed to navigate to test2');
    if (container.children.length !== 1) throw new Error('Failed to unmount and mount new page');
    if (container.scrollTop !== 0) throw new Error('New route must start at the top');

    container.scrollTop = 175;
    await router.navigate('test1');
    if (container.scrollTop !== 420) throw new Error('Failed to restore test1 scroll position');

    await router.navigate('test2');
    if (container.scrollTop !== 175) throw new Error('Failed to restore test2 scroll position');

    console.log('Router tests passed!');
}

runTests().catch(console.error);
