// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { choose, dialog, fill } from './admin-actions.js';

const alert = (name: string) => ({
    '@version': '4.6.0', id: 'conflict-alert', name, enabled: true,
    trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] },
        alertChannels: { newChannelSource: false, newChannelDestination: false, enabledChannels: null, disabledChannels: null, partialChannels: null } },
    actionGroups: { alertActionGroup: [{ actions: null, subject: 'Original subject', template: '' }] }, properties: null
});

for (const [surface, failure] of [['edit', 'unavailable'], ['guided', 'changed'], ['guided', 'unavailable']]) {
    test(`F12: ${surface} preserves its initial alert baseline when current state is ${failure}`, async () => {
        let reads = 0, writes = 0;
        await mountApp(`/alerts/conflict-alert/${surface}`, { fixtures: {
            'GET /alerts/conflict-alert': () => ++reads === 1 ? { alertModel: alert('Original') }
                : failure === 'changed' ? { alertModel: alert('Changed elsewhere') }
                : { __status: 503, body: { message: 'current alert unavailable' } },
            'PUT /alerts/conflict-alert': () => { writes++; return ''; },
        } });
        const field = await visibleField('.view-body input[type=text]');
        expect(field.value).toBe('Original');
        expect(reads).toBe(1);
        fill(field, 'Local edit');
        await press(screen.getAllByRole('button', { name: 'Save Alert' })[0]);
        if (failure === 'changed') {
            await dialog('Alert Modified');
            expect(writes).toBe(0);
            await choose('Alert Modified', 'Cancel');
            expect((await visibleField('.view-body input[type=text]')).value).toBe('Local edit');
        } else expect((await dialog('Error')).textContent).toContain('current alert unavailable');
        expect(writes).toBe(0);
    });
}
