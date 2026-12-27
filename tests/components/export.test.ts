// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { CID, MESSAGE, messagePath, detailPath, attachment, attachmentFixtures } from '../../e2e/export-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press, tab } from './editor-controls.js';

vi.doMock(new URL('/web-administrator/client/vendor/zipjs.min.js', location.href).href, () => import('@zip.js/zip.js'));

const route = '/messages/' + CID;
const results = { list: { message: [MESSAGE] } };
const xml = `<message><messageId>${MESSAGE.messageId}</messageId></message>`;

function installPicker(mode: 'pending' | 'pending-stream' | 'pending-write' | 'pending-close' | 'save' | 'cancel') {
    const stage = gate();
    const write = vi.fn(async (_blob: Blob) => { if (mode === 'pending-write') await stage.hold(); });
    const abort = vi.fn(async () => {});
    const committed = vi.fn();
    const close = vi.fn(async () => {
        if (mode === 'pending-close') await stage.hold();
        committed();
    });
    const createWritable = vi.fn(async () => {
        if (mode === 'pending-stream') await stage.hold();
        return { write, close, abort };
    });
    const picker = vi.fn(async () => {
        if (mode === 'cancel') throw new DOMException('Picker cancelled', 'AbortError');
        if (mode === 'pending') await stage.hold();
        return { createWritable };
    });
    vi.stubGlobal('showSaveFilePicker', picker);
    return { stage, picker, createWritable, write, close, abort, committed };
}

async function openExport(fixtures: Record<string, unknown> = {}, server = false) {
    const searches: string[] = [];
    const app = await mountApp(route, { fixtures: {
        [`GET ${messagePath}`]: (request: EngineRequest) => {
            if (new URL(request.url()).searchParams.get('limit') === '100') searches.push(request.url());
            return results;
        },
        [`GET ${detailPath}`]: xml,
        [`POST ${messagePath}/_export`]: { long: 1 },
        ...fixtures,
    } });
    await screen.findByText(MESSAGE.messageId);
    await press(screen.getByRole('button', { name: 'Export Results' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Export Results' }));
    if (server) {
        await press(dialog.getByRole('radio', { name: 'Server' }));
        const path = dialog.getByPlaceholderText('/path/accessible/by/server');
        expect(path.matches(':disabled, [readonly]')).toBe(false);
        fireEvent.input(path, { target: { value: '/tmp/message-export-fixture' } });
    }
    const submit = dialog.getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    const before = searches.length;
    return {
        submit, dialog, requests: app.requests,
        searches: () => searches.slice(before),
        writes: () => app.requests.filter(r => r.method !== 'GET').map(r => r.method + ' ' + r.path),
        async end(action: string, stage: ReturnType<typeof gate>) {
            try {
                await stage.started;
                if (action === 'expiry') await app.expire();
                else fireEvent.click(dialog.getByRole('button', { name: action }));
            } finally { await act(async () => stage.release()); }
            expect(screen.queryAllByRole('dialog')).toHaveLength(0);
            if (action === 'expiry') expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
        },
    };
}

const audit = 'POST /api/channels/_auditExportMessages';
for (const [server, end] of [[false, 'Cancel'], [true, 'Cancel'], [true, 'Close'], [false, 'expiry']] as const) {
    test(`Export Results ${server ? 'server' : 'computer'} ${end} during audit prevents late work (200)`, async () => {
        const { picker } = installPicker('cancel');
        const pending = gate();
        const form = await openExport({
            'POST /channels/_auditExportMessages': async () => { await pending.hold(); return { __status: 200 }; },
        }, server);
        act(() => { form.submit.click(); form.submit.click(); });
        await pending.started;
        expect(form.submit.disabled).toBe(true);
        expect(form.writes()).toEqual([audit]);
        await form.end(end, pending);
        expect(picker).not.toHaveBeenCalled();
        expect(form.searches()).toEqual([]);
        expect(form.writes()).toEqual([audit]);
    });
}

for (const end of ['Cancel', 'expiry']) {
    test(`Export Results ${end} while the native picker is pending prevents data reads and writes`, async () => {
        const file = installPicker('pending');
        const form = await openExport();
        fireEvent.click(form.submit);
        await form.end(end, file.stage);
        expect(file.picker).toHaveBeenCalledTimes(1);
        expect(file.createWritable).not.toHaveBeenCalled();
        expect(file.write).not.toHaveBeenCalled();
        expect(form.searches()).toEqual([]);
        expect(form.writes()).toEqual([audit]);
    });

    test(`Export Results ${end} while message XML is pending does not request attachments or save a partial ZIP`, async () => {
        const file = installPicker('save');
        const pending = gate();
        const form = await openExport({
            [`GET ${detailPath}`]: async () => { await pending.hold(); return xml; },
            [`GET ${detailPath}/attachments`]: { list: {} },
        });
        const include = form.dialog.getByRole('checkbox', { name: 'Include Attachments' });
        fireEvent.click(include);
        expect((include as HTMLInputElement).checked).toBe(true);
        fireEvent.click(form.submit);
        await form.end(end, pending);
        expect(form.requests.filter(r => r.path.endsWith('/attachments'))).toHaveLength(0);
        expect(file.write).not.toHaveBeenCalled();
        expect(form.writes()).toEqual([audit]);
    });

    for (const mode of ['pending-stream', 'pending-write'] as const) {
        test(`Export Results ${end} during ${mode} aborts the owned file without committing or auditing success`, async () => {
            vi.stubGlobal('Blob', Blob);
            const file = installPicker(mode);
            const form = await openExport();
            fireEvent.click(form.submit);
            await form.end(end, file.stage);
            expect(file.abort).toHaveBeenCalledTimes(1);
            expect(file.write).toHaveBeenCalledTimes(mode === 'pending-write' ? 1 : 0);
            expect(file.close).not.toHaveBeenCalled();
            expect(form.writes()).toEqual([audit]);
        });
    }

    test(`Export Results ${end} during file commit records completion only through its original session`, async () => {
        vi.stubGlobal('Blob', Blob);
        const file = installPicker('pending-close');
        const form = await openExport();
        fireEvent.click(form.submit);
        await file.stage.started;
        expect(form.writes()).toEqual([audit]);
        await form.end(end, file.stage);
        expect(file.committed).toHaveBeenCalledTimes(1);
        expect(file.abort).not.toHaveBeenCalled();
        expect(file.write).toHaveBeenCalledTimes(1);
        expect(file.write.mock.calls[0][0].size).toBeGreaterThan(0);
        expect(form.writes()).toEqual(end === 'Cancel' ? [audit, audit + 'Success'] : [audit]);
        if (end === 'Cancel') {
            const body = String(form.requests.find(r => r.path.endsWith('_auditExportMessagesSuccess'))?.body);
            expect(body).toContain('<string>exportCount</string><string>1</string>');
            expect(body).toContain('<string>rootPath</string><string>My Computer</string>');
        }
    });
}

for (const status of [200, 401]) {
    test(`Export Results drops a late count (${status}) when the initiating session ends`, async () => {
        const pending = gate();
        const app = await mountApp(route, { fixtures: {
            [`GET ${messagePath}`]: { list: { message: Array.from({ length: 21 }, (_, i) => ({ ...MESSAGE, messageId: String(100 + i) })) } },
            [`GET ${messagePath}/count`]: async () => { await pending.hold(); return status === 401 ? { __status: 401 } : { long: 21 }; },
        } });
        await screen.findByRole('cell', { name: '100' });
        fireEvent.click(screen.getByRole('button', { name: 'Export Results' }));
        await pending.started;
        if (status === 200) await app.expire();
        await act(async () => pending.release());
        await screen.findByRole('button', { name: 'Sign in' });
        expect(screen.queryAllByRole('dialog')).toHaveLength(0);
    });
}

for (const mode of ['pending', 'pending-stream'] as const) {
    for (const expire of [false, true]) {
        test(`saveFile without a caller guard ${expire ? 'rejects expiry' : 'saves normally'} during ${mode}`, async () => {
            const file = installPicker(mode);
            const app = await mountApp(route);
            await screen.findByRole('button', { name: 'Export Results' });
            const { saveFile } = await import('../../web-administrator/client/core/ui.js');
            const saved = saveFile('session-owned.txt', 'text/plain', 'synthetic session-owned content');
            await file.stage.started;
            if (expire) await app.expire();
            file.stage.release();
            if (expire) await expect(saved).rejects.toThrow();
            else await expect(saved).resolves.toBeUndefined();
            expect(file.write).toHaveBeenCalledTimes(expire ? 0 : 1);
            expect(file.committed).toHaveBeenCalledTimes(expire ? 0 : 1);
            expect(file.abort).toHaveBeenCalledTimes(expire && mode === 'pending-stream' ? 1 : 0);
            expect(screen.queryAllByRole('dialog')).toHaveLength(0);
        });
    }
}

for (const outcome of ['picker-cancel', 'expiry-picker', 'expiry-content']) {
    test(`attachment export ${outcome} keeps the initiating session and reports only completed saves`, async () => {
        const file = installPicker(outcome === 'picker-cancel' ? 'cancel' : outcome === 'expiry-picker' ? 'pending' : 'save');
        const content = gate();
        const read = vi.fn(async () => { if (outcome === 'expiry-content') await content.hold(); return attachment; });
        const app = await mountApp(route, { fixtures: {
            ...attachmentFixtures,
            [`GET ${detailPath}/attachments/file-1`]: read,
        } });
        fireEvent.click(await screen.findByRole('cell', { name: MESSAGE.messageId }));
        const tab = await screen.findByRole('tab', { name: 'Attachments' });
        fireEvent.mouseDown(tab, { button: 0 });
        fireEvent.click(tab);
        const button = await screen.findByRole('button', { name: 'Export' });
        await act(async () => { fireEvent.click(button); });
        if (outcome !== 'picker-cancel') {
            const stage = outcome === 'expiry-content' ? content : file.stage;
            await stage.started;
            await app.expire();
            await act(async () => stage.release());
        }
        expect(file.picker).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(outcome === 'expiry-content' ? 1 : 0);
        expect(file.write).not.toHaveBeenCalled();
        expect(file.close).not.toHaveBeenCalled();
        expect(screen.queryAllByRole('dialog')).toHaveLength(0);
        expect(screen.queryByText('Attachment exported')).toBeNull();
    });
}

for (const expire of [false, true]) {
    test(`attachment export discovery ${expire ? 'stops after expiry' : 'opens its attachment selector'}`, async () => {
        const pending = gate();
        const app = await mountApp(route, { fixtures: {
            [`GET ${messagePath}`]: results,
            [`GET ${detailPath}/attachments`]: async () => {
                await pending.hold();
                return { list: { attachment: ['file-1', 'file-2'].map(id => ({ id, type: 'application/octet-stream' })) } };
            },
        } });
        fireEvent.contextMenu(await screen.findByRole('cell', { name: MESSAGE.messageId }));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Export Attachment' }));
        await pending.started;
        if (expire) await app.expire();
        await act(async () => pending.release());
        if (expire) expect(screen.queryAllByRole('dialog')).toHaveLength(0);
        else {
            const dialog = await screen.findByRole('dialog', { name: `Attachments — Message ${MESSAGE.messageId}` });
            expect(dialog.textContent).toContain('file-1');
            expect(dialog.textContent).toContain('file-2');
        }
    });
}

test('Export Results server success keeps audit and completion ordering', async () => {
    const file = installPicker('save');
    const events: string[] = [];
    const { submit } = await openExport({
        [`GET ${detailPath}`]: () => { events.push('data'); return xml; },
        'POST /channels/_auditExportMessages': () => { events.push('audit'); return ''; },
        [`POST ${messagePath}/_export`]: () => { events.push('server'); return { long: 1 }; },
        'POST /channels/_auditExportMessagesSuccess': () => { events.push('success'); return ''; },
    }, true);
    await press(submit);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Export Results' })).toBeNull());
    expect(events).toEqual(['audit', 'server', 'success']);
    expect(file.picker).not.toHaveBeenCalled();
});

test('attachment export read-failure keeps the initiating session and reports only completed saves', async () => {
    const file = installPicker('save');
    await mountApp(route, { fixtures: {
        ...attachmentFixtures,
        [`GET ${detailPath}/attachments/file-1`]: { __status: 503 },
    } });
    await press(await screen.findByRole('cell', { name: MESSAGE.messageId }));
    await tab('Attachments');
    await press(await screen.findByRole('button', { name: 'Export' }));
    const error = await screen.findByRole('dialog', { name: 'Error' });
    expect(error.textContent).toContain('Failed to export attachment');
    expect(file.close).not.toHaveBeenCalled();
    expect(screen.queryByText('Attachment exported')).toBeNull();
});
