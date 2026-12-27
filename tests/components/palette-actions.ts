import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen } from '@testing-library/react';

export const labels = (group = '') => Array.from(document.querySelectorAll(
    (group ? `.cmdk-opt[data-group="${group}"]` : '.cmdk-opt') + ' .cmdk-label'), option => option.textContent);

export async function click(element: HTMLElement) {
    expect(isInaccessible(element)).toBe(false);
    expect(element.closest(':disabled, [aria-disabled=true], [inert]')).toBeNull();
    await act(async () => { fireEvent.click(element); });
}

export async function open() {
    await act(async () => { fireEvent.keyDown(document, { key: 'k', ctrlKey: true }); });
    await screen.findByRole('dialog', { name: 'Command palette' });
}

export function search(value: string) {
    const query = screen.getByRole('combobox', { name: 'Search views, channels, templates and commands' });
    expect(query.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(query, { target: { value } });
}

export async function activate(hint: string) {
    const option = screen.getByText(hint, { selector: '.cmdk-hint' }).closest<HTMLElement>('.cmdk-opt')!;
    await click(option);
}
