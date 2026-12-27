// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click } from './message-actions.js';
import { CID, MID, FIXTURES } from '../../e2e/dicom-viewer-fixtures.js';
import { openTab, viewerPlugin } from './attachment-viewers.js';

for (const outcome of ['expiry', 'unmount', 'picker-cancel']) {
    test(`Save DICOM ${outcome} settles without stale dialogs or unhandled rejection`, async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
            putImageData() {}, clearRect() {}, drawImage() {},
        } as unknown as CanvasRenderingContext2D);
        const pending = gate();
        const write = vi.fn();
        const picker = vi.fn(async () => {
            if (outcome === 'picker-cancel') throw new DOMException('Cancelled', 'AbortError');
            await pending.hold();
            return { createWritable: async () => ({ write, close: vi.fn(), abort: vi.fn() }) };
        });
        vi.stubGlobal('showSaveFilePicker', picker);
        const { expire } = await mountApp(`/messages/${CID}`, { fixtures: FIXTURES, plugins: [viewerPlugin('dicom')] });
        fireEvent.click(await cell(MID));
        await openTab('Attachments');
        await screen.findByRole('button', { name: 'Fit' });
        try {
            await click('Save DICOM');
            expect(picker).toHaveBeenCalledTimes(1);
            if (outcome !== 'picker-cancel') {
                await pending.started;
                if (outcome === 'expiry') await expire();
                else {
                    await openTab('Raw');
                    expect(screen.queryByRole('button', { name: 'Save DICOM' })).toBeNull();
                }
                await act(async () => pending.release());
            }
            expect(screen.queryByRole('dialog')).toBeNull();
            expect(write).not.toHaveBeenCalled();
        } finally { pending.release(); }
    });
}
