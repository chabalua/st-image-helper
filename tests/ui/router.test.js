// DOM-independent router test
import { Router } from '../../ui/router.js';

// Mock DOM container
class MockElement {
    constructor() {
        this.children = [];
        this.firstChild = null;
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
    unmount: () => {}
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

    await router.navigate('test2');
    if (navigatedTo !== 'test2') throw new Error('Failed to navigate to test2');
    if (container.children.length !== 1) throw new Error('Failed to unmount and mount new page');

    console.log('Router tests passed!');
}

runTests().catch(console.error);
