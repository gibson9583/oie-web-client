// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { click, fill } from './channel-import.js';
import { connector, editor, field, select } from './connector-panel.js';
import { press, tab } from './editor-controls.js';
import { fixtureXml } from '../../e2e/mock.js';
import type { EngineRequest } from '../engine.js';

const path = '/connectors/jms/templates';
const bean = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
function settings(factory: string) {
    return fixtureXml(bean, { connectionFactoryClass: factory, connectionProperties: {
        '@class': 'linked-hash-map', entry: { string: ['brokerURL', 'a\rb'] }
    } });
}

test('Load follows a restored template reference and leaves current settings intact for a missing target', async () => {
    const templates = new Map([['Original', settings('shared.factory')], ['Alias', fixtureXml(bean, { '@reference': `../../entry/${bean}` })],
        ['Broken', fixtureXml(bean, { '@reference': `../../entry[8]/${bean}` })]]);
    const channel = makeChannel('jms', { source: connector('JMS Listener'), destination: connector('JMS Sender') });
    const reads: EngineRequest[] = [];
    const { requests } = await editor(channel, 'edit', {
        [`GET ${path}`]: (request: EngineRequest) => {
            reads.push(request);
            return '<linked-hash-map>' + [...templates].map(([name, xml]) =>
                '<entry>' + fixtureXml('string', name) + xml + '</entry>').join('') + '</linked-hash-map>';
        },
    });
    await tab('Source');
    const picker = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Connection Template' });
    await waitFor(() => expect(picker().disabled).toBe(false));
    expect(reads[0].headers().accept).toContain('application/xml');
    for (const name of ['Alias', 'Broken']) {
        await select(picker(), name);
        await click('Load', picker().parentElement!);
        await click('Load', await screen.findByRole('dialog'));
        if (name === 'Broken') {
            const error = await screen.findByRole('dialog');
            expect(error.textContent).toContain('could not be found');
            await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
        }
        expect(field('connectionFactoryClass').value).toBe('shared.factory');
    }
    expect(requests.filter(req => req.path.startsWith('/api' + path) && req.method !== 'GET')).toHaveLength(0);
});

test('editing a shared JMS sender preserves the other sender settings', async () => {
    const channel = makeChannel('shared', { destination: connector('JMS Sender') });
    const owner = channel.destinationConnectors.connector[0];
    owner.properties.username = 'first sender';
    channel.nextMetaDataId = 3;
    channel.destinationConnectors.connector.push({ ...owner, metaDataId: 2, name: 'Shared sender',
        properties: { '@reference': '../../connector/properties' } });
    const { requests } = await editor(channel, 'edit', { 'PUT /channels/shared': true });
    await tab('Destinations');
    await press(screen.getAllByRole('cell', { name: 'JMS Sender' })[1]);
    await screen.findByRole('combobox', { name: 'Connection Template' });
    expect(field('username').value).toBe('first sender');
    fill(field('username'), 'second sender');
    await click('Save Changes');
    const writes = requests.filter(r => r.method === 'PUT' && r.path === '/api/channels/shared');
    expect(writes).toHaveLength(1);
    const doc = new DOMParser().parseFromString(String(writes[0].body), 'application/xml');
    const usernames = Array.from(doc.querySelectorAll('destinationConnectors > connector > properties > username'), node => node.textContent);
    expect(usernames).toEqual(['first sender', 'second sender']);
});
