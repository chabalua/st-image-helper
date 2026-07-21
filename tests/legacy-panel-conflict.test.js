import assert from 'node:assert/strict';
import test from 'node:test';

import {
    isLegacyImgGenPanelFrame,
    suppressLegacyImgGenPanels,
} from '../ui/components/inline-image-panel.js';

function frame(srcdoc) {
    return {
        removed: false,
        getAttribute: name => name === 'srcdoc' ? srcdoc : '',
        remove() {
            this.removed = true;
        },
    };
}

test('P2-04 recognizes only the legacy imgpb Regex Gallery iframe', () => {
    assert.equal(isLegacyImgGenPanelFrame(frame('<div id="imgpb-details-container"></div>')), true);
    assert.equal(isLegacyImgGenPanelFrame(frame('<script>const key = "ST_IMG_CACHE_v1:";</script>')), true);
    assert.equal(isLegacyImgGenPanelFrame(frame('<div id="status-panel"></div>')), false);
});

test('P2-04 suppresses duplicate IMG_GEN iframe without touching other regex windows', () => {
    const legacy = frame('<img id="imgpb-main-image">');
    const status = frame('<div id="status-panel"></div>');
    const attributes = {};
    const message = {
        querySelectorAll: selector => selector === 'iframe' ? [legacy, status] : [],
        setAttribute: (name, value) => {
            attributes[name] = value;
        },
    };

    assert.equal(suppressLegacyImgGenPanels(message), 1);
    assert.equal(legacy.removed, true);
    assert.equal(status.removed, false);
    assert.equal(attributes['data-ih46-suppressed-legacy-panels'], '1');
});
