// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import type { Platform, SettingsPanel } from '../../web-administrator/client/core/platform.js';
import { mountApp } from './app.jsx';

type Context = Parameters<SettingsPanel['component']>[0];
interface Activation {
    ctx: Context;
    calls: number;
    edit(value: string): void;
    finish?(success: boolean): void;
}

const entry = '/plugins/settings-rbac-integration/entry.js';
afterEach(() => { vi.doUnmock(entry); });

const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const draft = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Merge A draft' });

function fill(value: string) {
    const input = draft();
    expect(input.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(input, { target: { value } });
}

async function setup() {
    const records: Activation[] = [];
    const labels = ['Merge A', 'Merge B'];
    let allowed = labels;
    const controller = { checkTask: (group: string) => !group.startsWith('settings_')
        || allowed.some(label => group === 'settings_' + label) };
    vi.doMock(entry, () => ({ register(p: Platform) {
        p.setAuthorizationController(controller);
        for (const label of labels) {
            function Panel(ctx: Context) {
                const React = p.React;
                const [value, setValue] = React.useState('original');
                React.useEffect(() => {
                    const record: Activation = {
                        ctx, calls: 0, edit(text) { setValue(text); ctx.markDirty(); },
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
                }, [ctx]);
                return React.createElement('input', {
                    'aria-label': label + ' draft', value, onChange: (event: { target: HTMLInputElement }) => setValue(event.target.value),
                });
            }
            p.registerSettingsPanel({ label, component: Panel });
        }
    } }));
    const { platform, store } = await mountApp('/settings?tab=Merge%20A', {
        plugins: [{ id: 'settings-rbac-integration', entry }], fixtures: { 'GET /webplugins': [] },
    });
    const allow = async (next: string[]) => {
        allowed = next;
        await act(async () => { platform.setAuthorizationController(controller); });
    };
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Merge A draft' })).value).toBe('original');
    const original = records.at(-1)!;
    fill('departing draft');
    const recover = async (prompt: boolean) => {
        await allow([]);
        const heading = await screen.findByRole('heading', { name: 'Access denied', hidden: prompt });
        expect(heading.hidden).toBe(false);
        if (!prompt) expect(document.querySelectorAll('.view-tasks button')).toHaveLength(0);
        expect(dirty()).toBe(false);
        expect(store.getState('navGuard') ?? null).toBeNull();
        await allow(labels);
        expect(screen.getByLabelText<HTMLInputElement>('Merge A draft').value).toBe('original');
        const replacement = records.at(-1)!;
        expect(replacement).not.toBe(original);
        if (prompt) act(() => replacement.edit('recovered draft'));
        else fill('recovered draft');
        return replacement;
    };
    return { original, recover };
}

async function leave(destination: 'route' | 'tab') {
    if (destination === 'route') fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    else {
        const tab = screen.getByRole('tab', { name: 'Merge B' });
        fireEvent.mouseDown(tab, { button: 0 });
        fireEvent.click(tab);
    }
    const prompt = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
    return async (name: string) => {
        const button = within(prompt).getByRole('button', { name });
        expect(button.matches(':disabled')).toBe(false);
        await act(async () => { fireEvent.click(button); });
    };
}

function expectRecovered() {
    expect(location.pathname + location.search).toMatch(/^\/settings\?/);
    expect(draft().value).toBe('recovered draft');
    expect(dirty()).toBe(true);
}

for (const destination of ['route', 'tab'] as const) {
    test(`${destination} prompt cannot discard a recovered Settings tree after all sections are revoked`, async () => {
        const { original, recover } = await setup();
        const choose = await leave(destination);
        const replacement = await recover(true);
        await choose("Don't Save");
        expectRecovered();
        expect(original.calls).toBe(0);
        expect(replacement.calls).toBe(0);
    });

    for (const success of [false, true]) {
        test(`${destination} save ${success ? 'success' : 'failure'} cannot alter recovered Settings after all sections are revoked`, async () => {
            const { original, recover } = await setup();
            await (await leave(destination))('Save Changes');
            expect(original.calls).toBe(1);
            const replacement = await recover(false);
            await act(async () => {
                const { ctx } = original;
                ctx.setTasks('Stale Tasks', [ctx.platform.ui.h('button', 'Stale action')]);
                ctx.setSave(null);
                ctx.markClean();
                original.finish!(success);
            });
            expectRecovered();
            expect(isInaccessible(screen.getByRole('button', { name: 'Save Merge A' }))).toBe(false);
            expect(screen.queryByRole('button', { name: 'Stale action' })).toBeNull();
            expect(replacement.calls).toBe(0);
            await (await leave('route'))('Cancel');
            expect(draft().value).toBe('recovered draft');
        });
    }
}
