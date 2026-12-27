// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { exportFixtures, surfaces } from '../../e2e/editor-export-fixtures.js';
import { click } from './channel-import.js';
import { press } from './editor-controls.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';

// In jsdom the dynamic vendor URL is HTTP. Resolve it to the same library
// that builds the served bundle, keeping ZIP assembly in the real handler.
vi.doMock(new URL('/web-administrator/client/vendor/zipjs.min.js', location.href).href, () => import('@zip.js/zip.js'));

for (const surface of surfaces) {
    if (['alert list', 'channel editor XML', 'transformer JSON'].includes(surface.name)) continue;

    for (const outcome of ['failure', 'expiry']) {
        const effect = outcome === 'expiry' ? 'stops quietly after logout during the picker' : 'preserves failure handling';
        test(`${surface.name} export ${effect}`, async () => {
            vi.stubGlobal('Blob', Blob); // jsdom lacks Blob.arrayBuffer required by zip.js
            const xml = vi.fn();
            const createWritable = vi.fn(async () => { throw new Error('synthetic file failure'); });
            let release!: () => void;
            const picked = new Promise<void>(resolve => { release = resolve; });
            const picker = vi.fn(async () => {
                await picked;
                return { createWritable };
            });
            vi.stubGlobal('showSaveFilePicker', picker);
            const { expire } = await mountApp(surface.path, { fixtures: exportFixtures(xml) });
            if (surface.name === 'all alerts') await screen.findByText('Error Alert');
            if (surface.select) {
                const [row] = await screen.findAllByText(surface.select);
                if (surface.menu) fireEvent.contextMenu(row);
                else fireEvent.click(row);
            }
            if (surface.destination) {
                const tab = await screen.findByRole('tab', { name: 'Destinations' });
                fireEvent.mouseDown(tab, { button: 0 });
                fireEvent.click(tab);
                fireEvent.click(await screen.findByRole('cell', { name: 'Channel Writer' }));
            }
            if (surface.menu) {
                fireEvent.click(within(await screen.findByRole('menu')).getByText(surface.task));
            } else {
                fireEvent.click(await screen.findByRole('button', { name: surface.task }));
            }
            await expect.poll(() => picker.mock.calls.length).toBe(1);
            const readsBefore = xml.mock.calls.length;
            if (outcome === 'expiry') await expire();
            await act(async () => { release(); await picked; });

            if (outcome === 'expiry') {
                expect(xml).toHaveBeenCalledTimes(readsBefore);
                expect(createWritable).not.toHaveBeenCalled();
                expect(document.querySelector('[role=dialog], .toast-msg')).toBeNull();
            } else {
                expect((await screen.findByRole('dialog', { name: 'Error' })).textContent).toContain('synthetic file failure');
                expect(createWritable).toHaveBeenCalledTimes(1);
            }
            expect(picker).toHaveBeenCalledTimes(1);
        });
    }
}

for (const expired of [false, true]) {
    test(`channel export library lookup ${expired ? 'cannot start a picker after logout' : 'still permits export when unavailable'}`, async () => {
        const pending = gate();
        const write = vi.fn();
        const picker = vi.fn(async () => ({
            createWritable: async () => ({ write, close: async () => {}, abort: async () => {} }),
        }));
        vi.stubGlobal('showSaveFilePicker', picker);
        let reads = 0;
        const { expire } = await mountApp('/channels', { fixtures: {
            'GET /codeTemplateLibraries': async () => {
                await pending.hold();
                return { __status: 503, body: 'linked libraries unavailable' };
            },
            'GET /channels/c-started': () => { reads++; return '<channel><id>c-started</id></channel>'; },
        } });
        try {
            await press(await screen.findByText('Demo Started'));
            await click('Export Channel');
            await pending.started;
            if (expired) await expire();
            await act(async () => pending.release());
            if (expired) {
                expect(picker).not.toHaveBeenCalled();
                expect(reads).toBe(0);
                expect(screen.queryByRole('dialog')).toBeNull();
            } else {
                await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
                expect(reads).toBe(1);
                expect(isInaccessible(await screen.findByText(/Could not check linked code template libraries\. Exporting without them\.\s+HTTP 503\. "?linked libraries unavailable/))).toBe(false);
            }
        } finally { pending.release(); }
    });
}
