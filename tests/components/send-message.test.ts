// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { statusXml } from '../../e2e/deployment-status.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';

const messages = 'messages/c-started';
const status = 'GET /channels/c-started/status';
const dialog = (name = 'Message') => screen.findByRole('dialog', { name });
const button = (root: HTMLElement, name: string) => within(root).getByRole('button', { name });

async function open(origin = messages, fixtures: Record<string, unknown> = {}, reply: (attempt: number) => unknown = () => ({ long: 1 })) {
    const sends: EngineRequest[] = [];
    const app = await mountApp('/' + origin, { fixtures: {
        ...fixtures,
        'POST /channels/c-started/messagesWithObj': (request: EngineRequest) => reply(sends.push(request))
    } });
    if (origin === 'dashboard') await press((await screen.findAllByText('Demo Started'))[0]);
    await press(await screen.findByRole('button', { name: 'Send Message' }));
    const reads = (endpoint: string) => app.requests.filter(r => r.method === 'GET' && r.path === '/api/channels/c-started/' + endpoint);
    return { sends, reads, expire: app.expire };
}

function submitted(sends: EngineRequest[]) {
    expect(sends).toHaveLength(1);
    return sends[0].postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'];
}

function fill(field: HTMLElement, value: string) {
    expect(isInaccessible(field) || field.matches(':disabled, [readonly]')).toBe(false);
    fireEvent.input(field, { target: { value } });
}

function edit(form: HTMLElement, value: string) {
    fill(form.querySelector('textarea.ce-area')!, value);
}

function uncheck(form: HTMLElement, name?: string) {
    const row = name ? within(form).getByRole('row', { name }) : form;
    const box = within(row).getByRole('checkbox') as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.matches(':disabled, [aria-disabled=true]')).toBe(false);
    fireEvent.click(box);
    expect(box.checked).toBe(false);
}

async function processMessage(form: HTMLElement) {
    const submit = button(form, 'Process Message');
    await press(submit);
    await waitFor(() => expect(form.isConnected).toBe(false));
    expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
}

async function dismiss(error: HTMLElement) {
    const close = within(error).getAllByRole('button', { name: 'Close' }).at(-1)!;
    await press(close);
}

test('F06: repeated submission while processing sends one message', async () => {
    const pending = gate();
    const { sends } = await open(messages, {}, async () => { await pending.hold(); return ''; });
    const form = await dialog();
    edit(form, 'MSH|synthetic regression payload');
    const submit = button(form, 'Process Message');
    act(() => { submit.click(); submit.click(); });
    await pending.started;
    expect(sends).toHaveLength(1);
    expect(button(form, 'Processing…').matches(':disabled')).toBe(true);
    await act(async () => pending.release());
    expect(isInaccessible(await screen.findByText('Message sent for processing'))).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
    expect(sends).toHaveLength(1);
});

test('manual send trims new source-map names and detects duplicates after trimming', async () => {
    const { sends } = await open();
    const form = await dialog();
    const table = within(form).getByRole('columnheader', { name: 'Variable' }).closest('table')!;
    const lastName = () => within(within(table).getAllByRole('row').at(-1)!).getAllByRole('textbox')[0];
    for (const key of ['  padded  ', 'padded']) {
        fireEvent.click(button(form, 'New'));
        fill(lastName(), key);
    }
    fireEvent.click(button(form, 'Process Message'));
    expect(isInaccessible(await screen.findByText('Source map variable names must be unique'))).toBe(false);
    expect(sends).toHaveLength(0);
    await dismiss(await dialog('Warning'));
    fill(lastName(), '   ');
    await processMessage(form);
    expect(submitted(sends).sourceMap.entry).toEqual([{ string: ['padded', ''] }]);
});

for (const all of [true, false]) {
    test(`F07: ${all ? 'all' : 'no'} selected destinations use Swing's RawMessage contract`, async () => {
        const { sends } = await open();
        const form = await dialog();
        edit(form, 'MSH|synthetic regression payload');
        if (!all) uncheck(form);
        await processMessage(form);
        const raw = submitted(sends);
        expect(raw.rawData).toBe('MSH|synthetic regression payload');
        if (all) expect(raw).not.toHaveProperty('destinationMetaDataIds');
        else expect(raw.destinationMetaDataIds).toEqual({ '@class': 'list', int: [] });
        expect(screen.queryByRole('dialog', { name: 'Process Without Destinations' })).toBeNull();
    });
}

test('F06: an unknown send outcome requires an explicit duplicate-risk decision before retry', async () => {
    const { sends } = await open(messages, {}, attempt => {
        if (attempt === 1) throw new TypeError('Failed to fetch');
        return '';
    });
    const form = await dialog();
    edit(form, 'MSH|synthetic uncertain outcome');
    const process = () => press(button(form, 'Process Message'));
    await process();
    const error = await dialog('Error');
    expect(error.textContent).toContain('Verify the engine result');
    await dismiss(error);
    await process();
    const retry = await dialog('Retry Message');
    expect(retry.textContent).toContain('duplicate');
    await press(button(retry, 'Cancel'));
    expect(screen.queryByRole('dialog', { name: 'Retry Message' })).toBeNull();
    expect(sends).toHaveLength(1);
    await process();
    await press(button(await dialog('Retry Message'), 'Resend Message'));
    await waitFor(() => expect(form.isConnected).toBe(false));
    expect(screen.queryByRole('dialog', { name: 'Message' })).toBeNull();
    expect(sends).toHaveLength(2);
    expect(sends[1].postDataJSON()).toEqual(sends[0].postDataJSON());
});

test('F06: a definite engine rejection allows correction and retry without a duplicate warning', async () => {
    const { sends } = await open(messages, {}, attempt =>
        attempt === 1 ? { __status: 400, body: { error: 'Invalid request' } } : { long: 1 });
    const form = await dialog();
    edit(form, 'MSH|synthetic rejected request');
    fireEvent.click(button(form, 'Process Message'));
    const error = await dialog('Error');
    expect(error.textContent).toContain('Message was rejected');
    await dismiss(error);
    edit(form, 'MSH|synthetic corrected request');
    await processMessage(form);
    expect(sends.map(r => r.postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'].rawData))
        .toEqual(['MSH|synthetic rejected request', 'MSH|synthetic corrected request']);
    expect(screen.queryByRole('dialog', { name: 'Retry Message' })).toBeNull();
});

for (const denial of ['403', 'empty map']) {
    for (const selection of ['all', 'subset', 'none']) {
        test(`F07: dashboard operator without View Messages (${denial}) can process ${selection} destinations`, async () => {
            const { sends, reads } = await open('dashboard', {
                'GET /channels/c-started/connectorNames': denial === '403'
                    ? { __status: 403, body: 'View Messages is not granted' } : { map: null },
                [status]: statusXml(),
            });
            const form = await dialog();
            edit(form, 'Operator message');
            if (selection !== 'all') uncheck(form, 'Excluded');
            if (selection === 'none') uncheck(form, 'Selected');
            await processMessage(form);
            const raw = submitted(sends);
            if (selection === 'all') expect(raw).not.toHaveProperty('destinationMetaDataIds');
            else expect(raw.destinationMetaDataIds.int).toEqual(selection === 'subset' ? [3] : []);
            expect(reads('status')).toHaveLength(1);
            expect(reads('connectorNames')).toHaveLength(0);
        });
    }
}

for (const [failure, code] of [['forbidden', 403], ['undeployed', 404], ['unavailable', 503]] as const) {
    test(`F07: ${failure} deployed discovery blocks sending and can be retried`, async () => {
        let attempts = 0;
        const { sends, reads } = await open('dashboard', { [status]: () => ++attempts === 1 ? { __status: code } : statusXml() });
        const error = await dialog('Unable to Load Destinations');
        expect(screen.queryByRole('button', { name: 'Process Message' })).toBeNull();
        expect(sends).toHaveLength(0);
        expect(reads('status')).toHaveLength(1);
        fireEvent.click(button(error, 'Retry'));
        const form = await dialog();
        within(form).getByRole('row', { name: 'Selected' });
        within(form).getByRole('row', { name: 'Excluded' });
        expect(reads('status')).toHaveLength(2);
        expect(sends).toHaveLength(0);
    });
}

for (const origin of ['dashboard', messages]) {
    for (const selection of ['all', 'subset', 'none']) {
        test(`F07: ${origin} sends ${selection} using deployed destinations despite saved additions, removals and renames`, async () => {
            const { sends, reads } = await open(origin, {
                'GET /channels/c-started/connectorNames': { map: { entry: [
                    { int: 0, string: 'Source' }, { int: 3, string: 'Renamed since deployment' }, { int: 9, string: 'Not deployed yet' }
                ] } },
                [status]: statusXml([{ id: 3, name: 'Deployed name' }, { id: 7, name: 'Removed from saved channel' }]),
            });
            const form = await dialog();
            within(form).getByRole('row', { name: 'Deployed name' });
            within(form).getByRole('row', { name: 'Removed from saved channel' });
            expect(within(form).queryByText('Renamed since deployment')).toBeNull();
            expect(within(form).queryByText('Not deployed yet')).toBeNull();
            edit(form, 'Deployment parity');
            if (selection !== 'all') uncheck(form, 'Deployed name');
            if (selection === 'none') uncheck(form, 'Removed from saved channel');
            await processMessage(form);
            const raw = submitted(sends);
            if (selection === 'all') expect(raw).not.toHaveProperty('destinationMetaDataIds');
            else expect(raw.destinationMetaDataIds.int).toEqual(selection === 'subset' ? [7] : []);
            expect(reads('status')).toHaveLength(1);
        });
    }
}

test('F07: deployed destination labels retain scalar-looking and escaped text', async () => {
    const labels = ['123', 'false', 'null', '123.0', '1e3', '001', 'A < B & C'];
    await open('dashboard', { [status]: statusXml(labels.map((name, index) => ({ id: index + 1, name }))) });
    const form = await dialog();
    for (const name of labels) within(form).getByRole('row', { name });
    expect(within(form).getAllByRole('checkbox')).toHaveLength(labels.length);
});

for (const source of [true, false]) {
    test(`F07: a channel with ${source ? 'one source and no destinations' : 'an empty child status collection'} uses Swing's all-destinations contract`, async () => {
        const { sends } = await open('dashboard', { [status]: statusXml([], source) });
        const form = await dialog();
        expect(within(form).queryAllByRole('checkbox')).toHaveLength(0);
        edit(form, 'Source only');
        await processMessage(form);
        expect(submitted(sends)).not.toHaveProperty('destinationMetaDataIds');
    });
}

for (const retry of [false, true]) {
    test(`expired destination discovery ${retry ? 'retry' : 'request'} does not reopen a dialog over sign-in`, async () => {
        let discoveries = 0;
        const { sends } = await open(messages, { [status]: () => ({ __status: ++discoveries === 1 && retry ? 503 : 401 }) });
        if (retry) fireEvent.click(button(await dialog('Unable to Load Destinations'), 'Retry'));
        await screen.findByRole('button', { name: 'Sign in' });
        expect(document.querySelector('.shell')).toBeNull();
        expect(screen.queryAllByRole('dialog')).toHaveLength(0);
        expect(discoveries).toBe(retry ? 2 : 1);
        expect(sends).toHaveLength(0);
    });
}

for (const result of ['success', 'failure']) {
    test(`late destination discovery ${result} cannot reopen a previous session's dialog`, async () => {
        const pending = gate();
        const { expire, sends } = await open(messages, { [status]: async () => {
            await pending.hold();
            return result === 'failure' ? { __status: 503, body: 'discovery unavailable' } : statusXml();
        } });
        await pending.started;
        await expire();
        await act(async () => pending.release());
        screen.getByRole('button', { name: 'Sign in' });
        expect(screen.queryAllByRole('dialog')).toHaveLength(0);
        expect(sends).toHaveLength(0);
    });
}
