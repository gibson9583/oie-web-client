// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { readbackFixture } from '../../e2e/wizard-readback-fixtures.js';
import { mountApp } from './app.jsx';
import { at, click, fill } from './channel-import.js';
import { plugins, press, tab, visibleField } from './editor-controls.js';

for (const surface of ['classic', 'wizard', 'transformer']) for (const leave of [false, true]) for (const expire of [false, true]) {
    if (!leave && expire && surface === 'wizard') continue;
    test(`${surface} ${leave ? 'save before leaving' : 'save'} ${expire ? 'stops after idle logout during readback' : 'continues after an ordinary readback failure'}`, async () => {
        const { fixtures, count, events, release, writes } = readbackFixture(expire);
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame'] });
        await mountApp('/channels/readback-session/guided', { fixtures, plugins: plugins('connector-vm', 'transformer-steps') });
        try {
            await screen.findByRole('button', { name: 'Next' });
            fill(await visibleField('.view-body input'), 'Readback session boundary');
            await click('Next');
            const library = (await screen.findAllByRole('checkbox'))[0] as HTMLInputElement;
            if (!library.checked) await press(library);
            expect(library.checked).toBe(true);
            await tab('Deploy/Start Dependencies');
            await press((await screen.findAllByRole('button', { name: 'Add channel' }))[0]);
            const modal = within(await visibleField('.modal'));
            await press(await modal.findByRole('checkbox', { name: 'Prerequisite' }));
            await press(modal.getByRole('button', { name: /^Add/ }));
            if (surface !== 'wizard') {
                await click('Classic editor');
                await screen.findByRole('tab', { name: 'Source' });
                await act(async () => { await vi.advanceTimersToNextFrame(); });
                await waitFor(() => expect(screen.getByRole('banner').textContent).toContain('Edit Channel - Readback session boundary'));
                if (surface === 'transformer') {
                    await tab('Source');
                    await press(await screen.findByRole('button', { name: /^Edit Transformer/ }));
                    await screen.findByRole('button', { name: 'Save Channel' });
                }
            }
            if (leave) {
                await click('Dashboard');
                await click(surface === 'wizard' ? 'Save' : 'Save Changes', (await screen.findAllByRole('dialog')).at(-1)!);
            } else if (surface === 'wizard') {
                for (let step = 0; step < 5; step++) await click('Next');
                await click('Save & Deploy', screen.getByRole('main'));
            } else await click(surface === 'transformer' ? 'Save Channel' : 'Save Changes');
            await waitFor(() => expect(events).toContain('readback-held'));
            if (expire) {
                await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
                await screen.findByRole('button', { name: 'Sign in' });
                expect(count('revocation-request')).toBe(1);
                expect(document.querySelector('.shell')).toBeNull();
            }
            await act(async () => release());
            expect(events).toContain('readback-released');
            expect(count('channel-accepted')).toBe(1);
            if (expire) {
                expect(writes()).toEqual({ libraryWrites: 0, graphWrites: 0, deploys: 0 });
                expect(screen.queryByRole('dialog')).toBeNull();
                expect(document.querySelector('.toast-msg')).toBeNull();
                expect(location.href).toMatch(/\/$/);
            } else {
                if (leave || surface === 'wizard') {
                    await at(/\/dashboard$/);
                    await screen.findByText('Demo Started');
                }
                expect(writes()).toEqual({ libraryWrites: 1, graphWrites: 1, deploys: !leave && surface === 'wizard' ? 1 : 0 });
            }
        } finally {
            release();
        }
    });
}
