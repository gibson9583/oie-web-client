// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { CHANNEL_ID, FULL_CHANNEL } from '../../e2e/channel-roundtrip-fixture.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { change, click, shown, visibleField } from './channel-controls.js';

async function saveEditedChannel(channel: object) {
    const puts: EngineRequest[] = [];
    await mountApp(`/channels/${CHANNEL_ID}/edit`, { fixtures: {
        [`GET /channels/${CHANNEL_ID}`]: { channel },
        [`PUT /channels/${CHANNEL_ID}`]: (req: EngineRequest) => { puts.push(req); return true; },
    } });
    await screen.findByRole('tab', { name: 'Summary' });
    const name = await visibleField('.panel input[type=text]');
    expect(name.value).toBe('RT Channel');
    change(name, 'RT Channel EDITED');
    await click('Save Changes');
    await shown('Saved RT Channel EDITED');
    expect(puts).toHaveLength(1);
    return puts[0];
}

test('channel save round-trips the full channel (serialization preserved)', async () => {
    const put = await saveEditedChannel(FULL_CHANNEL);
    const sent = put.postDataJSON().channel;
    expect(sent.name).toBe('RT Channel EDITED');
    expect(Number(sent.revision)).toBe(4);
    expect(sent['@version']).toBe('4.6.0');
    expect(sent.sourceConnector.properties['@class']).toBe('com.mirth.connect.connectors.vm.VmReceiverProperties');
    const tx = JSON.stringify(sent.sourceConnector.transformer.elements);
    expect(tx).toContain('MapperStep');
    expect(tx).toContain('Map Patient Id');
    const dests = sent.destinationConnectors.connector;
    const destArr = Array.isArray(dests) ? dests : [dests];
    expect(destArr).toHaveLength(1);
    expect(destArr[0].name).toBe('Send To Downstream');
    expect(destArr[0].properties['@class']).toBe('com.mirth.connect.connectors.vm.VmDispatcherProperties');
    expect(sent.properties.messageStorageMode).toBe('DEVELOPMENT');
});

test('a channel with no stored last-modified still attempts a guarded save', async () => {
    const { exportData, ...channel } = FULL_CHANNEL;
    const put = await saveEditedChannel(channel);
    expect(new URL(put.url()).searchParams.get('override')).toBe('false');
    expect(screen.queryByText(/This channel has been modified/)).toBeNull();
    expect(put.postDataJSON().channel.exportData.metadata.lastModified.time).toBeGreaterThan(0);
});
