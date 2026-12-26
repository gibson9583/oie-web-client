// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { actions, fixtures, panels, serverConfiguration } from '../../e2e/settings-save-fixtures.js';
import { mountApp } from './app.jsx';
import type { EngineRequest } from '../engine.js';

async function settings(tab: string, button: string, method: string, path: string, expired: boolean) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: EngineRequest[] = [];
    let taskReads = 0;
    const app = await mountApp('/settings?tab=' + encodeURIComponent(tab), {
        fixtures: {
            ...fixtures,
            'GET /databaseTasks': () => {
                taskReads++;
                return { map: { entry: [{ string: 'task-1', databaseTask: {
                    id: 'task-1', name: 'Compact tables', description: '', status: button === 'Cancel Task' ? 'RUNNING' : 'IDLE',
                } }] } };
            },
            [method + ' ' + path]: async (request: EngineRequest) => {
                writes.push(request);
                await gate;
                return expired ? '' : { __status: 503, body: 'Synthetic action failure' };
            },
        },
    });
    const section = await screen.findByRole('tab', { name: tab });
    await waitFor(() => {
        expect(section.getAttribute('data-state')).toBe('active');
        expect(document.querySelector('.tab-body .loading-block')).toBeNull();
        if (tab === 'Administrator') {
            expect(screen.getByText('Server Default').closest('select')?.disabled).toBe(false);
        }
    });
    return async (failure = 'Synthetic action failure') => {
        await expect.poll(() => writes.length).toBe(1);
        if (expired) await app.expire();
        await act(async () => { release(); await gate; });
        if (expired) {
            expect(document.querySelector('[role=dialog], .toast-msg')).toBeNull();
            expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
            expect(location.pathname).toBe('/');
            if (tab === 'Database Tasks') expect(taskReads).toBe(1);
        } else {
            const error = await screen.findByRole('dialog', { name: 'Error' });
            expect(error.textContent).toContain(failure);
            if (button === 'Save') {
                fireEvent.click(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
                expect(document.querySelector('.content-row')?.hasAttribute('inert')).toBe(false);
                expect((await screen.findByRole('button', { name: button }) as HTMLButtonElement).disabled).toBe(false);
            }
        }
        expect(writes).toHaveLength(1);
        expect(app.requests.filter(r => r.method !== 'GET').map(r => r.method + ' ' + r.path))
            .toEqual([method + ' /api' + path]);
        return writes[0];
    };
}

for (const panel of panels) {
    for (const expired of [false, true]) {
        if (panel.tab !== 'Administrator' && !(expired ? ['Configuration Map', 'Resources'] : ['Tags']).includes(panel.tab)) continue;
        test(`${panel.tab} save ${expired ? 'discards completion after expiry' : 'still reports a current-session failure'}`, async () => {
            const complete = await settings(panel.tab, 'Save', 'PUT', panel.path, expired);
            fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
            const write = await complete(panel.failure);
            if (panel.tab === 'Administrator') expect(write.postData()).toBe('<null/>');
            if (panel.tab === 'Tags') {
                expect(write.postDataJSON()).toEqual({ set: { channelTag: [
                    { id: 'tag-1', name: 'Original tag', channelIds: '' },
                ] } });
            }
            if (panel.tab === 'Resources') expect(write.postDataJSON()).toEqual(fixtures['GET /server/resources']);
            if (panel.tab === 'Configuration Map') expect(write.postDataJSON()).toEqual(fixtures['GET /server/configurationMap']);
        });
    }
}

for (const action of actions) {
    const expired = ['Run Task', 'Restore Config', 'Clear All Statistics'].includes(action.button);
    test(`${action.button} ${expired ? 'discards completion after expiry' : 'reports a current-session failure'}`, async () => {
        const complete = await settings(action.tab, action.button, action.method, action.path, expired);
        if (action.select) fireEvent.click(await screen.findByRole('cell', { name: action.select }));
        fireEvent.click(await screen.findByRole('button', { name: action.button }));
        if (action.button === 'Restore Config') {
            const file = new File([serverConfiguration], 'settings.xml', { type: 'application/xml' });
            fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
        }
        if (action.confirm) {
            const dialog = await screen.findByRole('dialog', { name: action.confirm });
            fireEvent.click(within(dialog).getByRole('button', { name: action.accept }));
        }
        const write = await complete();
        if (action.button === 'Restore Config') {
            expect(write.postData()).toBe(serverConfiguration);
            expect(Object.fromEntries(new URL(write.url()).searchParams)).toEqual({ deploy: 'true', overwriteConfigMap: 'false' });
        } else if (action.button === 'Send Test Email') {
            expect(write.postDataJSON()).toEqual({ properties: { property: [
                { '@name': 'port', $: '' }, { '@name': 'encryption', $: 'none' }, { '@name': 'host', $: '' },
                { '@name': 'timeout', $: '' }, { '@name': 'authentication', $: 'false' }, { '@name': 'username', $: '' },
                { '@name': 'password', $: '' }, { '@name': 'toAddress', $: '' }, { '@name': 'fromAddress', $: '' },
            ] } });
        } else expect(write.postData()).toBeNull();
    });
}
