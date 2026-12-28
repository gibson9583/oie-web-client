// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, visible } from './message-actions.js';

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
