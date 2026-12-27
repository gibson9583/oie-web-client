// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { shown } from './channel-controls.js';

async function missing(path: string, id: string) {
    await mountApp('/channels/' + id + path);
    await shown(new RegExp('Channel ' + id + ' was not found[.]'), await screen.findByRole('dialog'));
    await screen.findByText('Demo Started');
    expect(location.pathname).toBe('/channels');
}

test('a stale channel link reports the missing channel and returns to the list', () =>
    missing('/edit', 'deleted-channel'));

test('reloading an unsaved new channel transformer returns to the channel list', () =>
    missing('/transformer/0', 'lost-new-channel'));
