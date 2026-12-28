// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { press, visibleField } from './editor-controls.js';
import { button, bundled, show, visible } from './admin-actions.js';

async function expectBlockedBoot() {
    expect(visible(await screen.findByRole('alert')).textContent).toContain('Unable to load access controls');
}

for (const extension of [false, true]) {
    test(`Web Support discovery retries a temporary ${extension ? 'extension' : 'native'} failure`, async () => {
        let unavailable = true;
        let probes = 0;
        const endpoint = extension ? '/extensions/websupport' : '';
        const { api } = await mountApp('/dashboard', { plugins: bundled, fixtures: {
            'GET /webplugins': { __status: 404 },
            [`GET ${endpoint}/webplugins`]: () => { probes++; return unavailable ? { __status: 503 } : []; },
            [`POST ${endpoint}/javascript/_validate`]: { error: '' },
        } });
        await visibleField('.shell');
        await expectBlockedBoot();
        expect(probes).toBeGreaterThan(0);
        const validate = () => api.validateScript('return true;');
        const failure = await validate();
        expect(failure.ok).toBeNull();
        expect(failure.message).not.toContain('not installed');
        unavailable = false;
        expect(await validate()).toEqual({ ok: true });
    });
}

test('WAR mode: the status bar shows the engine identity, not the placeholder', async () => {
    await mountApp('/dashboard', { config: { engines: [{ name: 'This OIE server' }], deployment: 'war' }, plugins: bundled });
    const status = await visibleField('.statusbar');
    await waitFor(() => expect(status.textContent).toContain('Connected to: test - E2E Engine as admin'));
    expect(status.textContent).not.toContain('This OIE server');
    await show('Demo Started');
});

test('standalone: the engine identity is appended after the configured name', async () => {
    await mountApp('/dashboard', { config: { engines: [{ name: 'TEST' }] }, plugins: bundled });
    const status = await visibleField('.statusbar');
    await waitFor(() => expect(status.textContent).toContain('Connected to: TEST | test - E2E Engine as admin'));
    await show('Demo Started');
});

test('warns when the engine has neither web-support endpoint (plugin not installed)', async () => {
    await mountApp('/dashboard', { plugins: bundled, fixtures: {
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 }
    } });
    const warning = visible(await screen.findByRole('dialog'));
    expect(warning.textContent).toContain('The Web Support plugin is not installed on this engine');
    expect(warning.textContent).toContain('Install "websupport" from the Extensions page');
    await press(within(warning).getByText('Close', { selector: '.btn-primary' }));
    expect(warning.isConnected).toBe(false);
    await show('Demo Started');
});

test('a probe refused with 421 ENGINE_UNKNOWN is not reported as a missing plugin', async () => {
    await mountApp('/dashboard', { plugins: bundled, fixtures: {
        'GET /webplugins': { __status: 421, body: { error: 'ENGINE_UNKNOWN' } },
        'GET /extensions/websupport/webplugins': { __status: 421, body: { error: 'ENGINE_UNKNOWN' } }
    } });
    await expectBlockedBoot();
    expect(screen.queryByText('Demo Started')).toBeNull();
    expect(Array.from(document.querySelectorAll('.modal')).some(m => m.textContent.includes('Web Support plugin'))).toBe(false);
});

test('degrades cleanly when the engine has no /api/webplugins endpoint', async () => {
    await mountApp('/dashboard', { plugins: bundled });
    visible(await button('Dashboard'));
    await show('Demo Started');
});
