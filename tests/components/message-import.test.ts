// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { click, dialog } from './message-actions.js';
import { IMPORT_XML } from '../../e2e/message-import-fixtures.js';
import { chooseFile } from './import-file.js';
import { pendingRead } from './pending-file.js';

const endpoint = 'POST /channels/c-started/messages/_import';

async function chooseMessages() {
    await click('Import Messages');
    await dialog('Import Messages');
    await chooseFile('Import', IMPORT_XML, 'messages.xml');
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
