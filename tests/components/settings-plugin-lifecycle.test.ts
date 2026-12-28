// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { mountApp } from './app.jsx';
import { tab } from './editor-controls.js';
import { action, button, choose, dialog, fill, path, show, visible } from './admin-actions.js';
import type { SettingsPanel } from '../../web-administrator/client/core/platform.js';

type Context = Parameters<SettingsPanel['component']>[0];
interface Activation {
    ctx: Context;
    label: string;
    calls: number;
    edit(value: string): void;
    finish?(success: boolean): void;
}

const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const draft = (label: string) => screen.getByLabelText<HTMLInputElement>(label + ' draft');

async function setup() {
    const records: Activation[] = [];
    const labels = ['Review A', 'Review B'];
    const entry = '/plugins/settings-lifecycle/entry.js';
    let hidden: string[] = [];
    const controller = { checkTask: (group: string) => !group.startsWith('settings_')
        || labels.some(label => group === 'settings_' + label && !hidden.includes(label)) };
    vi.doMock(entry, () => ({ register(p: Platform) {
        p.setAuthorizationController(controller);
        for (const label of labels) {
            function Panel(context: Context) {
                const React = p.React;
                const activation = React.useRef(context);
                const [value, setValue] = React.useState('original');
                React.useEffect(() => {
                    const ctx = activation.current;
                    const record: Activation = {
                        ctx, label, calls: 0, edit(text) { setValue(text); ctx.markDirty(); },
                    };
                    records.push(record);
                    const save = async () => {
                        record.calls++;
                        const success = await new Promise<boolean>(resolve => { record.finish = resolve; });
                        if (success) ctx.markClean();
                        return success;
                    };
                    ctx.setSave(save);
                    ctx.setTasks(label + ' Tasks', [p.ui.taskButton('Save ' + label, 'save', save)]);
                    return () => ctx.setSave(null);
                }, []);
                return React.createElement('input', {
                    'aria-label': label + ' draft', value, onChange: (event: { target: HTMLInputElement }) => setValue(event.target.value),
                });
            }
            p.registerSettingsPanel({ label, component: Panel });
        }
    } }));
    const { platform } = await mountApp('/settings?tab=Review%20A', {
        plugins: [{ id: 'settings-lifecycle', entry }], fixtures: { 'GET /webplugins': [] },
    });
    const hide = async (next: string[]) => {
        hidden = next;
        await act(async () => { platform.setAuthorizationController(controller); });
    };
    const latest = (label: string) => records.filter(record => record.label === label).at(-1)!;
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Review A draft' })).value).toBe('original');
    visible(await button('Save Review A'));
    return { hide, latest, original: latest('Review A') };
}

async function leave(destination: 'route' | 'tab') {
    if (destination === 'route') await action('Dashboard');
    else fireEvent.mouseDown(visible(screen.getByRole('tab', { name: 'Review B' })), { button: 0 });
    visible(await dialog('Unsaved Changes'));
}

async function save(record: Activation) {
    await choose('Unsaved Changes', 'Save Changes');
    await waitFor(() => expect(record.calls).toBe(1));
}

async function finish(record: Activation, success = true) {
    await act(async () => { record.finish!(success); });
}

test('a current plugin save keeps the draft on failure', async () => {
    const { original } = await setup();
    fill(draft('Review A'), 'current draft');
    await leave('route');
    await save(original);
    await finish(original, false);
    expect(visible(draft('Review A')).value).toBe('current draft');
    expect(dirty()).toBe(true);
});

test('a removed panel save cannot discard the fallback tab draft or permit route departure', async () => {
    const { original, hide } = await setup();
    fill(draft('Review A'), 'first draft');
    await leave('route');
    await save(original);
    await hide(['Review A']);
    fill(draft('Review B'), 'replacement draft');
    expect(dirty()).toBe(true);
    await finish(original);
    expect(draft('Review B').value).toBe('replacement draft');
    expect(path()).toMatch(/\/settings\?/);
    expect(dirty()).toBe(true);
});

for (const destination of ['route', 'tab'] as const) {
    test(`${destination} prompt from a removed panel cannot discard a new activation with the same label`, async () => {
        const { original, hide, latest } = await setup();
        fill(draft('Review A'), 'first draft');
        await leave(destination);
        await hide(['Review A']);
        expect(draft('Review B').value).toBe('original');
        await hide(['Review B']);
        expect(draft('Review A').value).toBe('original');
        await hide([]);
        const replacement = latest('Review A');
        expect(replacement).not.toBe(original);
        act(() => replacement.edit('recovered draft'));
        await choose('Unsaved Changes', "Don't Save");
        expect(draft('Review A').value).toBe('recovered draft');
        expect(dirty()).toBe(true);
        expect(original.calls).toBe(0);
        expect(replacement.calls).toBe(0);
    });

    test(`${destination} save completion cannot leave a later activation with the same label`, async () => {
        const { original, hide, latest } = await setup();
        fill(draft('Review A'), 'first draft');
        await leave(destination);
        await save(original);
        await hide(['Review A']);
        expect(draft('Review B').value).toBe('original');
        await hide([]);
        await tab('Review A');
        fill(draft('Review A'), 'second activation draft');
        const replacement = latest('Review A');
        expect(replacement).not.toBe(original);
        await finish(original);
        expect(draft('Review A').value).toBe('second activation draft');
        expect(dirty()).toBe(true);
        expect(replacement.calls).toBe(0);
    });
}

for (const departure of ['tab', 'view'] as const) {
    test(`late plugin callbacks after ${departure} departure cannot replace current tasks, save or dirty state`, async () => {
        const { original, latest } = await setup();
        let label = 'Review B';
        if (departure === 'tab') await tab('Review B');
        else {
            await action('Dashboard');
            await show('Demo Started');
            expect(screen.queryByRole('tab', { name: 'Review A' })).toBeNull();
            await action('Settings');
            label = 'Review A';
        }
        expect((await screen.findByRole<HTMLInputElement>('textbox', { name: label + ' draft' })).value).toBe('original');
        visible(await button('Save ' + label));
        const current = latest(label);
        await act(async () => {
            const { ctx } = original;
            ctx.markDirty();
            ctx.setSave(null);
            ctx.setTasks('Departed Tasks', [ctx.platform.ui.h('button', 'Departed action')]);
        });
        expect(dirty()).toBe(false);
        visible(await button('Save ' + label));
        expect(screen.queryByRole('button', { name: 'Departed action' })).toBeNull();
        fill(draft(label), 'current draft');
        act(() => original.ctx.markClean());
        expect(dirty()).toBe(true);
        await leave('route');
        await save(current);
        expect(original.calls).toBe(0);
        await finish(current, false);
        expect(draft(label).value).toBe('current draft');
        expect(dirty()).toBe(true);
    });
}
