// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { CASES, findNullSchemeProperties, fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { fill } from './channel-import.js';
import { combo, editor, select, showPanel } from './connector-panel.js';
import { tab, visibleField } from './editor-controls.js';

for (const c of CASES) {
    test(`${c.name} (${c.mode}) round-trips its properties`, async () => {
        const id = `rt-${c.name.toLowerCase().replace(/\s+/g, '-')}-${c.mode.toLowerCase()}`;
        const expected = c.properties();
        const properties = ['File Reader', 'File Writer'].includes(c.name)
            ? { ...c.properties(), schemeProperties: null } : c.properties();
        const channel = makeChannel(id, {
            [c.mode === 'SOURCE' ? 'source' : 'destination']: { transportName: c.name, properties },
        });
        channel.exportData = { metadata: { enabled: true } };
        const { writes, save } = await editor(channel);
        await screen.findByRole('tab', { name: 'Summary' });
        await showPanel(c.name);
        await tab('Summary');
        const name = await visibleField('.panel input[type=text]');
        expect(name.value).toBe(channel.name);
        fill(name, 'Edited Channel');
        const sent = await save();
        expect(sent.name).toBe('Edited Channel');
        expect(sent.exportData.metadata.enabled).toBe(true);
        expect(writes[0].postData()).not.toContain('"schemeProperties":null');
        expect(findNullSchemeProperties(writes[0].postDataJSON())).toEqual([]);
        const props = c.mode === 'SOURCE' ? sent.sourceConnector.properties : fixtureDestinations(sent)[0].properties;
        expect(props['@class']).toBe(c.class);
        expect(props).toEqual(expected);
    });
}

test('File Writer (DESTINATION) round-trips an edited panel field', async () => {
    const writer = CASES.find(c => c.name === 'File Writer')!;
    const { key, value } = writer.edit!;
    const channel = makeChannel('wt-file-writer-destination', {
        destination: { transportName: writer.name, properties: writer.properties() },
    });
    const { save } = await editor(channel);
    await showPanel(writer.name);
    fill(await visibleField(`[data-fkey="${key}"]`), String(value));
    const sent = await save();
    expect(fixtureDestinations(sent)[0].properties).toEqual({ ...writer.properties(), [key]: value });
});

test('File Writer: switching Method from FTP to WEBDAV then saving sends no schemeProperties', async () => {
    const writer = CASES.find(c => c.name === 'File Writer')!;
    const properties = { ...writer.properties(), scheme: 'FTP', schemeProperties: {
        '@class': 'com.mirth.connect.connectors.file.FTPSchemeProperties', initialCommands: null,
    } };
    const channel = makeChannel('sv-scheme-switch-destination', {
        destination: { transportName: writer.name, properties },
    });
    const { writes, save } = await editor(channel);
    await screen.findByRole('tab', { name: 'Summary' });
    await showPanel(writer.name);
    await select(combo('scheme'), 'WEBDAV');
    const sent = await save();
    const saved = fixtureDestinations(sent)[0].properties;
    expect(saved.scheme).toBe('WEBDAV');
    expect(saved).not.toHaveProperty('schemeProperties');
    expect(writes[0].postData()).not.toContain('"schemeProperties":null');
    expect(findNullSchemeProperties(writes[0].postDataJSON())).toEqual([]);
});
