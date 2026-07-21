import assert from 'node:assert/strict';
import test from 'node:test';

import { createDefaultSettings } from '../lib/schema.js';
import { OverviewPage } from '../ui/pages/overview.js';
import { ComfyUIPage } from '../ui/pages/comfyui.js';

class FakeNode {
    constructor(tagName = '') {
        this.tagName = tagName.toUpperCase();
        this.children = [];
        this.style = {};
        this.dataset = {};
        this.attributes = {};
        this.classList = {
            add: () => {},
            remove: () => {},
        };
    }

    appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
    }

    removeChild(child) {
        this.children = this.children.filter(item => item !== child);
        return child;
    }

    addEventListener() {}
    removeAttribute(name) { delete this.attributes[name]; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    querySelector() { return new FakeNode('span'); }

    get firstChild() {
        return this.children[0] || null;
    }
}

globalThis.Node = FakeNode;
globalThis.document = {
    createElement: tag => new FakeNode(tag),
    createTextNode: text => ({ textContent: String(text) }),
};
globalThis.window = {
    confirm: () => false,
};

function createContext(connectionSession) {
    const settings = createDefaultSettings();
    return {
        connectionSession,
        hostAdapter: {},
        shell: { setDirty: () => {} },
        store: {
            getSettings: () => settings,
            updateSettings: () => {},
            replaceWorkflowRegistry: () => {},
        },
    };
}

test('opening Overview and ComfyUI pages does not connect or fetch capabilities', async () => {
    const calls = [];
    const connectionSession = {
        syncSettings: () => calls.push('syncSettings'),
        subscribe: listener => {
            listener({ status: 'unknown', capabilities: null, error: null });
            return () => {};
        },
        connect: () => {
            calls.push('connect');
            return Promise.resolve({ status: 'ready', capabilities: {} });
        },
        getSnapshot: () => ({ status: 'unknown', capabilities: null, error: null }),
    };
    const context = createContext(connectionSession);

    await OverviewPage.render(context);
    await ComfyUIPage.render(context);

    assert.equal(calls.filter(call => call === 'connect').length, 0);
    assert.equal(calls.filter(call => call === 'syncSettings').length, 2);
});
