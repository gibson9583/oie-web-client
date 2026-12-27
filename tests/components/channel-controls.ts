import { expect } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { press } from './editor-controls.js';

export { plugins, press, tab, visibleField } from './editor-controls.js';

export const modal = (name: string | RegExp) => screen.findByRole('dialog', { name });
export const route = (path: RegExp) => waitFor(() => expect(location.pathname + location.search).toMatch(path));
export const dirty = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

export async function click(name: string | RegExp, root = document.body) {
    await press((await within(root).findAllByRole('button', { name }))[0]);
}

export async function close(root: HTMLElement) {
    await press(within(root).getAllByRole('button', { name: 'Close' }).at(-1)!);
}

export async function dismiss(name: string, ...messages: string[]) {
    const dialog = await modal(name);
    for (const text of messages) expect(dialog.textContent).toContain(text);
    await close(dialog);
}

export async function shown(text: string | RegExp, root = document.body) {
    const node = await within(root).findByText(text);
    expect(isInaccessible(node)).toBe(false);
    return node;
}

export function change(control: HTMLElement, value: string) {
    expect(isInaccessible(control) || control.matches(':disabled, [readonly]')).toBe(false);
    if (control instanceof HTMLSelectElement) expect(Array.from(control.options, o => o.value)).toContain(value);
    fireEvent.change(control, { target: { value } });
}

export async function check(control: HTMLElement, checked = true) {
    expect(control).toBeInstanceOf(HTMLInputElement);
    if ((control as HTMLInputElement).checked !== checked) await press(control);
    expect((control as HTMLInputElement).checked).toBe(checked);
}
