// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { legacyChannel, bundledLibrary, delimitedFixture, expectNormalized } from '../../e2e/delimited-channel-fixture.js';
import { mountApp } from './app.jsx';
import { change, click, close, modal, press, route, shown } from './channel-controls.js';
import { chooseFile } from './import-file.js';

async function setup(channels: any[] = [], overrides = {}) {
    const { fixtures, writes, events } = delimitedFixture(channels, overrides);
    const { expire } = await mountApp('/channels', { fixtures });
    await screen.findByRole('button', { name: 'Import Channel' });
    return { writes, events, expire };
}

function importFile(channel: any, wrapped = true) {
    return chooseFile('Import Channel', JSON.stringify(wrapped ? { channel } : channel), 'delimited.json');
}

for (const wrapped of [false, true]) {
    test(`JSON channel import normalizes all Delimited sides when the draft is saved (${wrapped ? 'wrapped' : 'bare'})`, async () => {
        const { writes, events } = await setup();
        const channel = legacyChannel();
        if (!wrapped) channel.destinationConnectors.connector = channel.destinationConnectors.connector[0];
        await importFile(channel, wrapped);
        await screen.findByDisplayValue('Legacy Delimited');
        await route(/\/channels\/copy-delimited\/edit/);
        expect(writes).toHaveLength(0);
        await click('Save Changes');
        await shown('Saved Legacy Delimited');
        expect(writes).toHaveLength(1);
        expect(Array.isArray(writes[0].destinationConnectors.connector)).toBe(wrapped);
        expect(events).toEqual(['create']);
        expectNormalized(expect, writes[0]);
    });
}

test('JSON import remains session-bound while awaiting bundled-library choice', async () => {
    const { writes, events, expire } = await setup();
    const channel = legacyChannel();
    channel.exportData.codeTemplateLibraries = { codeTemplateLibrary: [bundledLibrary] };
    await importFile(channel);
    await modal('Import Channel');
    await expire();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(events).toEqual([]);
    expect(writes).toEqual([]);
});

test('Clone refuses invalid hidden response arrays without a POST', async () => {
    const source = legacyChannel();
    source.destinationConnectors.connector[0].responseTransformer.inboundProperties.serializationProperties.columnWidths = '2147483648';
    const { writes, events } = await setup([source]);
    await press(await shown(source.name));
    await click('Clone Channel');
    expect((await modal('Error')).textContent).toContain('responseTransformer inbound');
    expect(writes).toEqual([]);
    expect(events).toEqual([]);
});

test('failed JSON channel write retries with the same normalized payload', async () => {
    const attempts: any[] = [];
    await setup([], { 'POST /channels': (request: any) => {
        attempts.push(request.postDataJSON().channel);
        return attempts.length === 1 ? { __status: 500, body: 'channel write failed' } : true;
    } });
    await importFile(legacyChannel());
    await click('Save Changes');
    const error = await modal('Error');
    expect(error.textContent).toContain('channel write failed');
    await close(error);
    await click('Save Changes');
    await click('Retry Creation', await modal('Creation Outcome Unknown'));
    await shown('Saved Legacy Delimited');
    expect(attempts).toHaveLength(2);
    expect(attempts[1].id).toBe(attempts[0].id);
    expect(attempts[1].sourceConnector).toEqual(attempts[0].sourceConnector);
    expect(attempts[1].destinationConnectors).toEqual(attempts[0].destinationConnectors);
    expectNormalized(expect, attempts[1]);
});

test('Clone normalizes its isolated model and preserves the source channel', async () => {
    const source = legacyChannel();
    const original = structuredClone;
    const captured: { value: unknown; before: string }[] = [];
    vi.spyOn(globalThis, 'structuredClone').mockImplementation((value, options) => {
        if ((value as { id?: string })?.id === source.id) captured.push({ value, before: JSON.stringify(value) });
        return original(value, options);
    });
    const { writes } = await setup([source]);
    await press(await shown(source.name));
    await click('Clone Channel');
    const prompt = await modal('Clone Channel');
    change(within(prompt).getByRole('textbox'), 'Delimited clone');
    await click('OK', prompt);
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save Changes' });
    expect(save.disabled).toBe(false);
    expect(writes).toHaveLength(0);
    await press(save);
    await shown('Saved Delimited clone');
    expect(writes).toHaveLength(1);
    expect(writes[0].id).not.toBe(source.id);
    expect(writes[0].name).toBe('Delimited clone');
    expect(writes[0].revision).toBe(0);
    expectNormalized(expect, writes[0], 'xml');
    expect(captured.length).toBeGreaterThan(0);
    for (const { value, before } of captured) expect(JSON.stringify(value)).toBe(before);
});
