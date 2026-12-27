import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';

export function plugins(...ids: string[]) {
    return ids.map(id => ({ id, version: '1.0.0', entry: `/plugins/${id}/web/plugin.js` }));
}

export async function press(control: HTMLElement) {
    expect(isInaccessible(control) || control.matches(':disabled, [aria-disabled=true]')).toBe(false);
    await act(async () => { fireEvent.click(control); });
}

export async function tab(name: string) {
    const control = await screen.findByRole('tab', { name });
    fireEvent.mouseDown(control, { button: 0 });
    await press(control);
}

export function visibleField<T extends HTMLElement = HTMLInputElement>(selector: string) {
    return waitFor(() => {
        const field = document.querySelector<T>(selector);
        expect(field).toBeTruthy();
        expect(isInaccessible(field!)).toBe(false);
        return field!;
    });
}

export async function mapVariable(target: HTMLElement) {
    fireEvent.contextMenu(target);
    await press(await screen.findByRole('menuitem', { name: 'Map to Variable' }));
    const dialog = await screen.findByRole('dialog', { name: 'Select An Option' });
    await press(within(dialog).getByRole('button', { name: 'No' }));
}
