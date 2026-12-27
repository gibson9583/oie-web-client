import { expect, vi } from 'vitest';
import { act } from '@testing-library/react';
import { gate } from '../extract/gate.js';

export function pendingRead() {
    const read = FileReader.prototype.readAsText;
    const pending = vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(() => {});
    return async (outcome = 'load') => {
        expect(pending).toHaveBeenCalledTimes(1);
        const reader = pending.mock.contexts[0] as FileReader;
        await act(async () => {
            if (outcome === 'error') reader.dispatchEvent(new ProgressEvent('error'));
            else await new Promise<void>(resolve => {
                reader.addEventListener('loadend', () => resolve(), { once: true });
                read.apply(reader, pending.mock.calls[0]);
            });
        });
    };
}

export function pendingPicker() {
    const picker = gate();
    const createWritable = vi.fn();
    vi.stubGlobal('showSaveFilePicker', async () => {
        await picker.hold();
        return { createWritable };
    });
    return {
        started: picker.started,
        async complete() {
            await act(async () => { picker.release(); });
            expect(createWritable).not.toHaveBeenCalled();
        },
    };
}
