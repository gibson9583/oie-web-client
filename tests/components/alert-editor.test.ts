// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { action, button, path, show, visible } from './admin-actions.js';

function panels(...names: string[]) {
    const headers = Array.from(document.querySelectorAll<HTMLElement>('.panel-header'));
    for (const name of names) visible(headers.find(node => node.textContent?.includes(name))!);
}

test('New Alert opens the React editor', async () => {
    await mountApp('/');
    await show('Demo Started');
    await action('Alerts');
    await button('New Alert');
    expect(path()).toBe('/alerts');
    await action('New Alert');
    await press(await show('Classic editor'));
    await button('Save Alert');
    await button('Back to Alerts');
    expect(path()).toMatch(/\/alerts\/.*\/edit/);
    panels('Errors (select all that apply)', 'Channels', 'Actions', 'Alert Variables');
});

test('a cold deep link to /alerts/:alertId/edit fetches and renders the alert', async () => {
    const AL = 'al-1';
    // The default fixtures only serve the alerts LIST; the editor GETs the single
    // alert (and a second time for the conflict baseline), so it needs its own key.
    const existing = {
        '@version': '4.6.0', id: AL, name: 'Error Alert', enabled: true,
        trigger: {
            '@class': 'defaultTrigger',
            alertChannels: {
                newChannelSource: false, newChannelDestination: false,
                enabledChannels: null, disabledChannels: null, partialChannels: null,
            },
            errorEventTypes: { errorEventType: ['ANY'] },
            regex: 'HL7 parse failure',
        },
        actionGroups: { alertActionGroup: [{ actions: null, subject: 'Alert subject', template: 'Alert body' }] },
        properties: null,
    };
    await mountApp(`/alerts/${AL}/edit`, { fixtures: { [`GET /alerts/${AL}`]: { alertModel: existing } } });
    expect((await visibleField('.view-body input[type=text]')).value).toBe('Error Alert');
    expect(screen.getByPlaceholderText<HTMLInputElement>(/Only trigger when the error matches/).value).toBe('HL7 parse failure');
    panels('Errors (select all that apply)', 'Regex (optional)', 'Alert Variables');
    await show('Demo Started');
    visible((await screen.findByText('Alert Edit Tasks')).closest<HTMLElement>('.rail-pane')!);
    await button('Save Alert');
    await waitFor(() => expect(document.querySelector('.view-title')?.textContent).toBe('Edit Alert - Error Alert'));
    expect(screen.queryByText(/Could not load alert/)).toBeNull();
    expect(path()).toBe(`/alerts/${AL}/edit`);
    expect(location.href).not.toContain('#');
});
