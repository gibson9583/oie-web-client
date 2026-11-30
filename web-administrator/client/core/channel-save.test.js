import assert from 'node:assert/strict';
import api from './api.js';
import { channelEditState, loadChannelForEdit, loadTagChoices, saveChannelModel, setTagMembership, updateChannelWithConflict, verifyChannelForDeployment } from './channel-save.js';
import { captureEngineSession, discardEngineResponses } from './engine-fetch.js';
import { REPLACEMENT_PAIR, replacementsToWire } from './step-replacements.js';

const original = () => ({ id: 'one', name: 'Original', revision: 3, pluginField: { keep: 'untouched' },
    exportData: { metadata: { enabled: true, lastModified: { time: Date.now() + 86400000, timezone: 'UTC' }, userId: 8 } } });
let server = original(), readFails = false, writeFails = false, loseAfterWrite = false, accepted = true, retainRevision = false;
let readbackFailure = null, nextReadbackFailure = null;
const writes = [];
globalThis.fetch = async (url, init) => {
    if (init.method === 'GET') {
        const failure = nextReadbackFailure;
        nextReadbackFailure = null;
        if (failure === 'session ended') discardEngineResponses();
        return readFails || failure === 'unavailable' ? new Response('offline', { status: 503 }) : Response.json({ channel: server });
    }
    const submitted = JSON.parse(init.body).channel;
    writes.push({ url: String(url), submitted });
    if (writeFails) throw new Error('lost response');
    if (accepted) server = { ...structuredClone(submitted), revision: retainRevision ? server.revision : (server?.revision || 0) + 1 };
    if (accepted) nextReadbackFailure = readbackFailure;
    if (loseAfterWrite) throw new Error('lost create response');
    return Response.json(accepted);
};
let confirmations = 0;
const cancel = { userId: 4, confirmConflict: async () => { confirmations++; return false; } };
const allow = { userId: 4, confirmConflict: async () => { confirmations++; return true; } };

const channel = await loadChannelForEdit('one');
channel.name = 'Changed locally';
const previousStamp = server.exportData.metadata.lastModified.time;
const saveStarted = Date.now();
assert.equal(await saveChannelModel(channel, cancel), true);
assert.equal(confirmations, 0);
assert.match(writes.at(-1).url, /override=false/);
assert.ok(server.exportData.metadata.lastModified.time >= saveStarted && server.exportData.metadata.lastModified.time <= Date.now(), 'save time uses the actual clock, like Swing');
assert.ok(server.exportData.metadata.lastModified.time < previousStamp, 'a prior future timestamp must not force future metadata');
assert.equal(server.exportData.metadata.userId, 4);
assert.equal(server.pluginField.keep, 'untouched');
channel.name = 'Second save';
assert.equal(await saveChannelModel(channel, cancel), true, 'accepted save rebases across surfaces');
assert.equal(confirmations, 0);

server.name = 'Same user in Swing'; server.revision++;
assert.equal(await saveChannelModel(channel, cancel), true, 'Swing replaces a same-user conflict without prompting');
assert.equal(confirmations, 0);
server.name = 'Another user in Swing'; server.revision++; server.exportData.metadata.userId = 8;
const count = writes.length;
assert.equal(await saveChannelModel(channel, cancel), false);
assert.equal(writes.length, count, 'preflight conflict cancellation sends no write');
assert.equal(channel.name, 'Second save');
readFails = true;
await assert.rejects(saveChannelModel(channel, allow), /offline/);
assert.equal(writes.length, count, 'failed prerequisite never authorizes overwrite');
readFails = false;
assert.equal(await saveChannelModel(channel, allow), true);
assert.match(writes.at(-1).url, /override=false/, 'even confirmed preflight replacement retains the engine timestamp check');

const savedRevision = channel.revision;
const savedMetadata = JSON.stringify(channel.exportData.metadata);
channel.description = 'Unsent';
writeFails = true;
await assert.rejects(saveChannelModel(channel, allow), /lost response/);
assert.equal(channel.revision, savedRevision);
assert.equal(JSON.stringify(channel.exportData.metadata), savedMetadata, 'failure cannot publish a new clean baseline');
writeFails = false;
server.exportData.metadata.userId = 8;
accepted = false;
assert.equal(await saveChannelModel(channel, cancel), false);
await assert.rejects(saveChannelModel(channel, allow), /did not confirm/, 'a false overriding retry remains a failure');
accepted = true;
retainRevision = true;
await saveChannelModel(channel, allow);
assert.equal(channel.revision, server.revision, 'metadata-only engine saves may retain the revision');
retainRevision = false;

server = { ...original(), exportData: { metadata: { enabled: true } } };
const legacy = await loadChannelForEdit('one');
legacy.name = 'Repair missing timestamp';
await saveChannelModel(legacy, cancel);
assert.match(writes.at(-1).url, /override=false/, 'a missing timestamp must not enable unconditional override');
assert.ok(legacy.exportData.metadata.lastModified.time > 0);
await assert.rejects(saveChannelModel({ id: 'uncaptured' }, allow), /original channel/);

server = null;
const draft = { id: 'new', name: 'New', revision: 0 };
channelEditState(draft, true);
accepted = false;
await assert.rejects(saveChannelModel(draft, allow), /did not confirm/);
assert.equal(channelEditState(draft).isNew, true);
accepted = true;
await saveChannelModel(draft, allow);
assert.equal(channelEditState(draft, true).isNew, false, 'a handoff cannot turn an accepted creation into another POST');
draft.name = 'After partial save';
await saveChannelModel(draft, allow);
assert.match(writes.at(-1).url, /\/channels\/new\?/);
console.log('channel-save: shared baselines, conflicts, failed reads/writes, precision, Swing timestamps and same-user choices, legacy timestamps and create checkpoints passed');

const checkpointWrites = writes.length;
await saveChannelModel(draft, { ...allow, skipUnchanged: true });
assert.equal(writes.length, checkpointWrites, 'retrying a later stage must not save the accepted channel again');

for (const editAfterFailure of [false, true]) {
    server = null;
    const interrupted = { id: 'interrupted', name: 'Interrupted creation', revision: 0,
        properties: { metaDataColumns: { metaDataColumn: [] } } };
    channelEditState(interrupted, true);
    loseAfterWrite = true;
    const before = writes.length;
    await assert.rejects(saveChannelModel(interrupted, allow), /lost create response/);
    server.properties.metaDataColumns = null;
    if (editAfterFailure) {
        interrupted.name = 'Edited after lost response';
        interrupted.properties.metaDataColumns.metaDataColumn.push({ name: 'NEW', type: 'STRING' });
    }
    loseAfterWrite = false;
    assert.equal(await saveChannelModel(interrupted, { ...allow, skipUnchanged: true }), true);
    const attempted = writes.slice(before);
    assert.equal(attempted.filter(write => write.url.endsWith('/channels')).length, 1, 'lost create response cannot cause a second POST');
    assert.equal(attempted.length, editAfterFailure ? 2 : 1);
    assert.equal(server.name, interrupted.name);
    if (editAfterFailure) assert.deepEqual(server.properties, interrupted.properties, 'later metadata edits survive recovery');
}

server = null;
const unknown = { id: 'unknown', name: 'Unknown creation', revision: 0 };
channelEditState(unknown, true);
writeFails = true;
await assert.rejects(saveChannelModel(unknown, allow), /lost response/);
writeFails = false;
const beforeRetry = writes.length;
assert.equal(await saveChannelModel(unknown, { ...allow, confirmCreationRetry: async () => false }), false);
assert.equal(writes.length, beforeRetry, 'unknown creation needs an explicit retry when it cannot yet be found');
assert.equal(await saveChannelModel(unknown, { ...allow, confirmCreationRetry: async () => true }), true);
assert.equal(writes.length, beforeRetry + 1);
console.log('channel-save: partial-stage retry, lost creation receipt, later edits and explicit unknown-outcome retry passed');

// Engine JSON collapses singleton collection elements, without changing the
// Java model. Keep identity, timestamps, actual content and ordering strict.
for (const mismatch of [null, 'content', 'timestamp', 'identity', 'order']) {
    server = null;
    const recovered = { id: `normalized-${mismatch}`, name: 'Normalized', description: '', revision: 0,
        destinationConnectors: { connector: [{ metaDataId: 1, name: 'Destination',
            properties: { resourceIds: { entry: [{ string: ['resource-id', 'Resource'] }] } } }] },
        properties: { metaDataColumns: { metaDataColumn: [{ name: 'SOURCE', type: 'STRING' }] } },
        pluginField: { values: { string: ['first', 'second'] }, text: 'preserve  whitespace' } };
    channelEditState(recovered, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(recovered, allow), /lost create response/);
    loseAfterWrite = false;
    server.description = null;
    server.destinationConnectors.connector = server.destinationConnectors.connector[0];
    server.destinationConnectors.connector.properties.resourceIds.entry = server.destinationConnectors.connector.properties.resourceIds.entry[0];
    server.properties.metaDataColumns.metaDataColumn = server.properties.metaDataColumns.metaDataColumn[0];
    if (mismatch === 'content') server.pluginField.text = 'changed';
    if (mismatch === 'timestamp') server.exportData.metadata.lastModified.time++;
    if (mismatch === 'identity') server.id = 'replacement';
    if (mismatch === 'order') server.pluginField.values.string.reverse();
    const before = writes.length;
    if (mismatch) await assert.rejects(saveChannelModel(recovered, { ...allow, skipUnchanged: true }), /could not be verified/);
    else {
        assert.equal(await saveChannelModel(recovered, { ...allow, skipUnchanged: true }), true);
        assert.equal(channelEditState(recovered).isNew, false);
        assert.ok(Array.isArray(recovered.destinationConnectors.connector));
    }
    assert.equal(writes.length, before, 'recovery must not duplicate creation or overwrite an unverified model');
}
for (const field of ['dependencyIds', 'dependentIds']) {
    server = original();
    server.exportData[field] = '';
    const graphEdit = await loadChannelForEdit('one');
    server.exportData[field] = { string: 'prerequisite' };
    const before = writes.length, prompts = confirmations;
    assert.equal(await saveChannelModel(graphEdit, { ...cancel, skipUnchanged: true }), true);
    assert.equal(writes.length, before);
    assert.equal(confirmations, prompts);
    server.name = 'Real concurrent channel edit';
    assert.equal(await saveChannelModel(graphEdit, cancel), false);
    assert.equal(confirmations, prompts + 1, 'real concurrent edits still require confirmation');
}
console.log('channel-save: singleton recovery and rejection boundaries, graph-only changes and real conflicts passed');

// Empty repeated children emit no XML elements. Their containing element still
// exists, unlike a missing field or a present child with a null value.
for (const mismatch of [null, 'column', 'missing wrapper', 'null child', 'attribute', 'empty attribute', 'scalar', 'whitespace']) {
    server = null;
    const cleared = { id: `cleared-${mismatch}`, name: 'Cleared columns', revision: 0,
        properties: { metaDataColumns: { metaDataColumn: [] }, resourceIds: { '@class': 'linked-hash-map', entry: [] } },
        sourceConnector: { filter: { elements: { rule: [] } } },
        pluginField: { '@empty': '', empty: {}, items: { item: [] }, text: '  ', enabled: false, count: 0 } };
    channelEditState(cleared, true);
    const beforeDraft = structuredClone(cleared);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(cleared, allow), /lost create response/);
    loseAfterWrite = false;
    server.properties.metaDataColumns = null;
    delete server.properties.resourceIds.entry;
    server.sourceConnector.filter.elements = null;
    server.pluginField.empty = null;
    server.pluginField.items = null;
    if (mismatch === 'column') server.properties.metaDataColumns = { metaDataColumn: { name: 'CHANGED', type: 'STRING' } };
    if (mismatch === 'missing wrapper') delete server.properties.metaDataColumns;
    if (mismatch === 'null child') server.properties.metaDataColumns = { metaDataColumn: null };
    if (mismatch === 'attribute') delete server.properties.resourceIds['@class'];
    if (mismatch === 'empty attribute') server.pluginField['@empty'] = null;
    if (mismatch === 'scalar') server.pluginField.enabled = 0;
    if (mismatch === 'whitespace') server.pluginField.text = '';
    const beforeWrites = writes.length;
    if (mismatch) await assert.rejects(saveChannelModel(cleared, { ...allow, skipUnchanged: true }), /could not be verified/);
    else {
        assert.equal(await saveChannelModel(cleared, { ...allow, skipUnchanged: true }), true);
        assert.deepEqual(cleared.properties, beforeDraft.properties, 'wire comparison cannot rewrite the draft');
        assert.deepEqual(cleared.pluginField, beforeDraft.pluginField);
    }
    assert.equal(writes.length, beforeWrites, 'recovery cannot duplicate creation or write over a mismatch');
}
console.log('channel-save: empty collections, attributes and scalar/missing-field rejection boundaries passed');

// AutoPrimitiveTarget converts only exact non-attribute JSON primitive text.
// Other lexical forms must stay distinct; do not coerce with Number()/trim().
for (const [submitted, persisted] of [
    ['123', 123], ['-0', 0], ['12.50', 12.5], ['1e3', 1000], ['-2.5E-2', -0.025],
    ['true', true], ['false', false], ['null', null],
    ['first\rsecond', 'first\nsecond'], ['first\r\nsecond', 'first\nsecond'],
    ['9007199254740993', 9007199254740992],
    ...['001', '+1', '1.', 'TRUE', ' false ', 'null\n', '123\n', '123\r', 'NaN', 'Infinity', '[1]', '{"x":1}'].map(value => [value, value])
]) {
    server = null;
    const scalar = { id: `scalar-${submitted}`, name: 'Scalar text', description: submitted, revision: 0,
        pluginField: { '@text': submitted, text: submitted } };
    channelEditState(scalar, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(scalar, allow), /lost create response/);
    loseAfterWrite = false;
    server.description = persisted;
    server.pluginField.text = persisted;
    const before = writes.length;
    assert.equal(await saveChannelModel(scalar, { ...allow, skipUnchanged: true }), true, String(submitted));
    assert.equal(writes.length, before, 'scalar reconciliation sends neither create nor update');
    assert.equal(scalar.description, submitted, 'comparison leaves submitted text intact');
    assert.equal(scalar.pluginField['@text'], submitted);
}
for (const [submitted, persisted] of [['001', 1], ['+1', 1], ['123\n', 123], ['123\r', 123], ['true', false], ['null', 'Null'], ['123', 124]]) {
    server = null;
    const scalar = { id: 'changed-scalar', description: submitted, revision: 0 };
    channelEditState(scalar, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(scalar, allow), /lost create response/);
    loseAfterWrite = false;
    server.description = persisted;
    const before = writes.length;
    await assert.rejects(saveChannelModel(scalar, { ...allow, skipUnchanged: true }), /could not be verified/);
    assert.equal(writes.length, before);
}
console.log('channel-save: exact scalar text recovery and lexical/content rejection boundaries passed');

for (const changed of [false, true]) {
    server = null;
    const templateDraft = { id: 'template-scalar', revision: 0, sourceConnector: {
        transformer: { inboundTemplate: '123', outboundTemplate: 'false' } } };
    channelEditState(templateDraft, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(templateDraft, allow), /lost create response/);
    loseAfterWrite = false;
    if (changed) server.sourceConnector.transformer.inboundTemplate.$ = btoa('1.23e2');
    const before = writes.length;
    if (changed) await assert.rejects(saveChannelModel(templateDraft, { ...allow, skipUnchanged: true }), /could not be verified/);
    else assert.equal(await saveChannelModel(templateDraft, { ...allow, skipUnchanged: true }), true);
    assert.equal(writes.length, before);
    assert.equal(templateDraft.sourceConnector.transformer.inboundTemplate, '123');
}
for (const text of ['1e999', '-1e999']) {
    server = null;
    const overflow = { id: 'overflow', description: text, revision: 0 };
    channelEditState(overflow, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(overflow, allow), /lost create response/);
    loseAfterWrite = false;
    server.description = null;
    const before = writes.length;
    await assert.rejects(saveChannelModel(overflow, { ...allow, skipUnchanged: true }), /could not be verified/);
    assert.equal(writes.length, before, 'numeric overflow must not collapse into an unrelated null');
}
console.log('channel-save: encoded template identity and numeric overflow remain guarded');

for (const mode of ['unordered', 'changed value', 'ordered']) {
    server = null;
    const entry = [
        { string: ['regex.pattern0', '(first)'] }, { string: ['regex.mimetype0', 'text/plain'] },
        { string: ['regex.pattern1', '(second)'] }, { string: ['regex.mimetype1', 'application/xml'] },
        { string: ['é', 'same'] }, { string: ['e\u0301', 'same'] }
    ];
    const map = { entry, ...(mode === 'ordered' ? { '@class': 'linked-hash-map' } : {}) };
    const attachment = { id: 'attachment-map', revision: 0,
        properties: { attachmentProperties: { type: 'Regex',
            className: 'com.mirth.connect.server.attachments.regex.RegexAttachmentHandlerProvider', properties: map } } };
    channelEditState(attachment, true);
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(attachment, allow), /lost create response/);
    loseAfterWrite = false;
    server.properties.attachmentProperties.properties.entry = [entry[0], entry[3], entry[2], entry[1], entry[5], entry[4]].map(item => structuredClone(item));
    if (mode === 'changed value') server.properties.attachmentProperties.properties.entry[0].string[1] = '(changed)';
    const before = writes.length;
    if (mode === 'unordered') assert.equal(await saveChannelModel(attachment, { ...allow, skipUnchanged: true }), true);
    else await assert.rejects(saveChannelModel(attachment, { ...allow, skipUnchanged: true }), /could not be verified/);
    assert.equal(writes.length, before);
    assert.deepEqual(attachment.properties.attachmentProperties.properties.entry, entry);
}
console.log('channel-save: unordered attachment maps recover; changed values and ordered maps remain guarded');

for (const failure of ['unavailable', 'session ended']) {
    server = null;
    const acceptedDraft = { id: `readback-${failure}`, name: 'Accepted before readback', revision: 0 };
    channelEditState(acceptedDraft, true);
    readbackFailure = failure;
    const before = writes.length;
    if (failure === 'session ended') {
        await assert.rejects(saveChannelModel(acceptedDraft, allow), /previous session/);
    } else {
        assert.equal(await saveChannelModel(acceptedDraft, allow), true, 'an ordinary readback failure retains the accepted save');
    }
    assert.equal(writes.length, before + 1);
    assert.equal(server.id, acceptedDraft.id);
    assert.equal(channelEditState(acceptedDraft).isNew, false, 'session cancellation cannot erase the accepted creation checkpoint');
    readbackFailure = null;
}
console.log('channel-save: readback availability and session cancellation preserve the accepted create checkpoint');

{
    const tag = { id: '68d8a2c7-1146-44f3-a246-c50b982a1873', name: 'Production', channelIds: { string: 'one' } };
    server = original();
    server.exportData.channelTags = { channelTag: structuredClone(tag) };
    const listTags = api.server.channelTags;
    api.server.channelTags = async () => [{ ...tag, channelIds: { string: ['one'] } }];
    try {
        const draft = await loadChannelForEdit('one');
        draft.description = 'Updated before saving dependencies';
        const options = { ...cancel, skipUnchanged: true };
        const before = writes.length;
        readbackFailure = 'unavailable';
        assert.equal(await saveChannelModel(draft, options), true);
        readbackFailure = null;
        assert.equal(writes.length, before + 1);

        // OIE's JSON serializer returns one <channelTag> as a bare object.
        // This preflight is the first successful read of the accepted channel.
        server.exportData.channelTags = { channelTag: structuredClone(tag) };
        assert.equal(await saveChannelModel(draft, options), true);
        assert.equal(writes.length, before + 1, 'a dependency retry must not PUT the accepted channel again');

        draft.description = 'An actual edit after the retry';
        assert.equal(await saveChannelModel(draft, options), true);
        assert.equal(writes.length, before + 2);
        assert.equal(server.description, draft.description);

        // Removing the last tag is a metadata-only update. OIE keeps the
        // revision and reads the empty <channelTags/> element back as null.
        draft.exportData.channelTags = '';
        retainRevision = true;
        readbackFailure = 'unavailable';
        assert.equal(await saveChannelModel(draft, options), true);
        readbackFailure = null;
        assert.equal(draft.revision, server.revision);
        server.exportData.channelTags = null;
        assert.equal(await saveChannelModel(draft, options), true);
        assert.equal(writes.length, before + 3, 'retry after removing the last tag must skip the accepted PUT');
    } finally {
        api.server.channelTags = listTags;
        retainRevision = false;
        readbackFailure = null;
    }
}

{
    const listTags = api.server.channelTags;
    const listAssigned = api.channels.tags;
    const retained = { id: 'old-tag', name: 'Retention', channelIds: { string: 'one' } };
    const color = { red: 120, green: 40, blue: 30, alpha: 255 };
    try {
        for (const scenario of ['new', 'existing', 'hidden', 'hidden-after-refresh']) {
            const existing = scenario === 'existing';
            const hidden = scenario.startsWith('hidden');
            const selected = { id: 'selected', name: hidden ? '1e5' : 'Production', backgroundColor: color,
                channelIds: existing ? { string: ['two', 'three'] } : '' };
            let catalog = existing ? [retained, selected] : [retained];
            api.server.channelTags = async () => {
                if (hidden) throw new Error('Tags View denied');
                return structuredClone(catalog);
            };
            api.channels.tags = async () => structuredClone(catalog);
            server = original();
            server.exportData.channelTags = { channelTag: retained };
            const draft = await loadChannelForEdit('one');
            setTagMembership(draft, selected, true, '4.7.0');
            const options = { ...cancel, skipUnchanged: true };
            const count = writes.length;
            retainRevision = true;
            readbackFailure = 'unavailable';
            assert.equal(await saveChannelModel(draft, options), true);
            readbackFailure = null;
            // The shared save workflow records this before starting related writes.
            channelEditState(draft).channelStageComplete = true;
            const stamp = server.exportData.metadata.lastModified.time;
            // The shipped serializer omits @version and unwraps singleton
            // collections. A case-insensitive name match keeps the server tag's
            // ID, color and other channel memberships.
            const savedTag = { ...selected, id: hidden ? 'already-existed' : selected.id,
                backgroundColor: hidden ? { ...color, red: 20 } : color,
                channelIds: { string: existing || hidden ? ['three', 'one', 'two'] : 'one' } };
            catalog = [savedTag, retained];
            server.exportData.channelTags = { channelTag: [{ ...savedTag, name: hidden ? 100000 : savedTag.name }, retained] };
            if (scenario === 'hidden-after-refresh') {
                await loadTagChoices(draft, () => true);
                assert.ok(draft.exportData.channelTags.channelTag.some(tag => tag.id === savedTag.id));
            }
            assert.equal(await saveChannelModel(draft, options), true);
            assert.equal(writes.length, count + 1, 'retrying dependencies must not repeat an accepted tag assignment');
            assert.equal(server.exportData.metadata.lastModified.time, stamp);

            // Another user's channel change stays intact on a graph-only retry.
            // The retry must not adopt that remote content as this draft's baseline.
            server.name = 'Changed in Swing';
            server.revision++;
            server.exportData.metadata.userId = 8;
            server.exportData.metadata.lastModified.time++;
            const prompts = confirmations;
            assert.equal(await saveChannelModel(draft, options), true);
            assert.equal(confirmations, prompts);
            assert.equal(writes.length, count + 1);
            draft.description = 'A new local edit';
            // Opening Summary after an edit may also change the displayed tags.
            // That refresh cannot mark the user's description as saved.
            catalog[0] = { ...savedTag, backgroundColor: { ...color, blue: 200 } };
            await loadTagChoices(draft, () => true);
            assert.equal(await saveChannelModel(draft, options), false);
            assert.equal(confirmations, prompts + 1);
            assert.equal(writes.length, count + 1);
            assert.equal(server.name, 'Changed in Swing');
            assert.equal(await saveChannelModel(draft, { ...allow, skipUnchanged: true }), true);
            assert.equal(server.description, 'A new local edit');
            assert.equal(writes.length, count + 2);
        }
    } finally {
        api.server.channelTags = listTags;
        api.channels.tags = listAssigned;
        readbackFailure = null;
        retainRevision = false;
    }
}
console.log('channel-save: accepted channel stage survives unavailable readback, catalog refresh, and dependency retries; new local edits retain conflict checks');

{
    const get = api.channels.get, update = api.channels.update, listTags = api.server.channelTags;
    try {
        for (const stage of ['write', 'readback']) {
            server = original();
            const draft = await loadChannelForEdit('one');
            const tag = { id: 'later', name: 'Added during save' };
            const edit = () => {
                draft.description = 'Later edit';
                draft.exportData.metadata.enabled = false;
                setTagMembership(draft, tag, true, '4.7.0');
            };
            let readback = false;
            api.server.channelTags = async () => [];
            api.channels.update = async (...args) => {
                const result = await update(...args);
                if (stage === 'write') edit();
                readback = true;
                return result;
            };
            api.channels.get = async (...args) => {
                const result = await get(...args);
                if (readback && stage === 'readback') edit();
                return result;
            };
            const count = writes.length;
            const options = { ...cancel, skipUnchanged: true };
            draft.description = 'First edit';
            assert.equal(await saveChannelModel(draft, options), true);
            channelEditState(draft).channelStageComplete = true;
            api.channels.get = get;
            api.channels.update = update;
            assert.equal(server.description, 'First edit');
            assert.equal(draft.exportData.metadata.enabled, false);
            assert.equal(await saveChannelModel(draft, options), true);
            assert.equal(writes.length, count + 2);
            assert.equal(server.description, 'Later edit');
            assert.equal(server.exportData.metadata.enabled, false);
            assert.equal(server.exportData.channelTags.channelTag[0].id, tag.id);
        }
    } finally {
        api.channels.get = get;
        api.channels.update = update;
        api.server.channelTags = listTags;
    }
}

{
    server = original();
    const reviewed = await loadChannelForEdit('one');
    const state = channelEditState(reviewed);
    const forDeployment = { ...cancel, skipUnchanged: true, forDeployment: true };
    reviewed.description = 'Reviewed for deployment';
    // This is a normal OIE singleton collection on the next successful GET.
    reviewed.properties = { metaDataColumns: { metaDataColumn: [{ name: 'SOURCE' }] } };
    readbackFailure = 'unavailable';
    assert.equal(await saveChannelModel(reviewed, forDeployment), true);
    readbackFailure = null;
    state.channelStageComplete = state.deployAfterSave = true;
    const acceptedWrites = writes.length;
    server.properties.metaDataColumns.metaDataColumn = { name: 'SOURCE' };
    server.exportData.channelTags = { channelTag: { id: 'other', name: 'Reassigned in Settings' } };
    await verifyChannelForDeployment(reviewed);
    assert.equal(await saveChannelModel(reviewed, forDeployment), true);
    assert.equal(writes.length, acceptedWrites);
    const persisted = structuredClone(server);
    for (const change of [() => server.revision++, () => { server.description = 'Replacement under the same UUID'; },
        () => { server.exportData.metadata.enabled = false; }]) {
        server = structuredClone(persisted);
        change();
        await assert.rejects(saveChannelModel(reviewed, forDeployment), /Reopen the channel/);
        await assert.rejects(verifyChannelForDeployment(reviewed), /Reopen the channel/);
        assert.equal(await saveChannelModel(reviewed, { ...cancel, skipUnchanged: true }), true,
            'plain dependency retry preserves an intervening edit');
        assert.equal(writes.length, acceptedWrites);
    }
    readFails = true;
    await assert.rejects(verifyChannelForDeployment(reviewed), /offline/);
    readFails = false;
    server = null;
    await assert.rejects(verifyChannelForDeployment(reviewed), /removed/);
    state.deployAfterSave = false;
    await verifyChannelForDeployment(reviewed); // An ordinary clean Deploy uses the current engine channel.
}

// Both management endpoints preserve the lastModified stamp. The initial-state
// endpoint bumps the revision; enabling/disabling changes metadata only.
for (const change of ['initial state', 'enabled']) {
    server = original();
    server.properties = { initialState: 'STOPPED' };
    const draft = await loadChannelForEdit('one');
    draft.exportData.metadata.pruningSettings = { pruneMetaDataDays: 30 };
    const forDeployment = { ...allow, skipUnchanged: true, forDeployment: true };
    const update = api.channels.update;
    const before = writes.length;
    try {
        retainRevision = true; // OIE retains the revision on a pruning-only save.
        api.channels.update = async (...args) => {
            const accepted = await update(...args);
            if (change === 'initial state') {
                server.properties.initialState = 'STARTED';
                server.revision++;
            } else {
                server.exportData.metadata.enabled = false;
            }
            return accepted;
        };
        assert.equal(await saveChannelModel(draft, forDeployment), true);
        const state = channelEditState(draft);
        state.channelStageComplete = state.deployAfterSave = true;
        await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, change);
        await assert.rejects(saveChannelModel(draft, forDeployment), /Reopen the channel/, change);
        assert.equal(await saveChannelModel(draft, { ...allow, skipUnchanged: true }), true);
        assert.equal(writes.length, before + 1, 'dependency-only retry leaves the accepted channel alone');
    } finally {
        api.channels.update = update;
        retainRevision = false;
    }
}

for (const lostCreate of [false, true]) {
    for (const change of ['wire defaults', 'enabled', 'pruning']) {
        server = null;
        const draft = { id: 'receipt-create', name: 'Receipt create', revision: 0, exportData: {
            metadata: { enabled: true, pruningSettings: { archiveEnabled: true } }
        } };
        const state = channelEditState(draft, true);
        const create = api.channels.create;
        const forDeployment = { ...allow, skipUnchanged: true, forDeployment: true };
        const before = writes.length;
        try {
            api.channels.create = async (...args) => {
                const accepted = await create(...args);
                // XStream writes back the missing Java primitive on a new channel.
                server.exportData.metadata.pruningSettings.pruneErroredMessages = false;
                if (change === 'enabled') server.exportData.metadata.enabled = false;
                if (change === 'pruning') server.exportData.metadata.pruningSettings.pruneContentDays = 14;
                if (lostCreate) throw new Error('lost response');
                return accepted;
            };
            if (lostCreate) {
                await assert.rejects(saveChannelModel(draft, forDeployment), /lost response/);
                if (change !== 'wire defaults') {
                    await assert.rejects(saveChannelModel(draft, forDeployment), /could not be verified/);
                    continue;
                }
            }
            assert.equal(await saveChannelModel(draft, forDeployment), true);
            state.channelStageComplete = state.deployAfterSave = true;
            if (change === 'wire defaults') {
                await verifyChannelForDeployment(draft);
                assert.equal(await saveChannelModel(draft, forDeployment), true);
            } else {
                await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
                await assert.rejects(saveChannelModel(draft, forDeployment), /Reopen the channel/);
            }
        } finally {
            api.channels.create = create;
            assert.equal(writes.length, before + 1, 'receipt verification must not repeat the create or update');
        }
    }
}

// Stock OIE omits the text member of an empty typed string. In a replacement
// expression, an explicit null text member represents the literal script "null".
for (const type of ['com.mirth.connect.plugins.mapper.MapperStep', 'com.mirth.connect.plugins.messagebuilder.MessageBuilderStep']) {
    for (const missingReceipt of [false, true]) {
        server = null;
        const replacements = replacementsToWire([['/a/', ''], ['/b/', 'null']]);
        const draft = { id: 'blank-replacement', revision: 0,
            sourceConnector: { transformer: { elements: { [type]: { replacements } } } } };
        const state = channelEditState(draft, true);
        const create = api.channels.create;
        try {
            api.channels.create = async submitted => {
                const result = await create(submitted);
                const pairs = server.sourceConnector.transformer.elements[type].replacements[REPLACEMENT_PAIR];
                delete pairs[0].right.$;
                pairs[1].right.$ = null;
                return result;
            };
            readbackFailure = missingReceipt ? 'unavailable' : null;
            await saveChannelModel(draft, allow);
            readbackFailure = null;
            assert.equal(state.missingSaveReceipt, missingReceipt, type);
            state.deployAfterSave = true;
            await verifyChannelForDeployment(draft);

            const pairs = server.sourceConnector.transformer.elements[type].replacements[REPLACEMENT_PAIR];
            pairs[0].right.$ = null;
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, 'blank and null expressions differ');
            delete pairs[0].right;
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, 'a missing right operand is different from an empty typed string');
            pairs[0].right = { '@class': 'string' };
            pairs.reverse();
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, 'replacement order affects the result');
        } finally {
            readbackFailure = null;
            api.channels.create = create;
        }
    }
}

// A receipt can add a missing Migratable stamp. Data owned by the plugin
// below its typed properties is still part of the reviewed configuration.
{
    server = null;
    const draft = {
        '@version': '4.7.0', id: 'versioned-plugin', revision: 0,
        sourceConnector: { properties: { '@class': 'example.CustomConnectorProperties', '@version': '4.6.0',
            sourceConnectorProperties: { '@version': '4.6.0', '@format': 'v1', $: 'document text' } } }
    };
    const state = channelEditState(draft, true);
    readbackFailure = 'unavailable';
    await saveChannelModel(draft, allow);
    readbackFailure = null;
    state.deployAfterSave = true;
    assert.equal(state.missingSaveReceipt, true);
    server.sourceConnector['@version'] = '4.7.0';
    server.sourceConnector.properties['@version'] = '4.7.0';
    await verifyChannelForDeployment(draft);
    const document = server.sourceConnector.properties.sourceConnectorProperties;
    for (const [key, value] of [['@version', '4.7.0'], ['@format', 'v2'], ['$', 'changed document']]) {
        const previous = document[key];
        document[key] = value;
        await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
        document[key] = previous;
    }
}

// 4.7 exports a default local-binding flag on a 4.6 HTTP Sender. TCP's
// response authentication recursively serializes known plugin properties.
// The connector's pluginProperties set copies unavailable plugin XML intact.
{
    server = null;
    const oauth = 'com.mirth.connect.plugins.httpauth.oauth2.OAuth2HttpAuthProperties';
    const basic = 'com.mirth.connect.plugins.httpauth.basic.BasicHttpAuthProperties';
    const unavailable = 'example.MissingProperties';
    const draft = {
        '@version': '4.7.0', id: 'old-http-tcp', revision: 0,
        sourceConnector: { properties: { '@class': 'com.mirth.connect.connectors.tcp.TcpReceiverProperties',
            pluginProperties: { [unavailable]: { '@version': '4.6.0' } },
            responseConnectorPluginProperties: { [oauth]: { '@version': '4.6.0', connectorPluginProperties: {
                [basic]: { '@version': '4.6.0', realm: 'Original' }
            } } } } },
        destinationConnectors: { connector: { properties: { '@class': 'com.mirth.connect.connectors.http.HttpDispatcherProperties' } } }
    };
    const state = channelEditState(draft, true);
    readbackFailure = 'unavailable';
    await saveChannelModel(draft, allow);
    readbackFailure = null;
    state.deployAfterSave = true;
    const response = server.sourceConnector.properties.responseConnectorPluginProperties[oauth];
    const sender = server.destinationConnectors.connector.properties;
    response['@version'] = response.connectorPluginProperties[basic]['@version'] = '4.7.0';
    sender.overrideLocalBinding = false;
    await verifyChannelForDeployment(draft);
    sender.overrideLocalBinding = true;
    await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
    sender.overrideLocalBinding = false;
    server.sourceConnector.properties.pluginProperties[unavailable]['@version'] = '4.7.0';
    await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
    server.sourceConnector.properties.pluginProperties[unavailable]['@version'] = '4.6.0';
    response.connectorPluginProperties[basic].realm = 'Different';
    await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
}

// A same-version Swing XML connector import can supply the primitive as text.
{
    server = null;
    const draft = { '@version': '4.7.0', id: 'xml-http', revision: 0, destinationConnectors: { connector: {
        properties: { '@class': 'com.mirth.connect.connectors.http.HttpDispatcherProperties', overrideLocalBinding: 'false' }
    } } };
    const state = channelEditState(draft, true);
    readbackFailure = 'unavailable';
    await saveChannelModel(draft, allow);
    readbackFailure = null;
    state.deployAfterSave = true;
    server.destinationConnectors.connector.properties.overrideLocalBinding = false;
    await verifyChannelForDeployment(draft);
}

// Stock OIE omits ArrayList's class attribute on these List fields. Empty
// lists return as null. The contents and order of a populated list still matter.
for (const [className, fields, entry, rows] of [
    ['http.HttpReceiverProperties', ['staticResources'], 'com.mirth.connect.connectors.http.HttpStaticResource',
        [{ contextPath: '/a' }, { contextPath: '/b' }]],
    ['vm.VmDispatcherProperties', ['mapVariables'], 'string', ['a', 'b']],
    ['smtp.SmtpDispatcherProperties', ['attachments'], 'com.mirth.connect.connectors.smtp.Attachment',
        [{ name: 'a' }, { name: 'b' }]],
    ['ws.WebServiceDispatcherProperties', ['attachmentNames', 'attachmentContents', 'attachmentTypes'], 'string', ['a', 'b']]
]) {
    for (const values of [[], rows]) {
        server = null;
        const properties = { '@class': 'com.mirth.connect.connectors.' + className };
        for (const field of fields) properties[field] = { '@class': 'java.util.ArrayList', [entry]: values };
        const isSource = className.startsWith('http.');
        const draft = { id: 'list-normalization', revision: 0,
            ...(isSource ? { sourceConnector: { properties } } : { destinationConnectors: { connector: { properties } } }) };
        const state = channelEditState(draft, true);
        const create = api.channels.create;
        try {
            api.channels.create = async submitted => {
                const accepted = await create(submitted);
                const saved = (isSource ? server.sourceConnector : server.destinationConnectors.connector).properties;
                for (const field of fields) saved[field] = values.length ? { [entry]: structuredClone(values) } : null;
                return accepted;
            };
            await saveChannelModel(draft, allow);
            assert.equal(state.missingSaveReceipt, false, className);
            state.deployAfterSave = true;
            await verifyChannelForDeployment(draft);
            if (values.length) {
                const saved = (isSource ? server.sourceConnector : server.destinationConnectors.connector).properties;
                saved[fields[0]][entry].reverse();
                await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, className);
            }
        } finally { api.channels.create = create; }
    }
}

for (const missingReceipt of [false, true]) {
    server = original();
    const draft = await loadChannelForEdit('one');
    const mapperType = 'com.mirth.connect.plugins.mapper.MapperStep';
    draft.sourceConnector = {
        properties: { sourceConnectorProperties: { responseVariable: '1.0' } },
        transformer: { elements: { [mapperType]: [{ variable: '1.0' }] } }
    };
    readbackFailure = missingReceipt ? 'unavailable' : null;
    await saveChannelModel(draft, allow);
    readbackFailure = null;
    channelEditState(draft).deployAfterSave = true;
    await verifyChannelForDeployment(draft);
    server.sourceConnector.properties.sourceConnectorProperties.responseVariable = '1';
    await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/,
        'the deployment check retains exact response-variable names when a replacement reuses the revision');
    server.sourceConnector.properties.sourceConnectorProperties.responseVariable = '1.0';
    server.sourceConnector.transformer.elements[mapperType][0].variable = '1';
    await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/,
        'the deployment check also retains exact mapper variable names inside a step list');
}

// Exercise the shared import/editor conflict flow independently of an editor's
// preflight. Only an explicit false receipt permits the overriding retry.
function conflictAttempt({ firstResult = false, retryResult = true, userId = 4,
    latest = original(), consent = true, readFailure, writeFailure, invalidateAt } = {}) {
    const events = [];
    globalThis.fetch = async (url, init) => {
        assert.equal(init.method, 'GET', 'conflict resolution only reads the latest channel');
        assert.match(String(url), /\/channels\/one(?:\?|$)/);
        events.push('read');
        if (invalidateAt === 'read') discardEngineResponses();
        if (readFailure instanceof Error) throw readFailure;
        if (readFailure) return new Response('latest channel unavailable', { status: readFailure });
        return Response.json({ channel: latest });
    };
    const assertSession = captureEngineSession();
    if (invalidateAt === 'before') discardEngineResponses();
    const result = updateChannelWithConflict('one', async override => {
        events.push(`write:${override}`);
        if (writeFailure?.[override ? 'retry' : 'first']) throw writeFailure[override ? 'retry' : 'first'];
        if (invalidateAt === (override ? 'retry' : 'first')) discardEngineResponses();
        return override ? retryResult : firstResult;
    }, {
        userId,
        assertSession,
        confirmConflict: async () => {
            events.push('confirm');
            if (invalidateAt === 'prompt') discardEngineResponses();
            return consent;
        }
    });
    return { result, events };
}

for (const firstResult of [true, 'true']) {
    const attempt = conflictAttempt({ firstResult });
    assert.equal(await attempt.result, true);
    assert.deepEqual(attempt.events, ['write:false'], 'an accepted write needs no conflict read or prompt');
}
for (const firstResult of [false, 'false']) {
    const attempt = conflictAttempt({ firstResult, retryResult: 'true', userId: '8', consent: false });
    assert.equal(await attempt.result, true);
    assert.deepEqual(attempt.events, ['write:false', 'read', 'write:true'], 'same saver retries automatically, including string user IDs');
}
for (const consent of [false, true]) {
    const attempt = conflictAttempt({ consent });
    assert.equal(await attempt.result, consent);
    assert.deepEqual(attempt.events, ['write:false', 'read', 'confirm', ...(consent ? ['write:true'] : [])], 'another saver requires the overwrite decision before a retry');
}
for (const unknown of [
    { userId: null },
    { latest: { id: 'one', exportData: { metadata: {} } } },
    { userId: null, latest: { id: 'one' } }
]) {
    const attempt = conflictAttempt({ ...unknown, consent: false });
    assert.equal(await attempt.result, false);
    assert.deepEqual(attempt.events, ['write:false', 'read', 'confirm'], 'missing saver identities never imply the same user');
}
for (const latest of [null, {}, { id: 'different', exportData: { metadata: { userId: 4 } } }]) {
    const attempt = conflictAttempt({ latest });
    await assert.rejects(attempt.result);
    assert.deepEqual(attempt.events, ['write:false', 'read'], 'missing or mismatched channel identity must not authorize an overwrite');
}
for (const readFailure of [404, 503, new Error('latest transport failed')]) {
    const attempt = conflictAttempt({ readFailure });
    await assert.rejects(attempt.result, /latest channel unavailable|latest transport failed/);
    assert.deepEqual(attempt.events, ['write:false', 'read'], 'failed conflict prerequisites cannot prompt or replay the write');
}
for (const firstResult of [null, '', {}, 1, 'TRUE']) {
    const attempt = conflictAttempt({ firstResult });
    await assert.rejects(attempt.result, /engine did not confirm the channel save/);
    assert.deepEqual(attempt.events, ['write:false'], 'an unknown receipt is not permission to retry');
}
for (const retryResult of [false, 'false', null, '', {}, 1]) {
    const attempt = conflictAttempt({ retryResult });
    await assert.rejects(attempt.result, /engine did not confirm the channel save/);
    assert.deepEqual(attempt.events, ['write:false', 'read', 'confirm', 'write:true'], 'a refused or unconfirmed override gets no further retries');
}
for (const stage of ['first', 'retry']) {
    const failure = new Error(`lost ${stage} receipt`);
    const attempt = conflictAttempt({ writeFailure: { [stage]: failure } });
    await assert.rejects(attempt.result, error => error === failure);
    assert.deepEqual(attempt.events, stage === 'first' ? ['write:false'] : ['write:false', 'read', 'confirm', 'write:true'], 'transport failures propagate without replaying a possibly accepted write');
}
for (const [invalidateAt, expected] of [
    ['before', []],
    ['first', ['write:false']],
    ['read', ['write:false', 'read']],
    ['prompt', ['write:false', 'read', 'confirm']],
    ['retry', ['write:false', 'read', 'confirm', 'write:true']]
]) {
    const attempt = conflictAttempt({ invalidateAt });
    await assert.rejects(attempt.result, /previous session/);
    assert.deepEqual(attempt.events, expected, `session loss during ${invalidateAt} stops all subsequent stages`);
}
console.log('channel-save: shared conflict receipts, saver identity, cancellation, failure boundaries and session fencing passed');

// The shared helper must preserve the editor's original timestamp check while
// dropping that prerequisite only for a confirmed overriding retry.
let editorServer = original();
const editorWrites = [];
globalThis.fetch = async (url, init) => {
    if (init.method === 'GET') return Response.json({ channel: editorServer });
    const query = new URL(String(url), 'https://engine.invalid').searchParams;
    editorWrites.push(query);
    if (query.get('override') === 'false') return Response.json(false);
    editorServer = JSON.parse(init.body).channel;
    return Response.json(true);
};
const editorRetry = await loadChannelForEdit('one');
editorRetry.name = 'Editor conflict retry';
let editorPrompts = 0;
assert.equal(await saveChannelModel(editorRetry, {
    userId: 4,
    confirmConflict: async () => { editorPrompts++; return true; }
}), true);
assert.equal(editorPrompts, 1);
assert.equal(editorWrites.length, 2);
assert.equal(editorWrites[0].get('override'), 'false');
assert.ok(editorWrites[0].get('startEdit'), 'ordinary editor saves retain their captured timestamp');
assert.equal(editorWrites[1].get('override'), 'true');
assert.equal(editorWrites[1].has('startEdit'), false, 'confirmed overriding saves omit startEdit');
assert.equal(editorServer.name, 'Editor conflict retry');
console.log('channel-save: editor timestamp check and confirmed overwrite retry preserved');

for (const conflictAt of ['preflight', 'first PUT']) {
    for (const otherSaver of [false, true]) {
        for (const lostReadback of [false, true]) {
            let saved = { ...original(), nextMetaDataId: 2, destinationConnectors: { connector: [{ metaDataId: 1, name: 'Original' }] } };
            let writes = 0, prompts = 0, readbackUnavailable = false;
            const addConcurrentDestination = () => {
                const id = saved.nextMetaDataId++;
                saved.destinationConnectors.connector.push({ metaDataId: id, name: 'Concurrent ' + id });
                saved.exportData.metadata.userId = otherSaver ? 8 : 4;
                saved.revision++;
            };
            globalThis.fetch = async (url, init) => {
                if (init.method === 'GET') {
                    if (readbackUnavailable) {
                        readbackUnavailable = false;
                        return new Response('offline', { status: 503 });
                    }
                    return Response.json({ channel: saved });
                }
                writes++;
                if (conflictAt === 'first PUT' && writes === 1) {
                    addConcurrentDestination();
                    return Response.json(false);
                }
                const submitted = JSON.parse(init.body).channel;
                // DefaultChannelController keeps the greatest allocated destination ID
                // counter even when an authorized overwrite removes those destinations.
                const nextMetaDataId = Math.max(submitted.nextMetaDataId, saved.nextMetaDataId);
                saved = { ...submitted, nextMetaDataId };
                readbackUnavailable = lostReadback;
                return Response.json(true);
            };
            const draft = await loadChannelForEdit('one');
            draft.description = 'Approved overwrite';
            if (conflictAt === 'preflight') addConcurrentDestination();
            const options = { userId: 4, skipUnchanged: true, forDeployment: true,
                confirmConflict: async () => {
                    prompts++;
                    addConcurrentDestination(); // Another allocation while the dialog is open.
                    return true;
                } };
            assert.equal(await saveChannelModel(draft, options), true);
            assert.equal(prompts, otherSaver ? 1 : 0);
            const next = otherSaver ? 4 : 3;
            assert.equal(draft.nextMetaDataId, next, 'an accepted overwrite advances the live draft to the engine counter');
            assert.deepEqual(saved.destinationConnectors.connector.map(item => item.metaDataId), [1]);
            const state = channelEditState(draft);
            assert.equal(state.missingSaveReceipt, lostReadback);
            state.channelStageComplete = state.deployAfterSave = true;
            const acknowledgedWrites = writes;
            await verifyChannelForDeployment(draft);
            assert.equal(await saveChannelModel(draft, options), true);
            assert.equal(writes, acknowledgedWrites, 'a saved allocator checkpoint can deploy without another write');

            draft.destinationConnectors.connector.push({ metaDataId: draft.nextMetaDataId++, name: 'Added after overwrite' });
            assert.equal(await saveChannelModel(draft, options), true);
            await verifyChannelForDeployment(draft);
            assert.deepEqual(saved.destinationConnectors.connector.map(item => item.metaDataId), [1, next]);
            assert.equal(saved.nextMetaDataId, next + 1);
            saved.destinationConnectors.connector[1].name = 'A different saved route';
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
        }
    }
}
console.log('channel-save: preflight and overwrite retry preserve allocated destination IDs with or without readback');

for (const lostReadback of [false, true]) {
    for (const changedRoute of [false, true]) {
        let saved = { ...original(), nextMetaDataId: 2, destinationConnectors: { connector: [{ metaDataId: 1, name: 'Destination' }] } };
        let readsAfterWrite = 0, writes = 0;
        globalThis.fetch = async (url, init) => {
            if (init.method === 'GET') {
                if (writes && ++readsAfterWrite === 1 && lostReadback) return new Response('offline', { status: 503 });
                return Response.json({ channel: saved });
            }
            writes++;
            const submitted = JSON.parse(init.body).channel;
            // A second editor adds a destination after preflight, within the
            // engine's timestamp resolution. Both writes increment the revision.
            saved = { ...submitted, revision: saved.revision + 2, nextMetaDataId: saved.nextMetaDataId + 1 };
            if (changedRoute) saved.destinationConnectors.connector[0].name = 'Unreviewed route';
            return Response.json(true);
        };
        const draft = await loadChannelForEdit('one');
        draft.description = 'Review this version';
        await saveChannelModel(draft, allow);
        const state = channelEditState(draft);
        state.channelStageComplete = state.deployAfterSave = true;
        if (changedRoute) {
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/);
            assert.equal(draft.nextMetaDataId, 2, 'a conflicting receipt cannot replace the reviewed allocation');
        } else {
            await verifyChannelForDeployment(draft);
            assert.equal(draft.nextMetaDataId, 3);
            assert.equal(draft.revision, saved.revision);
            await saveChannelModel(draft, { ...allow, skipUnchanged: true, forDeployment: true });
            assert.equal(writes, 1, 'a verified racing allocation needs no replay');
            saved.nextMetaDataId++;
            saved.revision++;
            await assert.rejects(verifyChannelForDeployment(draft), /Reopen the channel/, 'a verified receipt pins the allocator and revision');
        }
    }
}
