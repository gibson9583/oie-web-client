// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { mountApp } from './app.jsx';
import { visible } from './message-actions.js';

test('defaults to normal, which is the baseline the rest of the app is drawn at', async () => {
    await mountApp('/dashboard');
    await visible('Demo Started');
    expect(document.documentElement.dataset.tableDensity).toBe('normal');
});
