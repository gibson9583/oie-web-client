// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { action, button, choose, dialog, fill, path, show } from './admin-actions.js';

describe('alert wizard', () => {
    const route = '/alerts/new/guided';
    const nameField = () => visibleField('.view-body input[type=text]');
    const next = () => action('Next');

    test('New Alert chooser routes to the wizard', async () => {
        await mountApp('/alerts');
        await action('New Alert');
        await show('Classic editor');
        await press(await show('Wizard'));
        await show('Basics');
        expect(path()).toContain(route);
    });

    async function add(name: string) {
        fill(await nameField(), name);
        for (let i = 0; i < 3; i++) await next();
        await action(/Add action/);
        await visibleField('select:has(option[value="Email"])');
    }

    test('adds a notification action', async () => {
        await mountApp(route);
        await add('Act Alert');
    });

    test('surfaces failures loading channel and recipient choices', async () => {
        await mountApp(route, { fixtures: {
            'GET /channels/idsAndNames': { __status: 500, body: { error: 'channel picker unavailable' } },
        } });
        expect((await dialog('Error')).textContent).toContain('channel picker unavailable');
        await choose('Error', 'Close');
        await add('Partial Choices');
    });

    test('F18: Java regular-expression syntax passes through unchanged', async () => {
        let regex = '';
        await mountApp(route, { fixtures: { 'POST /alerts': (request: EngineRequest) => {
            regex = request.postDataJSON().alertModel.trigger.regex;
            return '';
        } } });
        fill(await nameField(), 'Rx Alert');
        await next();
        fill(await visibleField('.view-body textarea'), '(?i)patient\\s+error');
        await next();
        await show('Channels to watch');
        await next();
        await next();
        await press(within(screen.getByRole('main')).getByRole('button', { name: 'Create Alert' }));
        await button('New Alert');
        await show('Error Alert');
        expect(path()).toBe('/alerts');
        expect(regex).toBe('(?i)patient\\s+error');
    });

    test('prompts to save when leaving with unsaved changes', async () => {
        await mountApp(route);
        fill(await nameField(), 'Leave Alert');
        await action('Back to Alerts');
        await show(/before leaving/);
        await action('Discard');
        await button('New Alert');
        await show('Error Alert');
        expect(path()).toBe('/alerts');
    });

    test('opens an existing alert with all steps navigable and a Save button', async () => {
        const existing = {
            '@version': '4.6.0', id: 'ax', name: 'Existing Alert', enabled: true,
            trigger: {
                '@class': 'defaultTrigger',
                alertChannels: { newChannelSource: false, newChannelDestination: false, enabledChannels: null, disabledChannels: null, partialChannels: null },
                errorEventTypes: { errorEventType: ['ANY'] }, regex: '',
            },
            actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] },
            properties: null,
        };
        await mountApp('/alerts/ax/guided', { fixtures: { 'GET /alerts/ax': { alertModel: existing } } });
        await show('Existing Alert — Wizard');
        const step = (name: string) => press(screen.getByText(name, { selector: '.wiz-step span' }).closest<HTMLElement>('.wiz-step')!);
        await step('Review');
        const footer = within(screen.getByRole('main'));
        expect(footer.getByRole('button', { name: 'Exit' })).toBeTruthy();
        expect(footer.queryByRole('button', { name: 'Create Alert' })).toBeNull();
        await step('Basics');
        fill(await nameField(), 'Existing Alert Renamed');
        await step('Review');
        expect(footer.getByRole('button', { name: 'Save Alert' })).toBeTruthy();
        expect(footer.queryByRole('button', { name: 'Exit' })).toBeNull();
    });
});
