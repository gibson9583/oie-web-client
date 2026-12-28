// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press, tab as openTab } from './editor-controls.js';
import { cell, click, dialog, dismiss, fill, visible } from './message-actions.js';
import { CID, MESSAGE, MESSAGE_FIXTURES, attachmentPath } from '../../e2e/messages-react-fixtures.js';
import { viewerPlugin } from './attachment-viewers.js';

const route = `/messages/${CID}`;
const rememberKey = 'oie-meta-search-keys:c-started:e2e-server-1:1';

function remember() {
    localStorage.setItem(rememberKey, JSON.stringify([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }]));
}

function open(fixtures = {}, plugins: object[] = []) {
    return mountApp(route, { fixtures: { ...MESSAGE_FIXTURES, ...fixtures }, plugins });
}

async function advanced() {
    await click('Advanced…');
    const root = await dialog('Advanced Search Filter');
    const table = within(root).getByRole('columnheader', { name: 'Metadata' }).closest('table')!;
    return { root, table };
}

test('renders results and the Message Tasks pane', async () => {
    await open();
    await visible('12345');
    await visible('HTTP Sender');
    for (const name of ['Refresh', 'Send Message', 'Import Messages', 'Export Results', 'Remove All Messages', 'Remove Results', 'Reprocess Results']) {
        expect(isInaccessible(screen.getByRole('button', { name }))).toBe(false);
    }
});

test('selection gates Remove/Reprocess Message', async () => {
    await open();
    const source = await cell('12345');
    const actions = ['Remove Message', 'Reprocess Message'];
    for (const name of actions) expect(screen.queryByRole('button', { name })).toBeNull();
    fireEvent.click(source);
    for (const name of actions) await screen.findByRole('button', { name });
    await screen.findByRole('tab', { name: 'Raw' });
    await screen.findByRole('tab', { name: 'Mappings' });
});

test('a content tab captures the stage that is on screen', async () => {
    const message = structuredClone(MESSAGE);
    Object.assign(message.connectorMessages.entry[0].connectorMessage, {
        status: 'TRANSFORMED', transformed: { content: '<HL7Message><MSH.10>MSG00001</MSH.10></HL7Message>', dataType: 'XML' },
    });
    await open({ [`GET /channels/${CID}/messages/12345`]: message });
    await press(await cell('12345'));
    await openTab('Transformed');
    const stage = screen.getByRole('tab', { name: 'Transformed', selected: true });
    expect(stage.matches(':disabled, [aria-disabled=true]')).toBe(false);
    fireEvent.contextMenu(stage);
    await press(await screen.findByRole('menuitem', { name: 'Select for Compare' }));
    const ref = await screen.findByText('Demo Started · Msg 12345 · Source · Transformed', { selector: '.compare-chip-ref' });
    expect(ref.closest('.compare-chip')).not.toBeNull();
    expect(document.querySelector('.tabs .tab.compare-anchor')?.textContent).toBe('Transformed');
});

test('a slower detail request cannot replace a newer connector selection from the same message', async () => {
    let detailRequests = 0;
    const first = gate();
    await open({ [`GET /channels/${CID}/messages/12345`]: async () => {
        if (++detailRequests === 1) await first.hold();
        return MESSAGE;
    } });
    try {
        fireEvent.click(await cell('12345'));
        await first.started;
        fireEvent.click(await cell('HTTP Sender'));
        await screen.findByRole('tab', { name: 'Encoded' });
        await act(async () => first.release());
        await screen.findByRole('tab', { name: 'Encoded' });
        expect(screen.queryByRole('tab', { name: 'Raw' })).toBeNull();
    } finally { first.release(); }
});

const queried = '/api/channels/_auditQueriedPHIMessage';
const accessed = '/api/channels/_auditAccessedPHIMessage';

test('audits explicit PHI searches and accessed connector messages, but not the initial search', async () => {
    const phiMessage = JSON.parse(JSON.stringify(MESSAGE));
    phiMessage.connectorMessages.entry[0].connectorMessage.metaDataMap = {
        entry: [{ string: ['PATIENT_ID', 'patient-42'] }]
    };
    const { requests } = await open({
        [`GET /channels/${CID}/metaDataColumns`]: { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages/12345`]: phiMessage,
        'POST /channels/_auditAccessedPHIMessage': '',
    });
    await cell('12345');
    expect(requests.filter(r => r.path === queried)).toHaveLength(0);

    const { root, table } = await advanced();
    fireEvent.click(within(root).getAllByRole('button', { name: 'New' })[1]);
    fireEvent.change(table.querySelectorAll('select')[1], { target: { value: '=' } });
    fill(table.querySelector('input[type=text]')!, 'patient-query');
    const ignoreCase = table.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    if (!ignoreCase.checked) fireEvent.click(ignoreCase);
    await click('OK', root);
    const searchStart = requests.length;
    await click('Search');
    const queryBody = requests.slice(searchStart).find(r => r.path === queried && r.method === 'POST')?.body;
    expect(queryBody).toContain('Channel[id=c-started,name=Demo Started]');
    expect(queryBody).toContain('<string>patientId</string><string>patient-query</string>');
    expect(requests.filter(r => r.path === queried)).toHaveLength(1);
    const row = await cell('12345');
    const selectionStart = requests.length;
    fireEvent.click(row);
    await waitFor(() => {
        const accessedBody = requests.slice(selectionStart).find(r => r.path === accessed && r.method === 'POST')?.body;
        expect(accessedBody).toContain('<string>patientId</string><string>patient-42</string>');
        expect(accessedBody).toContain('<string>messageId</string><string>12345</string>');
    });
});

test('skips remembered metadata when the last column was removed', async () => {
    remember();
    await open();
    await cell('12345');
    const { root, table } = await advanced();
    expect(table.querySelectorAll('tbody tr')).toHaveLength(0);
    await click('OK', root);
    expect(localStorage.getItem(rememberKey)).toBeNull();
});

for (const columnStillExists of [true, false]) {
    test(`waits for metadata before restoring remembered rows (column exists: ${columnStillExists})`, async () => {
        remember();
        const pending = gate();
        await open({
            [`GET /channels/${CID}/metaDataColumns`]: async () => {
                await pending.hold();
                return { list: { metaDataColumn: [{ name: columnStillExists ? 'ACCESSION_NUMBER' : 'PATIENT_ID', type: 'STRING' }] } };
            },
        });
        try {
            await pending.started;
            expect(screen.getByRole('button', { name: 'Advanced…' }).matches(':disabled')).toBe(true);
            expect(screen.queryByRole('dialog', { name: 'Advanced Search Filter' })).toBeNull();
            await act(async () => pending.release());
            const { table } = await advanced();
            expect(table.querySelectorAll('tbody tr')).toHaveLength(columnStillExists ? 1 : 0);
            if (columnStillExists) {
                const selects = table.querySelectorAll('select');
                expect(selects[0].value).toBe('ACCESSION_NUMBER');
                expect(selects[1].value).toBe('=');
                expect(table.querySelector<HTMLInputElement>('input[type=text]')!.value).toBe('');
                expect(table.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
            }
        } finally { pending.release(); }
    });
}

test('preserves remembered metadata through a failed load and retry', async () => {
    remember();
    let loads = 0;
    await open({
        [`GET /channels/${CID}/metaDataColumns`]: () => ++loads === 1
            ? { __status: 500, body: { error: 'metadata temporarily unavailable' } }
            : { list: { metaDataColumn: [{ name: 'ACCESSION_NUMBER', type: 'STRING' }] } },
    });
    expect((await dialog('Error')).textContent).toContain('metadata temporarily unavailable');
    await dismiss();
    const button = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Advanced…' });
    expect(button().disabled).toBe(true);
    expect(JSON.parse(localStorage.getItem(rememberKey)!)).toEqual([{ column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true }]);
    await click('Search');
    await visible('12345');
    expect(button().disabled).toBe(false);
    const { table } = await advanced();
    expect(table.querySelector('select')!.value).toBe('ACCESSION_NUMBER');
    expect(table.querySelector<HTMLInputElement>('input[type=text]')!.value).toBe('');
});

test('audits the first explicit PHI search after metadata loading recovers', async () => {
    let metadataLoads = 0;
    let messageSearches = 0;
    const { requests } = await open({
        [`GET /channels/${CID}/metaDataColumns`]: () => ++metadataLoads === 1
            ? { __status: 500, body: { error: 'metadata temporarily unavailable' } }
            : { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages`]: () => {
            messageSearches++;
            return { list: { message: [MESSAGE] } };
        }
    });
    expect((await dialog('Error')).textContent).toContain('metadata temporarily unavailable');
    await dismiss();
    expect(messageSearches).toBe(0);
    expect(requests.filter(r => r.path === queried)).toHaveLength(0);

    fill(screen.getByPlaceholderText('Search message content…'), 'lookup');
    await click('Search');
    await click('Yes', await dialog('Select an Option'));
    await cell('12345');
    const audits = requests.filter(r => r.path === queried);
    expect(audits).toHaveLength(1);
    expect(audits[0].method).toBe('POST');
    expect(audits[0].body).toContain('PATIENT_ID');
    expect(metadataLoads).toBe(2);
    expect(messageSearches).toBe(1);
});

test('audits a submitted PHI query even when the message search fails', async () => {
    let searches = 0;
    const { requests } = await open({
        [`GET /channels/${CID}/metaDataColumns`]: { list: { metaDataColumn: [{ name: 'PATIENT_ID', type: 'STRING' }] } },
        [`GET /channels/${CID}/messages`]: () => ++searches === 1
            ? { list: { message: [MESSAGE] } }
            : { __status: 500, body: { error: 'message query unavailable' } }
    });
    await cell('12345');
    const start = requests.length;
    await click('Search');
    expect((await dialog('Error')).textContent).toContain('message query unavailable');
    expect(requests.slice(start)).toContainEqual(expect.objectContaining({ path: queried, method: 'POST' }));
});

test('surfaces attachment-list failures in the selected message detail', async () => {
    await open({
        [`GET /channels/${CID}/messages/12345/attachments`]: { __status: 500, body: { error: 'attachment store unavailable' } }
    });
    fireEvent.click(await cell('12345'));
    expect((await dialog('Error')).textContent).toContain('attachment store unavailable');
    await dismiss();
    await openTab('Attachments');
    await visible(/Failed to load attachments:.*attachment store unavailable/);
});

const picker = () => document.querySelector<HTMLSelectElement>('.filter-collapse select')!;

test('the browser opens without a channel and the picker is the way in', async () => {
    await mountApp('/messages', { fixtures: MESSAGE_FIXTURES });
    await screen.findByRole('option', { name: 'Demo Started' });
    expect(isInaccessible(picker())).toBe(false);
    expect(picker().value).toBe('');
    expect(document.querySelector('.dt-empty')?.textContent).toContain('Choose a channel');
    expect(document.querySelector('.view-tasks .taskbar')).toBeNull();
    fireEvent.change(picker(), { target: { value: CID } });
    await cell('12345');
    expect(location.href).toMatch(new RegExp(`/messages/${CID}$`));
    expect(document.querySelectorAll('.view-tasks .taskbar')).toHaveLength(1);
    expect(document.querySelector('.dt-empty')).toBeNull();
});

test('a channel deep link preselects it in the picker', async () => {
    await open();
    await cell('12345');
    expect(picker().value).toBe(CID);
});

test('Send Message opens the editor dialog', async () => {
    await open();
    await cell('12345');
    await click('Send Message');
    await screen.findByRole('button', { name: 'Process Message' });
    await visible('Send to the following destination(s):');
});

test('sets the channel-name banner title', async () => {
    await open();
    await cell('12345');
    await visible('Channel Messages - Demo Started');
});

const viewers = ['image', 'pdf', 'text'].map(viewerPlugin);
const choices = () => screen.getAllByRole<HTMLSelectElement>('combobox', { name: /Open with/i });
function select(choice: HTMLSelectElement, value: string) {
    expect(choice.matches(':disabled, [aria-disabled=true]')).toBe(false);
    expect(Array.from(choice.options).find(option => option.value === value)?.disabled).toBe(false);
    fireEvent.change(choice, { target: { value } });
}

async function attachments(fixtures: Record<string, unknown>, surface = 'tab', plugins = viewers) {
    await open(fixtures, plugins);
    const row = await cell(MESSAGE.messageId);
    if (surface === 'tab') {
        await press(row);
        await openTab('Attachments');
        return screen.findByRole('tabpanel', { name: 'Attachments' });
    }
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'View Attachment' }));
    return screen.findByRole('dialog', { name: /Attachments/ });
}

test('Open with recovers from invalid content and a failed read without changing the attachment', async () => {
    const file = { id: 'note', type: 'application/octet-stream' };
    let reads = 0;
    await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: [file] } },
        [`GET ${attachmentPath}/note`]: () => ++reads === 2
            ? { __status: 500, body: 'temporary failure' }
            : { ...file, content: Buffer.from('plain note').toString('base64') },
    });
    select(choices()[0], 'pdfviewer');
    await visible(/Could not load PDF/i);
    select(choices()[0], 'textviewer');
    await visible(/Could not load text/i);
    await click('Retry');
    await visible('plain note');
    expect(reads).toBe(3);
});

test('Open with overrides a wrong MIME match independently and restores automatic viewing', async () => {
    const wrong = { id: 'wrong', type: 'image/png' };
    const generic = { id: 'generic', type: 'application/octet-stream' };
    await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: [wrong, generic] } },
        [`GET ${attachmentPath}/wrong`]: { ...wrong, content: Buffer.from('Résumé').toString('base64') },
        [`GET ${attachmentPath}/generic`]: { ...generic, content: Buffer.from('second file').toString('base64') }
    });
    expect(choices()).toHaveLength(2);
    expect(await screen.findAllByAltText('Message attachment')).toHaveLength(1);
    select(choices()[0], 'textviewer');
    await visible('Résumé');
    expect(screen.queryByAltText('Message attachment')).toBeNull();
    select(choices()[1], 'textviewer');
    await visible('second file');
    await visible('Résumé');
    select(choices()[1], '');
    await screen.findByRole('button', { name: 'Fetch Content' });
    expect(screen.queryByText('second file')).toBeNull();
    select(choices()[0], '');
    expect(await screen.findAllByAltText('Message attachment')).toHaveLength(1);
    expect(screen.queryByText('Résumé')).toBeNull();
});

const decodeOption = { name: 'Decode Base64 Data' };

for (const mode of ['manual', 'automatic']) for (const surface of ['tab', 'dialog']) test(`${mode} Text Viewer reverses stored Base64 in the ${surface}`, async () => {
    const file = { id: 'note', type: mode === 'manual' ? 'application/octet-stream' : 'text/plain' };
    const text = 'Registration note: the appointment is confirmed. Résumé.';
    // Identity encodes binary input before XStream encodes the attachment bytes.
    const stored = Buffer.from(text).toString('base64') + '\r\n';
    let reads = 0;
    const root = await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: file } },
        [`GET ${attachmentPath}/note`]: () => {
            const value = ++reads === 1 ? stored : text;
            return { attachment: { ...file, content: Buffer.from(value).toString('base64') } };
        }
    }, surface);
    const scope = within(root);
    const choice = await scope.findByRole<HTMLSelectElement>('combobox', { name: /Open with/ });
    const preview = () => root.querySelector('pre')?.textContent;
    if (mode === 'manual') select(choice, 'textviewer');
    const decode = await scope.findByRole<HTMLInputElement>('checkbox', decodeOption);
    expect(decode.checked).toBe(true);
    expect(preview()).toBe(text);
    fireEvent.click(decode);
    expect(preview()).toBe(stored);
    fireEvent.click(decode);
    expect(preview()).toBe(text);
    expect(reads).toBe(1);

    if (mode === 'manual') select(choice, '');
    select(choice, 'textviewer');
    await waitFor(() => expect(preview()).toBe(text));
    expect(scope.queryByRole('checkbox', decodeOption)).toBeNull();
    expect(reads).toBe(2);
});

test('Text Viewer preserves ordinary words in automatic and manual modes', async () => {
    const file = { id: 'note', type: 'text/plain' };
    // "test" is canonical Base64, but the decoded bytes are not readable UTF-8.
    const word = 'test';
    const root = await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: file } },
        [`GET ${attachmentPath}/note`]: { attachment: { ...file, content: Buffer.from(word).toString('base64') } }
    });
    const decode = () => within(root).getByRole<HTMLInputElement>('checkbox', decodeOption);
    const preview = () => root.querySelector('pre')?.textContent;
    await waitFor(() => expect(preview()).toBe(word));
    expect(decode().checked).toBe(false);
    select(choices()[0], 'textviewer');
    await waitFor(() => expect(preview()).toBe(word));
    expect(decode().checked).toBe(false);
    fireEvent.click(decode());
    expect(preview()).toBe(Buffer.from(word, 'base64').toString('utf8'));
    select(choices()[0], '');
    await waitFor(() => expect(preview()).toBe(word));
    expect(decode().checked).toBe(false);
});

test('without installed viewers, attachment details and export remain available', async () => {
    await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: [{ id: 'note', type: 'text/plain' }] } }
    }, 'tab', []);
    await screen.findByRole('button', { name: 'Fetch Content' });
    await screen.findByRole('button', { name: 'Export' });
    expect(screen.queryByRole('combobox', { name: /Open with/i })).toBeNull();
});

test('a late text read cannot replace a PDF stored as Base64 by the attachment handler', async () => {
    const file = { id: 'document', type: 'application/octet-stream' };
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n').toString('base64');
    const content = Buffer.from(pdf).toString('base64');
    const pending = gate();
    let reads = 0;
    await attachments({
        [`GET ${attachmentPath}`]: { list: { attachment: [file] } },
        [`GET ${attachmentPath}/document`]: async () => {
            if (++reads === 1) await pending.hold();
            return { ...file, content };
        },
    });
    try {
        select(choices()[0], 'textviewer');
        await pending.started;
        expect(reads).toBe(1);
        select(choices()[0], 'pdfviewer');
        const frames = () => document.querySelectorAll('iframe[src^="data:application/pdf"]');
        await waitFor(() => expect(frames()[0]?.getAttribute('src')).toBe(`data:application/pdf;base64,${pdf}`));
        await act(async () => pending.release());
        expect(choices()[0].value).toBe('pdfviewer');
        expect(frames()).toHaveLength(1);
        expect(screen.queryByText(pdf)).toBeNull();
    } finally { pending.release(); }
});

test('Open with lists only opted-in file viewers and recovers from a plugin render failure', async () => {
    const { platform } = await open({
        [`GET ${attachmentPath}`]: { list: { attachment: [{ id: 'custom', type: 'application/x-note' }] } }
    }, viewers);
    const row = await cell(MESSAGE.messageId);
    platform.registerAttachmentViewer({ id: 'legacy', canHandle: () => true, component: () => platform.React.createElement('p', null, 'Automatic note') });
    platform.registerAttachmentViewer({
        id: 'broken', manualLabel: 'Custom viewer', canHandle: () => false,
        component: () => { throw new Error('Cannot display note'); }
    });
    fireEvent.click(row);
    await openTab('Attachments');
    await visible('Automatic note');
    const choice = choices()[0];
    expect(choice.querySelector('option[value="legacy"]')).toBeNull();
    const custom = within(choice).getByRole<HTMLOptionElement>('option', { name: 'Custom viewer' });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    select(choice, custom.value);
    await visible('Cannot display note');
    error.mockRestore();
    select(choice, '');
    await visible('Automatic note');
});
