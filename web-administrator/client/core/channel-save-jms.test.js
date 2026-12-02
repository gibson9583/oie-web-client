import assert from 'node:assert/strict';
import api from './api.js';
import { channelEditState, loadChannelForEdit, saveChannelModel } from './channel-save.js';

const sync = 'java.util.Collections$SynchronizedMap';
const broker = ['brokerURL', 'tcp://broker:61616'];
const backing = { '@class': 'linked-hash-map', entry: { string: broker } };
const original = { '@class': sync, '@serialization': 'custom', 'java.util.Collections_-SynchronizedMap': {
    default: { m: backing, mutex: { '@class': sync, '@reference': '../../..' } }
} };
const alias = { '@class': 'java.util.Collections$UnmodifiableMap', m: { '@class': 'linked-hash-map',
    '@reference': '../../../../../sourceConnector/properties/connectionProperties/java.util.Collections_-SynchronizedMap/default/m' } };
const fullBean = { '@class': 'com.mirth.connect.connectors.jms.JmsDispatcherProperties', '@reference': '../../connector/properties' };
const raw = {
    id: 'jms-alias', revision: 2,
    sourceConnector: { transportName: 'JMS Listener', properties: { connectionProperties: original } },
    destinationConnectors: { connector: [
        { transportName: 'JMS Sender', properties: { destinationName: 'orders', connectionProperties: alias } },
        { transportName: 'JMS Sender', properties: fullBean }
    ] }
};
let server = structuredClone(raw);
api.channels.get = async () => structuredClone(server);
const options = { skipUnchanged: true, confirmConflict: async () => assert.fail('detaching a map must not create a conflict') };
const writes = [];
let failFirst = true;
globalThis.fetch = async (_url, init) => {
    const submitted = JSON.parse(init.body).channel;
    writes.push(submitted);
    if (failFirst) { failFirst = false; throw new Error('interrupted'); }
    server = submitted;
    return Response.json(true);
};
const independent = { '@class': 'linked-hash-map', entry: [{ string: broker }] };
const model = await loadChannelForEdit(raw.id);
const [editable, sharedBean] = model.destinationConnectors.connector;
assert.deepEqual(editable.properties.connectionProperties, independent);
assert.deepEqual(sharedBean.properties, fullBean);
assert.deepEqual(model.sourceConnector.properties.connectionProperties, original);
assert.deepEqual(server, raw);
assert.equal(await saveChannelModel(model, options), true);
assert.equal(writes.length, 0, 'opening a channel with shared settings does not write it');

editable.properties.connectionProperties.entry[0].string[1] = 'destination only';
assert.deepEqual(model.sourceConnector.properties.connectionProperties, original);
await assert.rejects(saveChannelModel(model, options), /interrupted/);
assert.equal(await saveChannelModel(model, options), true);
assert.equal(writes.length, 2);
for (const write of writes) {
    assert.deepEqual(write.sourceConnector.properties.connectionProperties, original);
    assert.equal(write.destinationConnectors.connector[0].properties.connectionProperties.entry[0].string[1], 'destination only');
    assert.deepEqual(write.destinationConnectors.connector[1].properties, fullBean);
}
await saveChannelModel(model, options);
assert.equal(writes.length, 2, 'an unchanged retry does not write again');

const copied = structuredClone(raw);
channelEditState(copied, true);
assert.deepEqual(copied.destinationConnectors.connector[0].properties.connectionProperties, independent);
assert.deepEqual(copied.destinationConnectors.connector[1].properties, fullBean);
console.log('channel-save JMS: editable snapshot, opaque full bean, new draft, retry and idempotence passed');

const targetA = { transportName: 'JMS Sender', properties: { name: 'A' } };
const targetB = { transportName: 'JMS Sender', properties: { name: 'B' } };
const carried = { transportName: 'JMS Sender', properties: { '@reference': '../../connector[2]/properties' } };
server = { ...structuredClone(raw), destinationConnectors: { connector: [targetA, targetB, carried] } };
const moving = await loadChannelForEdit(raw.id);
moving.description = 'Submitted before reorder';
const puts = [];
globalThis.fetch = async (_url, init) => {
    server = JSON.parse(init.body).channel;
    puts.push(server);
    if (puts.length === 1) {
        const [a, b, c] = moving.destinationConnectors.connector;
        moving.destinationConnectors = { connector: [b, a, c] };
    }
    return Response.json(true);
};
await saveChannelModel(moving, options);
await saveChannelModel(moving, options);
assert.equal(puts.length, 2, 'the reorder during the first write still needs its own save');
assert.equal(puts[0].destinationConnectors.connector[2].properties['@reference'], '../../connector[2]/properties');
assert.equal(puts[1].destinationConnectors.connector[2].properties['@reference'], '../../connector/properties');
await saveChannelModel(moving, options);
assert.equal(puts.length, 2);
