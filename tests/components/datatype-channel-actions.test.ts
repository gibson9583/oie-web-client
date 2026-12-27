// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { legacyChannel, bundledLibrary, delimitedFixture, expectNormalized } from '../../e2e/delimited-channel-fixture.js';
import { mountApp } from './app.jsx';
import { click, modal, press, route, shown } from './channel-controls.js';
import { chooseFile } from './import-file.js';

async function setup(channels: any[] = []) {
    const { fixtures, writes, events } = delimitedFixture(channels);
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
