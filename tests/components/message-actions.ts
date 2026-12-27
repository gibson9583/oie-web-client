import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { press } from './editor-controls.js';

export const dialog = (name: string) => screen.findByRole('dialog', { name });
export const cell = (name: string) => screen.findByRole('cell', { name });

export async function click(name: string, root = document.body) {
    const button = await waitFor(() => {
        const action = within(root).getByRole('button', { name });
        expect(action.matches(':disabled')).toBe(false);
        return action;
    });
    await act(async () => { fireEvent.click(button); });
}

export async function dismiss(name = 'Error') {
    const close = within(await dialog(name)).getAllByRole('button', { name: 'Close' }).at(-1)!;
    await press(close);
}

export function fill(field: HTMLElement, value: string) {
    expect(isInaccessible(field) || field.matches(':disabled, [readonly]')).toBe(false);
    fireEvent.input(field, { target: { value } });
    fireEvent.change(field, { target: { value } });
}

export async function visible(text: string | RegExp, root = document.body) {
    const label = await within(root).findByText(text);
    expect(isInaccessible(label)).toBe(false);
    return label;
}
