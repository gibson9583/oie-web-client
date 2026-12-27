// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, shown } from './channel-controls.js';

test('navigates to Channels and lists channels', async () => {
    await mountApp('/');
    await shown('Demo Started');
    await click('Channels');
    const tree = await screen.findByRole('treegrid');
    expect(location.pathname).toBe('/channels');
    await shown('Demo Started', tree);
    await shown('Demo Stopped', tree);
    await screen.findByRole('button', { name: 'New Channel' });
});
