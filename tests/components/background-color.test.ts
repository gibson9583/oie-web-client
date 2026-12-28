// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { mountApp } from './app.jsx';

const AWT = '<awt-color>\n  <red>255</red>\n  <green>136</green>\n  <blue>0</blue>\n  <alpha>255</alpha>\n</awt-color>';

async function rail(color: string) {
    await mountApp('/', { fixtures: { 'GET /users/1/preferences/backgroundColor': color } });
    await waitFor(() => expect(document.querySelector('.server-chip')?.textContent).toContain('v4.6.0'));
    await screen.findByText('Demo Started');
    return document.documentElement.style.getPropertyValue('--rail-bg').trim();
}

test('a saved backgroundColor override is applied on login', async () => {
    expect(await rail(AWT)).not.toBe('');
});

test('no override falls back to server default (chrome not user-tinted)', async () => {
    expect(await rail('')).toBe('');
});
