import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { CASES, makeChannel } from '../../e2e/connector-fixtures.js';
import { bundled } from './admin-actions.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { click, fill } from './channel-import.js';
import { press, tab, visibleField } from './editor-controls.js';

export async function editor(channel: any, route = 'edit', fixtures = {}, plugins = bundled as object[]) {
    const writes: EngineRequest[] = [];
    const app = await mountApp(`/channels/${channel.id}/${route}`, {
        plugins, fixtures: {
            [`GET /channels/${channel.id}`]: () => ({ channel }),
            [`PUT /channels/${channel.id}`]: (request: EngineRequest) => {
                writes.push(request);
                channel = request.postDataJSON().channel;
                return true;
            },
            ...fixtures,
        },
    });
    async function save() {
        const index = writes.length;
        await click(route === 'edit' ? 'Save Changes' : 'Save Channel');
        await waitFor(() => expect(writes).toHaveLength(index + 1));
        return writes[index].postDataJSON().channel;
    }
    return { ...app, writes, save };
}

export function connector(name: string, overrides = {}): { transportName: string; properties: Record<string, any> } {
    return { transportName: name, properties: { ...CASES.find(c => c.name === name)!.properties(), ...overrides } };
}

export async function showPanel(name: string) {
    const source = CASES.find(c => c.name === name)!.mode === 'SOURCE';
    await tab(source ? 'Source' : 'Destinations');
    if (!source) await press((await screen.findAllByRole('cell', { name }))[0]);
    await visibleField('.cform-section');
}

export async function openPanel(name: string, overrides = {}, fixtures = {}, rename = '') {
    const source = CASES.find(c => c.name === name)!.mode === 'SOURCE';
    const channel = makeChannel('panel-test', { [source ? 'source' : 'destination']: connector(name, overrides) });
    const app = await editor(channel, 'edit', fixtures);
    if (rename) fill(await visibleField('.panel input[type=text]'), rename);
    await showPanel(name);
    return app;
}

export const field = (key: string) => document.querySelector<HTMLInputElement>(`[data-fkey="${key}"]`)!;
export const radio = (key: string, name: string) => within(field(key)).getByRole<HTMLInputElement>('radio', { name });
export const choose = async (key: string, name: string) => {
    const control = radio(key, name);
    if (!control.checked) await press(control);
    expect(radio(key, name).checked).toBe(true);
};

export async function select(input: HTMLSelectElement, value: string) {
    expect(isInaccessible(input) || input.matches(':disabled')).toBe(false);
    const option = Array.from(input.options).find(option => option.value === value);
    expect(option?.disabled).toBe(false);
    expect(option!.closest('optgroup[disabled]')).toBeNull();
    await act(async () => { fireEvent.change(input, { target: { value } }); });
}

export function combo(key: string) {
    const control = document.querySelector<HTMLSelectElement>(`select[data-fkey="${key}"]`)!;
    expect(isInaccessible(control)).toBe(false);
    return control;
}
