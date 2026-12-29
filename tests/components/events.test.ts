// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, visible } from './message-actions.js';

test('Shift+Enter opens column actions without sorting Events', async () => {
    await mountApp('/events');
    await visible('Server startup');
    const header = screen.getByRole('columnheader', { name: /^Name/ });
    const sort = header.getAttribute('aria-sort');
    expect(fireEvent.keyDown(header, { key: 'Enter', shiftKey: true })).toBe(false);
    await screen.findByRole('menuitem', { name: 'Restore Default' });
    expect(screen.getByRole('columnheader', { name: /^Name/ }).getAttribute('aria-sort')).toBe(sort);
});

test('Events lists results and shows detail on selection', async () => {
    await mountApp('/');
    await visible('Demo Started');
    await click('Events');
    await screen.findByRole('button', { name: 'Export All Events' });
    expect(location.pathname).toBe('/events');
    const startup = await visible('Server startup');
    await visible('Channel deploy failed');
    const prompt = 'Select an event to view its details.';
    await visible(prompt);
    fireEvent.click(startup);
    expect(screen.queryByText(prompt)).toBeNull();
    await visible('101');
});
