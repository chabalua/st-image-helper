// Integration tests for image-helper-v46
import * as eventBus from '../lib/events.js';
import { EVENTS } from '../lib/constants.js';
import {
    createGenerationEventPayload,
    createGenerationJobId,
} from '../lib/generation-events.js';

// Mock generation service
class MockGenerationService {
    async generateForMessage(context, mesId) {
        const identity = createGenerationEventPayload({
            jobId: createGenerationJobId(),
            mesId,
            chatId: context.chatId,
        });
        eventBus.emit(EVENTS.GENERATION_START, identity);
        eventBus.emit(EVENTS.GENERATION_PROGRESS, { ...identity, count: 1, totalCount: 1 });
        eventBus.emit(EVENTS.GENERATION_COMPLETE, { ...identity, images: ['http://localhost/image.png'] });
        return { success: true };
    }
}

async function runIntegrationTests() {
    console.log('Running Integration Tests...');
    let passed = 0;
    let failed = 0;

    // Test 1: Event Bus integration
    try {
        let eventsFired = [];
        const trackEvent = (name) => (data) => eventsFired.push({ name, data });
        
        eventBus.on(EVENTS.GENERATION_START, trackEvent('START'));
        eventBus.on(EVENTS.GENERATION_PROGRESS, trackEvent('PROGRESS'));
        eventBus.on(EVENTS.GENERATION_COMPLETE, trackEvent('COMPLETE'));

        const service = new MockGenerationService();
        await service.generateForMessage({ chatId: 'integration-chat' }, 123);

        if (eventsFired.length !== 3) throw new Error(`Expected 3 events, got ${eventsFired.length}`);
        if (eventsFired[0].name !== 'START') throw new Error('First event should be START');
        if (!eventsFired[0].data.jobId) throw new Error('Generation event should include jobId');
        if (eventsFired[0].data.chatId !== 'integration-chat') throw new Error('Generation event should include chatId');
        if (eventsFired[0].data.mesId !== '123') throw new Error('Generation event mesId should be normalized');
        if (eventsFired[2].data.images.length !== 1) throw new Error('Expected 1 image in COMPLETE event');

        console.log('✅ Event Bus Integration passed');
        passed++;
    } catch (e) {
        console.error('❌ Event Bus Integration failed:', e);
        failed++;
    }

    console.log(`\nIntegration Test Summary: ${passed} passed, ${failed} failed.`);
    if (failed > 0) process.exit(1);
}

runIntegrationTests().catch(console.error);
