// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { select } from './connector-panel.js';
import { click, dialog, dismiss, fill, visible } from './message-actions.js';
import { IMPORT_XML } from '../../e2e/message-import-fixtures.js';
import { chooseFile } from './import-file.js';
import { pendingRead } from './pending-file.js';

const endpoint = 'POST /channels/c-started/messages/_import';

async function chooseMessages() {
    await click('Import Messages');
    await dialog('Import Messages');
    await chooseFile('Import', IMPORT_XML, 'messages.xml');
}

test('message server import posts the selected path and recursion flag using the Swing endpoint', async () => {
    const writes: EngineRequest[] = [];
    await mountApp('/messages/c-started', { fixtures: {
        'POST /channels/c-started/messages/_importFromPath': (request: EngineRequest) => {
            writes.push(request);
            return { messageImportResult: { totalCount: 3, successCount: 2 } };
        },
    } });
    await click('Import Messages');
    const prompt = await dialog('Import Messages');
    const form = within(prompt);
    await select(form.getByLabelText<HTMLSelectElement>('Import From'), 'server');
    await click('Import', prompt);
    expect(form.getByRole('alert').textContent).toContain('Please enter');
    expect(writes).toHaveLength(0);
    fill(form.getByLabelText('Server File/Folder/Archive'), '/tmp/export.tar.gz');
    const recursive = form.getByRole<HTMLInputElement>('checkbox', { name: 'Include Sub-folders' });
    expect(recursive.checked).toBe(true);
    await press(recursive);
    await click('Import', prompt);
    await visible('2 out of 3 message(s) have been successfully imported from /tmp/export.tar.gz.');
    await dismiss('Warning');
    await screen.findByRole('region', { name: 'Message results', busy: false });
    expect(writes).toHaveLength(1);
    expect(writes[0].headers()['content-type']).toContain('text/plain');
    expect(writes[0].postData()).toBe('/tmp/export.tar.gz');
    expect(new URL(writes[0].url()).searchParams.get('includeSubfolders')).toBe('false');
});

async function chooseArchive(file: File) {
    await click('Import Messages');
    await click('Import', await dialog('Import Messages'));
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    expect(input.matches(':disabled')).toBe(false);
    fireEvent.change(input, { target: { files: [file] } });
}

for (const archive of [false, true]) {
    test(archive ? 'local ZIP import includes nested files and preserves per-message failure counts'
        : 'message import preserves partial failure counts', async () => {
        const writes: EngineRequest[] = [];
        await mountApp('/messages/c-started', { fixtures: {
            [endpoint]: (request: EngineRequest) => {
                writes.push(request);
                return writes.length === 1 ? { __status: 503, body: { message: 'message rejected' } } : '';
            },
        } });
        if (archive) {
            vi.stubGlobal('Blob', Blob);
            vi.doMock(new URL('/web-administrator/client/vendor/zipjs.min.js', location.href).href, () => import('../../web-administrator/client/vendor/zipjs.min.js'));
            const { createZip } = await import('../../web-administrator/client/core/zip.js');
            const zip = createZip();
            zip.add('root.xml', '<message><messageId>11</messageId></message>');
            zip.add('nested/second.xml', '<message><messageId>22</messageId></message>');
            zip.add('attachment.txt', 'not serialized message data');
            await chooseArchive(new File([await (await zip.blob()).arrayBuffer()], 'messages.zip', { type: 'application/zip' }));
        } else await chooseMessages();
        expect((await dialog('Error')).textContent).toMatch(/Imported 1 message\(s\); 1 failed:.*message rejected/);
        expect(writes.map(request => request.postData())).toEqual([
            '<message><messageId>11</messageId></message>', '<message><messageId>22</messageId></message>',
        ]);
        for (const request of writes) expect(request.headers()['content-type']).toContain('application/xml');
        await dismiss();
        await screen.findByRole('region', { name: 'Message results', busy: false });
    });
}

for (const first of ['401', 'late-success', 'late-failure']) {
    test(`message import stops after ${first} ends its initiating session`, async () => {
        let imports = 0;
        const pending = gate();
        const { expire } = await mountApp('/messages/c-started', { fixtures: {
            [endpoint]: async () => {
                imports++;
                if (imports === 1) {
                    await pending.hold();
                    if (first === '401') return { __status: 401 };
                    if (first === 'late-failure') return { __status: 503 };
                }
                return '';
            },
        } });
        try {
            await chooseMessages();
            await pending.started;
            expect(imports).toBe(1);
            if (first.startsWith('late-')) await expire();
            await act(async () => pending.release());
            await screen.findByRole('button', { name: 'Sign in' });
            expect(imports).toBe(1);
            expect(screen.queryByRole('dialog')).toBeNull();
        } finally { pending.release(); }
    });
}

for (const outcome of ['load', 'error']) {
    test(`message import ignores a file ${outcome} after forced session expiry`, async () => {
        const { expire, requests } = await mountApp('/messages/c-started');
        const complete = pendingRead();
        await chooseMessages();
        await waitFor(() => expect(FileReader.prototype.readAsText).toHaveBeenCalledTimes(1));
        await expire();
        await complete(outcome);
        expect(requests.some(r => r.method === 'POST' && r.path.endsWith('/messages/_import'))).toBe(false);
        expect(screen.queryByRole('dialog')).toBeNull();
    });
}

test('cancelling message import produces no writes and releases the action lock', async () => {
    const { requests } = await mountApp('/messages/c-started');
    await click('Import Messages');
    const modal = await dialog('Import Messages');
    const content = document.querySelector<HTMLElement>('.content-row')!;
    expect(content.inert).toBe(true);
    await click('Cancel', modal);
    await waitFor(() => expect(content.inert).toBe(false));
    expect(requests.some(r => r.method === 'POST' && r.path.endsWith('/messages/_import'))).toBe(false);
});
