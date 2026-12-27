import { expect } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { visible } from './message-actions.js';

export function selectAnyConnector() {
    const control = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Connector' });
    const option = within(control).getByRole<HTMLOptionElement>('option', { name: 'Any' });
    expect(control.matches(':disabled')).toBe(false);
    expect(option.disabled).toBe(false);
    expect(option.value).toBe('');
    fireEvent.change(control, { target: { value: '' } });
    expect(control.selectedOptions[0]).toBe(option);
}

export async function toggleConnectors(root: HTMLElement, action: 'Select All' | 'Deselect All') {
    const link = await visible(action, root);
    link.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(link);
}
