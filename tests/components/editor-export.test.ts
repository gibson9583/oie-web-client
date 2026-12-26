// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { exportFixtures, surfaces } from '../../e2e/editor-export-fixtures.js';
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
