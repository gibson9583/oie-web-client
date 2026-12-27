// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { CASES, findNullSchemeProperties, fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { fill } from './channel-import.js';
import { editor, showPanel } from './connector-panel.js';
import { tab, visibleField } from './editor-controls.js';

for (const c of CASES.filter(x => !['File Reader', 'File Writer'].includes(x.name))) {
    test(`${c.name} (${c.mode}) round-trips its properties`, async () => {
        const id = `rt-${c.name.toLowerCase().replace(/\s+/g, '-')}-${c.mode.toLowerCase()}`;
        const expected = c.properties();
        const channel = makeChannel(id, {
            [c.mode === 'SOURCE' ? 'source' : 'destination']: { transportName: c.name, properties: c.properties() },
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
