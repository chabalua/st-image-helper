const puppeteer = require('C:/Users/TrongHuy/.gemini/antigravity-cli/scratch/puppet/node_modules/puppeteer');
const path = require('path');
const fs = require('fs');

(async () => {
    try {
        const browser = await puppeteer.launch({ 
            args: ['--allow-file-access-from-files'],
            defaultViewport: { width: 1366, height: 768 }
        });
        const page = await browser.newPage();
        const htmlPath = 'file:///' + path.resolve(__dirname, 'e2e.html').replace(/\\/g, '/');
        console.log('Loading:', htmlPath);
        await page.goto(htmlPath, { waitUntil: 'networkidle0' });

        // Scenario 1: Settings UI
        await page.evaluate(() => window.openSettings());
        await new Promise(r => setTimeout(r, 500));
        const artifactsDir = path.join(__dirname, 'artifacts');
        if (!fs.existsSync(artifactsDir)) {
            fs.mkdirSync(artifactsDir, { recursive: true });
        }
        await page.screenshot({ path: path.join(artifactsDir, 'settings-ui.png') });
        console.log('Settings UI screenshot saved.');
        
        // Close settings UI
        await page.evaluate(() => document.querySelector('.ih46-header-close').click());
        await new Promise(r => setTimeout(r, 500));

        // Scenario 2: Inline Panel
        await page.evaluate(() => window.openInlinePanel());
        await new Promise(r => setTimeout(r, 100));
        await page.screenshot({ path: path.join(artifactsDir, 'inline-panel.png') });
        console.log('Inline panel screenshot saved.');

        await browser.close();
        console.log('E2E visual test completed successfully.');
    } catch (e) {
        console.error('Test failed:', e);
        process.exit(1);
    }
})();
