import { AppShell, createSettingsUI } from '../ui/app-shell.js';

// Minimal DOM mock for app-shell
global.Node = class Node {};
global.document = {
    body: { appendChild: () => {}, removeChild: () => {} },
    createElement: (tag) => ({
        tagName: tag,
        classList: { add: () => {}, remove: () => {} },
        style: {},
        dataset: {},
        setAttribute: () => {},
        removeAttribute: () => {},
        appendChild: () => {},
        addEventListener: () => {},
        parentNode: global.document.body,
        querySelector: () => ({ classList: { add: () => {} } })
    }),
    createTextNode: () => ({})
};
global.requestAnimationFrame = (cb) => cb();

async function runRegressionTest() {
    console.log('Running AppShell close regression test...');
    
    try {
        // 1. Open the settings UI
        const shell = await createSettingsUI({});
        
        // 2. Simulate user closing the UI
        shell.close();
        
        // 3. Simulate the 200ms timeout finishing which sets overlay to null
        shell.overlay = null;
        
        // 4. User navigates to a new chat and tries to open settings UI again
        // Before the fix, this will crash because activeShell.close() throws on null overlay
        await createSettingsUI({});
        
        console.log('✅ Regression test passed: UI opened successfully on second attempt.');
    } catch (e) {
        console.error('❌ Regression test failed: Crash during second open attempt', e);
        process.exit(1);
    }
}

runRegressionTest();
