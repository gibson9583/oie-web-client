import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen } from '@testing-library/react';

export const labels = (group = '') => Array.from(document.querySelectorAll(
    (group ? `.cmdk-opt[data-group="${group}"]` : '.cmdk-opt') + ' .cmdk-label'), option => option.textContent);

export async function click(element: HTMLElement) {
    expect(isInaccessible(element)).toBe(false);
    expect(element.closest(':disabled, [aria-disabled=true], [inert]')).toBeNull();
    await act(async () => { fireEvent.click(element); });
}

export function pressPaletteShortcut() {
    // Check that the shell consumed Ctrl+K even when access controls keep the palette closed.
    expect(fireEvent.keyDown(document.activeElement ?? document.body, { key: 'k', ctrlKey: true })).toBe(false);
}

export async function open() {
    await act(async () => { pressPaletteShortcut(); });
    await screen.findByRole('dialog', { name: 'Command palette' });
}

const paletteInput = () => screen.getByRole('combobox', { name: 'Search views, channels, templates and commands' });

export async function close() {
    await act(async () => { fireEvent.keyDown(paletteInput(), { key: 'Escape' }); });
    expect(document.querySelector('.cmdk')).toBeNull();
}

export function search(value: string) {
    const query = paletteInput();
    expect(query.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(query, { target: { value } });
}

export async function activate(hint: string) {
    const option = screen.getByText(hint, { selector: '.cmdk-hint' }).closest<HTMLElement>('.cmdk-opt')!;
    await click(option);
}
