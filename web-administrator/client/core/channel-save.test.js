import assert from 'node:assert/strict';
import api from './api.js';
import { decodeChannelTemplates } from './oie.js';
import { beginImportedChannelEdit, channelEditState, loadChannelForEdit, metaDataColumns, savedMetaDataColumns, saveChannelModel, updateChannelWithConflict } from './channel-save.js';
import { captureEngineSession, discardEngineResponses } from './engine-fetch.js';

const original = () => ({ id: 'one', name: 'Original', revision: 3, pluginField: { keep: 'untouched' },
    exportData: { metadata: { enabled: true, lastModified: { time: Date.now() + 86400000, timezone: 'UTC' }, userId: 8 } } });
let server = original(), readFails = false, writeFails = false, loseAfterWrite = false, accepted = true, retainRevision = false;
let readbackFailure = null, nextReadbackFailure = null;
const writes = [];
api.channels.get = async () => {
    const failure = nextReadbackFailure;
    nextReadbackFailure = null;
    if (failure === 'session ended') discardEngineResponses();
    if (readFails || failure === 'unavailable') throw new Error('offline');
    return server && decodeChannelTemplates(structuredClone(server));
};
globalThis.fetch = async (url, init) => {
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

for (const creating of [false, true]) {
    const queued = { ...original(), properties: { messageStorageMode: 'DISABLED' },
        sourceConnector: { properties: { sourceConnectorProperties: { respondAfterProcessing: false } } },
        destinationConnectors: { connector: { name: 'Archive', enabled: false,
            properties: { destinationConnectorProperties: { queueEnabled: true } } } }
    };
    server = creating ? null : queued;
    const edit = creating ? queued : await loadChannelForEdit(queued.id);
    if (creating) channelEditState(edit, true);
    const before = writes.length;
    await assert.rejects(saveChannelModel(edit, { ...allow, skipUnchanged: true }),
        /Disable source connector queueing[\s\S]*Disable destination queueing/);
    assert.equal(writes.length, before, 'even an unchanged invalid model cannot report a successful save');
    edit.properties.messageStorageMode = 'DEVELOPMENT';
    assert.equal(await saveChannelModel(edit, allow), true);
    assert.equal(writes.length, before + 1);
}

const metadataProperties = (...columns) => ({ metaDataColumns: {
    metaDataColumn: columns.map(([name, type]) => ({ name, type, mappingName: name.toLowerCase() }))
} });

for (const isNew of [false, true]) {
    server = isNew ? null : { ...original(), properties: metadataProperties(['TYPE', 'STRING']) };
    const edit = isNew ? { id: 'new-metadata', name: 'New metadata', revision: 0 } : await loadChannelForEdit('one');
    if (isNew) channelEditState(edit, true);
    const before = writes.length;
    const options = { ...allow, confirmMetaDataLoss: async () => assert.fail('invalid columns cannot be confirmed') };
    for (const name of ['', '   ', null, undefined, {}]) {
        edit.properties = { metaDataColumns: { '@class': 'linked-list', metaDataColumn: { name, type: 'STRING' } } };
        await assert.rejects(saveChannelModel(edit, options), /metadata column names cannot be blank/);
        assert.equal(writes.length, before, 'blank names must prevent both updates and creates');
    }
    edit.properties = metadataProperties(['TYPE', 'NUMBER'], ['TYPE', 'STRING']);
    await assert.rejects(saveChannelModel(edit, options), /Rename or remove the duplicate "TYPE"/);
    assert.equal(writes.length, before, 'duplicate metadata columns must prevent both updates and creates');
    edit.properties = metadataProperties(['OTHER', 'NUMBER'], ['TYPE', 'STRING']);
    assert.equal(await saveChannelModel(edit, options), true);
    assert.equal(writes.length, before + 1, 'renaming the duplicate allows the corrected draft to save');
}

// OIE JSON can turn a string column name into a primitive. Compare the
// name as text in both editors, including zero and false, without editing the wire model.
for (const name of [123, 0, false, true]) {
    const column = { name, type: 'STRING' };
    const edit = { ...original(), properties: { metaDataColumns: { metaDataColumn: column } } };
    beginImportedChannelEdit(edit);
    assert.equal(metaDataColumns(edit)[0].name, String(name));
    assert.equal(savedMetaDataColumns(edit)[0].name, String(name));
    assert.equal(column.name, name);
    server = { ...original(), properties: metadataProperties([String(name), 'STRING']) };
    const before = writes.length;
    edit.properties.metaDataColumns.metaDataColumn = [column, { ...column, name: String(name) }];
    await assert.rejects(saveChannelModel(edit, allow), /must be unique/);
    assert.equal(writes.length, before);
    edit.properties.metaDataColumns.metaDataColumn = column;
    assert.equal(await saveChannelModel(edit, allow), true, 'same name requires no data-loss confirmation');
    edit.properties.metaDataColumns = { '@class': 'linked-list' };
    assert.deepEqual(metaDataColumns(edit), []);
    const warnings = [];
    assert.equal(await saveChannelModel(edit, { ...allow, confirmMetaDataLoss: async losses => { warnings.push(...losses); return true; } }), true);
    assert.deepEqual(warnings, [{ name: String(name), previousType: 'STRING', newType: undefined }]);
    assert.deepEqual(savedMetaDataColumns(edit), []);
    assert.deepEqual(server.properties.metaDataColumns, { '@class': 'linked-list' });
}

for (const imported of [false, true]) {
    server = { ...original(), properties: metadataProperties(['TYPE', 'STRING']) };
    const edit = imported ? structuredClone(server) : await loadChannelForEdit('one');
    if (imported) beginImportedChannelEdit(edit);
    server.properties = metadataProperties(['TYPE', 'NUMBER'], ['ADDED', 'STRING']);
    server.revision++;
    const before = writes.length;
    const warnings = [];
    let consent = false;
    let conflicts = 0;
    const options = {
        userId: imported ? 4 : 8,
        skipUnchanged: true,
        confirmConflict: async () => { conflicts++; return true; },
        confirmMetaDataLoss: async columns => { warnings.push(columns); return consent; }
    };
    assert.equal(await saveChannelModel(edit, options), false);
    assert.equal(writes.length, before, 'cancelling the current schema warning sends no write');
    assert.deepEqual(savedMetaDataColumns(edit), metadataProperties(['TYPE', 'STRING']).metaDataColumns.metaDataColumn);
    consent = true;
    assert.equal(await saveChannelModel(edit, options), true);
    assert.equal(writes.length, before + 1);
    assert.equal(conflicts, imported ? 2 : 0, 'a same-user change skips only the generic conflict prompt');
    const losses = [
        { name: 'TYPE', previousType: 'NUMBER', newType: 'STRING' },
        { name: 'ADDED', previousType: 'STRING', newType: undefined }
    ];
    assert.deepEqual(warnings, [losses, losses], 'retry requires fresh consent to the current saved schema');
}

server = original();
const scriptDraft = await loadChannelForEdit('one');
const invalidScript = 'var invalid = ;';
const scriptSave = { ...allow, skipUnchanged: true, validateScripts: async submitted => submitted.deployScript !== invalidScript };
scriptDraft.deployScript = invalidScript;
assert.equal(await saveChannelModel(scriptDraft, scriptSave), true);
assert.equal(server.exportData.metadata.enabled, false, 'save forces the invalid channel disabled');

const disabledWrites = writes.length;
scriptDraft.exportData.metadata.enabled = true;
assert.equal(await saveChannelModel(scriptDraft, scriptSave), true);
assert.equal(writes.length, disabledWrites, 'retrying only Enabled on an invalid channel does not rewrite the same disabled model');
assert.equal(scriptDraft.exportData.metadata.enabled, false, 'an unchanged invalid save clears the live Enabled selection');

const getChannel = api.channels.get;
for (const [outcome, validation, error] of [
    ['enabled by another operator', false, /saved channel changed while preparing to save/],
    ['enabled by another operator', 'unavailable', /saved channel changed while preparing to save/],
    ['enabled by another operator', null, /saved channel changed while preparing to save/],
    ['removed', false, /channel was removed/],
    ['offline', false, /could not verify the saved channel/i],
    ['session ended', false, /previous session/],
    ['draft edited', false, /draft changed while preparing to save/]
]) {
    const enabled = validation === false;
    scriptDraft.exportData.metadata.enabled = enabled;
    const baseline = channelEditState(scriptDraft).workingBaseline;
    try {
        await assert.rejects(saveChannelModel(scriptDraft, {
            ...scriptSave,
            validateScripts: async () => {
                if (outcome === 'enabled by another operator') server.exportData.metadata.enabled = true;
                api.channels.get = async () => {
                    if (outcome === 'removed') return null;
                    if (outcome === 'offline') throw new Error('offline');
                    if (outcome === 'session ended') discardEngineResponses();
                    if (outcome === 'draft edited') scriptDraft.description = 'Edited during the final read';
                    return getChannel();
                };
                return validation;
            }
        }), error, outcome);
        assert.equal(writes.length, disabledWrites, 'failed verification sends no write');
        assert.equal(scriptDraft.exportData.metadata.enabled, enabled, 'failed verification preserves the pending Enable selection');
        assert.equal(channelEditState(scriptDraft).workingBaseline, baseline);
        assert.equal(channelEditState(scriptDraft).savedScriptIssue, 'invalid', 'failed verification preserves the previous validation result');
        if (outcome === 'draft edited') assert.equal(scriptDraft.description, 'Edited during the final read');
    } finally {
        api.channels.get = getChannel;
        server.exportData.metadata.enabled = false;
        scriptDraft.exportData.metadata.enabled = false;
        delete scriptDraft.description;
    }
}

scriptDraft.deployScript = 'return;';
assert.equal(await saveChannelModel(scriptDraft, scriptSave), true);
assert.equal(server.exportData.metadata.enabled, false, 'fixing the script alone does not enable the channel');
assert.equal(channelEditState(scriptDraft).savedScriptIssue, undefined);

for (const dirty of [false, true]) {
    server = original();
    const edit = await loadChannelForEdit('one');
    if (dirty) edit.name = 'Pending edits';
    server.exportData.metadata.enabled = false;
    const options = { ...cancel, userId: 8, skipUnchanged: true };
    assert.equal(await saveChannelModel(edit, options), true);
    assert.equal(writes.at(-1).submitted.exportData.metadata.enabled, false, 'the previous saver does not implicitly undo a later disable');
    assert.equal(edit.exportData.metadata.enabled, false);
    const before = writes.length;
    assert.equal(await saveChannelModel(edit, options), true);
    assert.equal(writes.length, before, 'the accepted disabled save rebases the draft');
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, options), true);
    assert.equal(writes.length, before + 1);
    assert.equal(server.exportData.metadata.enabled, true, 'checking Enabled after acknowledging the disabled state is deliberate');
}

server = original();
const readbackDisabled = await loadChannelForEdit('one');
readbackDisabled.name = 'Saved before a concurrent disable';
const beforeReadback = writes.length;
api.channels.get = async () => {
    if (writes.length > beforeReadback) server.exportData.metadata.enabled = false;
    return getChannel();
};
try {
    assert.equal(await saveChannelModel(readbackDisabled, allow), true);
} finally {
    api.channels.get = getChannel;
}
assert.equal(writes.at(-1).submitted.exportData.metadata.enabled, true);
assert.equal(readbackDisabled.exportData.metadata.enabled, false, 'an acknowledged readback reconciles a concurrent disable');
assert.equal(await saveChannelModel(readbackDisabled, { ...allow, skipUnchanged: true }), true);
assert.equal(writes.length, beforeReadback + 1, 'the disabled readback rebases the clean draft');
readbackDisabled.description = 'Only the description changed';
assert.equal(await saveChannelModel(readbackDisabled, allow), true);
assert.equal(writes.at(-1).submitted.exportData.metadata.enabled, false);

const savedEnabled = /accepted a disabled channel save and now reports the channel enabled/;
for (const mode of ['normal write', 'retained revision', 'edit during write', 'edit during readback']) {
    server = original();
    if (mode === 'retained revision') server.deployScript = invalidScript;
    const edit = await loadChannelForEdit('one');
    edit.deployScript = invalidScript;
    const before = writes.length;
    const fetchChannel = globalThis.fetch;
    retainRevision = mode === 'retained revision';
    globalThis.fetch = async (...args) => {
        const response = await fetchChannel(...args);
        if (mode === 'edit during write') edit.description = 'Edited during write';
        return response;
    };
    api.channels.get = async () => {
        if (writes.length > before) {
            server.exportData.metadata.enabled = true;
            if (mode === 'edit during readback') {
                edit.deployScript = 'return;';
                edit.exportData.metadata.enabled = true;
            }
        }
        return getChannel();
    };
    try {
        await assert.rejects(saveChannelModel(edit, scriptSave), savedEnabled);
    } finally {
        retainRevision = false;
        globalThis.fetch = fetchChannel;
        api.channels.get = getChannel;
    }
    assert.equal(writes.length, before + 1, 'readback must not automatically overwrite a concurrent Enable');
    assert.equal(writes.at(-1).submitted.exportData.metadata.enabled, false);
    assert.equal(edit.revision, server.revision, 'the accepted write retains the actual saved revision');
    assert.deepEqual(channelEditState(edit).savedSnapshot, server, 'the saved snapshot reflects the observed Enable');
    assert.equal(server.exportData.metadata.enabled, true);
    assert.equal(edit.exportData.metadata.enabled, mode === 'edit during readback');
    // Validation can normalize the retry back to the previous working baseline.
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(writes.length, before + 2);
    assert.equal(server.exportData.metadata.enabled, mode === 'edit during readback');
    assert.equal(server.deployScript, edit.deployScript);
    if (mode === 'edit during write') assert.equal(server.description, 'Edited during write');
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(writes.length, before + 2, 'a confirmed retry can resume later stages without more writes');
}

for (const initial of ['enabled', 'disabled', 'new']) {
    server = original();
    const isNew = initial === 'new';
    if (initial === 'disabled') server.exportData.metadata.enabled = false;
    const edit = isNew ? { ...server, id: 'interrupted-scripts' } : await loadChannelForEdit('one');
    if (isNew) {
        server = null;
        channelEditState(edit, true);
    }
    const before = writes.length;
    const baseline = channelEditState(edit).workingBaseline;
    edit.exportData.metadata.enabled = true;
    edit.deployScript = invalidScript;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    loseAfterWrite = false;
    assert.equal(edit.exportData.metadata.enabled, false, 'an invalid write with a lost receipt clears the stale Enable choice');
    assert.equal(channelEditState(edit).workingBaseline, baseline, 'a lost receipt does not mark the draft clean');
    edit.deployScript = 'return;';
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(edit.exportData.metadata.enabled, false);
    const attempts = writes.slice(before);
    assert.deepEqual(attempts.map(write => write.submitted.exportData.metadata.enabled), [false, false]);
    assert.equal(attempts.filter(write => write.url.endsWith('/channels')).length, isNew ? 1 : 0);
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(writes.length, before + 2, 'an acknowledged retry establishes a clean disabled baseline');
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(server.exportData.metadata.enabled, true, 'a new Enable choice after the retry is preserved');
}

for (const mode of ['invalid scripts', 'manual disable', 'retained revision', 'later pruning change', 'later archive change', 'no explicit check']) {
    server = original();
    const edit = await loadChannelForEdit('one');
    const manual = mode === 'manual disable' || mode === 'retained revision';
    if (manual) edit.exportData.metadata.enabled = false;
    else edit.deployScript = invalidScript;
    if (mode === 'manual disable') edit.name = 'Changed before disabling';
    edit.exportData.metadata.pruningSettings = { pruneMetaDataDays: 30 };
    const before = writes.length;
    retainRevision = mode === 'retained revision';
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    loseAfterWrite = false;
    retainRevision = false;
    assert.equal(edit.exportData.metadata.enabled, false);
    // XStream restores a missing primitive in a submitted settings object as false.
    server.exportData.metadata.pruningSettings.archiveEnabled = mode === 'later archive change';
    server.exportData.metadata.pruningSettings.pruneErroredMessages = false;
    if (mode === 'later pruning change') server.exportData.metadata.pruningSettings.pruneMetaDataDays = 15;
    if (!manual) edit.deployScript = 'return;';
    if (mode !== 'no explicit check') edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    const enable = !['later pruning change', 'later archive change', 'no explicit check'].includes(mode);
    assert.deepEqual(writes.slice(before).map(write => write.submitted.exportData.metadata.enabled), [false, enable], mode);
    assert.equal(server.exportData.metadata.enabled, enable);
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(writes.length, before + 2, 'the acknowledged retry is clean');
}

for (const mode of ['not committed', 'committed', 'enabled retry', 'no enable', 'remote change', 'session ended']) {
    server = original();
    const edit = await loadChannelForEdit('one');
    const before = writes.length;
    edit.exportData.metadata.enabled = false;
    edit.name = 'First change';
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    edit.name = 'Second change';
    const retryEnabled = mode === 'enabled retry';
    if (retryEnabled) edit.exportData.metadata.enabled = true;
    writeFails = mode !== 'committed';
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost (create )?response/);
    loseAfterWrite = writeFails = false;
    if (mode === 'remote change') server.name = 'Another edit';
    if (mode === 'session ended') discardEngineResponses();
    if (mode !== 'no enable') edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    const enable = ['not committed', 'committed', 'enabled retry'].includes(mode);
    assert.deepEqual(writes.slice(before).map(write => write.submitted.exportData.metadata.enabled), [false, retryEnabled, enable], mode);
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    assert.equal(writes.length, before + 3, 'a confirmed retry establishes a clean baseline');
}

for (const { counter, advances, enable } of [
    { counter: 3, advances: true, enable: true },
    { counter: 2, advances: true, enable: false },
    { counter: 4, advances: true, enable: false },
    { counter: 3, advances: false, enable: false }
]) {
    server = { ...original(), nextMetaDataId: 2 };
    const edit = await loadChannelForEdit('one');
    server.nextMetaDataId = 3;
    server.revision++;
    server.exportData.metadata.userId = scriptSave.userId;
    edit.deployScript = invalidScript;
    const before = writes.length;
    retainRevision = !advances;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    loseAfterWrite = false;
    retainRevision = false;
    assert.equal(edit.exportData.metadata.enabled, false);
    server.nextMetaDataId = counter;
    edit.deployScript = 'return;';
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    const attempts = writes.slice(before);
    assert.deepEqual(attempts.map(write => write.submitted.exportData.metadata.enabled), [false, enable]);
    assert.deepEqual(attempts.map(write => write.submitted.nextMetaDataId), [2, 2]);
}

for (const mode of ['engine version', 'older connector', 'wrong root version', 'wrong nested version', 'changed script']) {
    const rootVersion = mode === 'older connector' ? '4.7.0' : '4.6.0';
    const edit = { ...original(), revision: 0, '@version': rootVersion,
        sourceConnector: { '@version': '4.6.0', properties: { '@version': '4.6.0' } }, deployScript: invalidScript, preprocessingScript: 'return "4.6.0";' };
    beginImportedChannelEdit(edit);
    server = { ...original(), '@version': '4.7.0' };
    server.exportData.metadata.userId = scriptSave.userId;
    const before = writes.length;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    loseAfterWrite = false;
    server['@version'] = mode === 'wrong root version' ? '4.8.0' : '4.7.0';
    server.sourceConnector['@version'] = '4.7.0';
    server.sourceConnector.properties['@version'] = mode === 'wrong nested version' ? '4.8.0' : '4.7.0';
    if (mode === 'changed script') server.preprocessingScript = 'return "4.7.0";';
    edit.deployScript = 'return;';
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    const attempts = writes.slice(before);
    assert.deepEqual(attempts.map(write => write.submitted.exportData.metadata.enabled), [false, mode === 'engine version' || mode === 'older connector'], mode);
    assert.deepEqual(attempts.map(write => write.submitted['@version']), [rootVersion, rootVersion]);
    assert.deepEqual(attempts.map(write => write.submitted.sourceConnector.properties['@version']), ['4.6.0', '4.6.0']);
}

// Compare the submitted connector with the form persisted by the release serializers.
const list = { '@class': 'java.util.ArrayList' };
const variables = { mapVariables: { ...list, string: ['a', 'b'] } };
const writer = 'vm.VmDispatcherProperties';
const sender = 'http.HttpDispatcherProperties';
for (const [type, submitted, persisted, enable, version = '4.7.0'] of [
    [writer, variables, { mapVariables: { string: ['a', 'b'] } }, true, '4.6.0'],
    ['http.HttpReceiverProperties', { staticResources: list }, { staticResources: '' }, true],
    ['smtp.SmtpDispatcherProperties', { attachments: list }, { attachments: '' }, true],
    ['ws.WebServiceDispatcherProperties', { attachmentNames: list, attachmentContents: list, attachmentTypes: list },
        { attachmentNames: '', attachmentContents: '', attachmentTypes: '' }, true],
    [sender, {}, { overrideLocalBinding: false }, true],
    [sender, {}, { overrideLocalBinding: false }, false, '4.6.0'],
    [sender, {}, { overrideLocalBinding: true }, false],
    [sender, {}, { overrideLocalBinding: false, localAddress: '127.0.0.1' }, false],
    [writer, variables, { mapVariables: { string: ['b', 'a'] } }, false],
    [writer, { mapVariables: list }, {}, false],
    [writer, { mapVariables: { '@class': 'java.util.LinkedList' } }, { mapVariables: '' }, false],
    [writer, { other: list }, { other: '' }, false],
    ['other.Properties', { mapVariables: list }, { mapVariables: '' }, false]
]) {
    server = { ...original(), '@version': version };
    const edit = await loadChannelForEdit('one');
    const properties = { '@class': 'com.mirth.connect.connectors.' + type, ...submitted };
    const source = type === 'http.HttpReceiverProperties';
    const connector = channel => source ? channel.sourceConnector : channel.destinationConnectors.connector;
    if (source) edit.sourceConnector = { properties };
    else edit.destinationConnectors = { connector: { properties } };
    edit.exportData.metadata.enabled = false;
    const before = writes.length;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(edit, scriptSave), /lost create response/);
    loseAfterWrite = false;
    connector(server).properties = { '@class': properties['@class'], ...persisted };
    edit.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(edit, scriptSave), true);
    const attempts = writes.slice(before).map(write => write.submitted);
    assert.deepEqual(attempts.map(channel => channel.exportData.metadata.enabled), [false, enable], type + ' ' + version);
    assert.deepEqual(connector(attempts[1]).properties, connector(attempts[0]).properties, 'comparison must not change the payload');
}

for (const mode of ['explicit check', 'script-only retry', 'later save by another user']) {
    const imported = { ...original(), revision: 0, deployScript: invalidScript };
    beginImportedChannelEdit(imported);
    // Another tab saved the imported ID after this draft was opened.
    server = original();
    server.exportData.metadata.userId = scriptSave.userId;
    let conflicts = 0, metadataWarnings = 0;
    const options = { ...scriptSave,
        confirmConflict: async () => { conflicts++; return true; },
        confirmMetaDataLoss: async () => { metadataWarnings++; return true; }
    };
    const before = writes.length;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(imported, options), /lost create response/);
    loseAfterWrite = false;
    assert.equal(channelEditState(imported).isNew, true);
    assert.equal(imported.exportData.metadata.enabled, false);

    if (mode === 'later save by another user') {
        server.exportData.metadata.userId = 8;
        server.properties = metadataProperties(['LATE', 'STRING']);
        server.revision++;
    }
    imported.deployScript = 'return;';
    if (mode !== 'script-only retry') imported.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(imported, options), true);
    const attempted = writes.slice(before);
    assert.ok(attempted.every(write => /\/channels\/one\?/.test(write.url)), 'an occupied ID uses PUT on both attempts');
    assert.deepEqual(attempted.map(write => write.submitted.exportData.metadata.enabled), [false, mode === 'explicit check'], mode);
    assert.equal(conflicts, mode === 'later save by another user' ? 1 : 0);
    assert.equal(metadataWarnings, conflicts);
}

server = original();
server.exportData.metadata.enabled = false;
const unsentInvalid = await loadChannelForEdit('one');
unsentInvalid.exportData.metadata.enabled = true;
unsentInvalid.deployScript = invalidScript;
const beforeRecheck = writes.length;
await assert.rejects(saveChannelModel(unsentInvalid, {
    ...scriptSave,
    validateScripts: async () => {
        readFails = true;
        return false;
    }
}), /could not verify the saved channel/i);
readFails = false;
assert.equal(writes.length, beforeRecheck);
assert.equal(unsentInvalid.exportData.metadata.enabled, true, 'an invalid draft remains unchanged if the final read prevents its write');
accepted = false;
assert.equal(await saveChannelModel(unsentInvalid, { ...scriptSave, ...cancel }), false);
accepted = true;
assert.equal(writes.length, beforeRecheck + 1);
assert.equal(unsentInvalid.exportData.metadata.enabled, true, 'a rejected write followed by overwrite cancellation leaves the draft unchanged');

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

for (const mode of ['explicit check', 'untouched', 'remote disable', 'different list']) {
    server = null;
    const interrupted = { id: 'interrupted', name: 'Interrupted creation', revision: 0, '@version': '4.7.0',
        destinationConnectors: { connector: { properties: { '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties', ...variables } } },
        exportData: { metadata: { enabled: mode === 'remote disable', pruningSettings: { pruneMetaDataDays: 30 } } } };
    channelEditState(interrupted, true);
    const before = writes.length;
    loseAfterWrite = true;
    await assert.rejects(saveChannelModel(interrupted, scriptSave), /lost create response/);
    loseAfterWrite = false;
    server.destinationConnectors.connector.properties.mapVariables = { string: mode === 'different list' ? ['a'] : ['a', 'b'] };
    if (mode === 'different list') {
        interrupted.exportData.metadata.enabled = true;
        await assert.rejects(saveChannelModel(interrupted, scriptSave), /interrupted creation could not be verified/);
        assert.equal(writes.length, before + 1);
        continue;
    }
    server.exportData.metadata.enabled = false;
    server.exportData.metadata.pruningSettings.pruneErroredMessages = false;
    server.exportData.channelTags = server.exportData.dependencyIds = server.exportData.dependentIds = '';
    if (mode === 'explicit check') interrupted.exportData.metadata.enabled = true;
    assert.equal(await saveChannelModel(interrupted, scriptSave), true);
    const attempts = writes.slice(before);
    assert.equal(attempts.filter(write => write.url.endsWith('/channels')).length, 1);
    assert.equal(attempts.length, mode === 'explicit check' ? 2 : 1);
    assert.equal(server.exportData.metadata.enabled, mode === 'explicit check');
    assert.equal(interrupted.exportData.metadata.enabled, server.exportData.metadata.enabled);
}

for (const lostReceipt of [false, true]) {
    server = null;
    const draft = { id: 'created-disabled', name: 'Created Disabled', revision: 0, deployScript: invalidScript };
    channelEditState(draft, true);
    const before = writes.length;
    loseAfterWrite = lostReceipt;
    api.channels.get = async () => {
        if (server) server.exportData.metadata.enabled = true;
        return getChannel();
    };
    try {
        if (lostReceipt) {
            await assert.rejects(saveChannelModel(draft, scriptSave), /lost create response/);
            loseAfterWrite = false;
            assert.equal(channelEditState(draft).isNew, true);
        }
        await assert.rejects(saveChannelModel(draft, scriptSave), savedEnabled);
    } finally {
        loseAfterWrite = false;
        api.channels.get = getChannel;
    }
    assert.equal(channelEditState(draft).isNew, false, 'the enabled readback still verifies creation');
    assert.equal(writes.length, before + 1, 'creation recovery sends no write before surfacing the conflict');
    assert.match(writes.at(-1).url, /\/channels$/);
    assert.equal(server.exportData.metadata.enabled, true);
    assert.equal(draft.exportData.metadata.enabled, false);
    assert.equal(await saveChannelModel(draft, scriptSave), true);
    assert.equal(writes.length, before + 2);
    assert.match(writes.at(-1).url, /\/channels\/created-disabled\?/);
    assert.equal(server.exportData.metadata.enabled, false);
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

for (const status of [204, 404]) {
    server = null;
    const imported = { id: `imported-${status}`, name: 'Imported channel', revision: 0 };
    beginImportedChannelEdit(imported);
    const concurrent = { ...original(), id: imported.id, properties: metadataProperties(['SHARED', 'STRING']) };
    concurrent.exportData.metadata.enabled = false;
    let reads = 0;
    api.channels.get = async id => {
        reads++;
        const current = await getChannel(id);
        if (!current && status === 404) throw Object.assign(new Error('Not found'), { status });
        return current;
    };
    const before = writes.length;
    try {
        await assert.rejects(saveChannelModel(imported, {
            ...allow,
            validateScripts: async () => { server = concurrent; return true; }
        }), /channel with this id appeared/i);
        assert.equal(reads, 2);
        assert.equal(writes.length, before, 'POST must not replace the channel that appeared during validation');
        assert.equal(server, concurrent);
        assert.equal(channelEditState(imported).isNew, true);
        assert.equal(channelEditState(imported).creationAttempts, undefined);
        server = null;
        assert.equal(await saveChannelModel(imported, allow), true);
        assert.equal(reads, 5, 'stable absence is checked twice before POST, followed by readback');
        assert.equal(writes.length, before + 1);
    } finally {
        api.channels.get = getChannel;
    }
}

server = null;
const uncertain = { id: 'late-create', name: 'Late acknowledgement', revision: 0 };
channelEditState(uncertain, true);
writeFails = true;
await assert.rejects(saveChannelModel(uncertain, allow), /lost response/);
writeFails = false;
const firstAttempt = writes.at(-1).submitted;
const beforeLateCreate = writes.length;
await assert.rejects(saveChannelModel(uncertain, {
    ...allow,
    confirmCreationRetry: async () => {
        server = { ...structuredClone(firstAttempt), revision: 1 };
        return true;
    }
}), /channel with this id appeared/i);
assert.equal(writes.length, beforeLateCreate, 'a late commit during retry consent prevents a duplicate POST');
assert.equal(channelEditState(uncertain).isNew, true, 'a blocked retry does not mark the draft clean');
assert.equal(channelEditState(uncertain).creationAttempts.length, 1);
assert.equal(await saveChannelModel(uncertain, { ...allow, skipUnchanged: true }), true);
assert.equal(writes.length, beforeLateCreate, 'the next save can recover the verified late commit without a new write');
assert.equal(channelEditState(uncertain).isNew, false);

server = null;
const unreadableImport = { id: 'unreadable-import', name: 'Unreadable import', revision: 0 };
beginImportedChannelEdit(unreadableImport);
const beforeUnreadable = writes.length;
await assert.rejects(saveChannelModel(unreadableImport, {
    ...allow,
    validateScripts: async () => { readFails = true; return true; }
}), /could not verify that the channel id is still available/i);
readFails = false;
assert.equal(writes.length, beforeUnreadable);
assert.equal(channelEditState(unreadableImport).creationAttempts, undefined);
assert.equal(await saveChannelModel(unreadableImport, allow), true);
assert.equal(writes.length, beforeUnreadable + 1);
console.log('channel-save: checks imported and retried IDs for late creation or an unreadable engine before POST');

// Reading one repeated XML child yields a singleton, without changing the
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

// Form primitives and their exact XML text agree. Java Strings retain their spelling.
const createChannel = api.channels.create;
api.channels.create = async submitted => {
    server = { ...structuredClone(submitted), revision: 1 };
    writes.push({ url: '/channels', submitted });
    throw new Error('lost create response');
};
for (const [submitted, persisted] of [
    ['123', 123], ['true', true], ['false', false],
    ...['-0', '12.50', '1e3', '-2.5E-2', 'null', 'first\rsecond', 'first\r\nsecond',
        '9007199254740993'].map(value => [value, value]),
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
for (const [submitted, persisted] of [['001', 1], ['+1', 1], ['123\n', 123], ['123\r', 123], ['true', false], ['null', 'Null'], ['123', 124],
    ['-0', 0], ['12.50', 12.5], ['1e3', 1000], ['null', null], ['9007199254740993', 9007199254740992],
    ['first\rsecond', 'first\nsecond'], ['first\r\nsecond', 'first\nsecond']]) {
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
api.channels.create = createChannel;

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

// Exercise the shared import/editor conflict flow independently of an editor's
// preflight. Only an explicit false receipt permits the overriding retry.
function conflictAttempt({ firstResult = false, retryResult = true, userId = 4,
    latest = original(), consent = true, readFailure, writeFailure, invalidateAt } = {}) {
    const events = [];
    api.channels.get = async id => {
        assert.equal(id, 'one');
        events.push('read');
        if (invalidateAt === 'read') discardEngineResponses();
        if (readFailure instanceof Error) throw readFailure;
        if (readFailure) throw Object.assign(new Error('latest channel unavailable'), { status: readFailure });
        return structuredClone(latest);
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
api.channels.get = async () => structuredClone(editorServer);
globalThis.fetch = async (url, init) => {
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

const guardedWrites = [];
globalThis.fetch = async (_url, init) => {
    editorServer = JSON.parse(init.body).channel;
    guardedWrites.push(editorServer);
    return Response.json(true);
};
const savedChannelChanged = /saved channel changed while preparing to save/;
const sameUser = {
    userId: 8,
    confirmConflict: async () => assert.fail('same-user changes must not prompt for overwrite')
};
editorServer = original();
const validatingDraft = await loadChannelForEdit('one');
validatingDraft.name = 'Edit during validation';
await assert.rejects(saveChannelModel(validatingDraft, {
    ...sameUser,
    validateScripts: async () => {
        // Disable updates metadata without changing the revision or save time.
        editorServer.exportData.metadata.enabled = false;
        return true;
    }
}), savedChannelChanged);
assert.equal(guardedWrites.length, 0);
assert.equal(validatingDraft.exportData.metadata.enabled, true, 'a blocked save leaves the draft untouched');
assert.equal(await saveChannelModel(validatingDraft, { ...sameUser, validateScripts: async () => true }), true);
assert.equal(guardedWrites.at(-1).exportData.metadata.enabled, false, 'retry respects the now-visible Disable');

editorServer = { ...original(), properties: metadataProperties(['TYPE', 'STRING']) };
const consentingDraft = await loadChannelForEdit('one');
consentingDraft.properties = metadataProperties(['TYPE', 'NUMBER']);
const lossesBeforeSave = [];
const consent = {
    ...sameUser,
    confirmMetaDataLoss: async columns => {
        lossesBeforeSave.push(columns.map(column => column.name));
        if (lossesBeforeSave.length === 1) {
            editorServer.properties = metadataProperties(['TYPE', 'STRING'], ['YEAR', 'NUMBER']);
            editorServer.revision++;
        }
        return true;
    }
};
await assert.rejects(saveChannelModel(consentingDraft, consent), savedChannelChanged);
assert.equal(guardedWrites.length, 1, 'consent for the first schema does not authorize a later schema');
assert.equal(await saveChannelModel(consentingDraft, consent), true);
assert.deepEqual(lossesBeforeSave, [['TYPE'], ['TYPE', 'YEAR']]);
assert.equal(guardedWrites.length, 2);
console.log('channel-save: rechecks saved state after validation and metadata consent, and retries against fresh data');

for (const outcome of ['cancel', 'accept', 'session ended', 'new schema', 'unreadable']) {
    editorServer = { ...original(), properties: metadataProperties(['TYPE', 'STRING']) };
    let unreadable = false;
    api.channels.get = async () => {
        if (unreadable) throw new Error('offline');
        return structuredClone(editorServer);
    };
    const edit = await loadChannelForEdit('one');
    edit.properties = metadataProperties(['TYPE', 'NUMBER']);
    const events = [];
    let raced = false;
    globalThis.fetch = async (url, init) => {
        const override = new URL(String(url), 'https://engine.invalid').searchParams.get('override');
        events.push(`write:${override}`);
        if (!raced) {
            raced = true;
            editorServer.properties = metadataProperties(['TYPE', 'STRING'], ['LATE', 'STRING']);
            editorServer.revision++;
            return Response.json(false);
        }
        editorServer = JSON.parse(init.body).channel;
        return Response.json(true);
    };
    const options = {
        ...allow,
        confirmConflict: async () => { events.push('conflict'); return true; },
        confirmMetaDataLoss: async columns => {
            const names = columns.map(column => column.name).join(',');
            events.push(`loss:${names}`);
            if (names === 'LATE' && outcome === 'session ended') discardEngineResponses();
            if (names === 'LATE' && outcome === 'new schema') {
                editorServer.properties = metadataProperties(['TYPE', 'STRING'], ['LATE', 'STRING'], ['NEW', 'NUMBER']);
                editorServer.revision++;
            }
            if (names === 'LATE' && outcome === 'unreadable') unreadable = true;
            return names !== 'LATE' || outcome !== 'cancel';
        }
    };
    const attempt = saveChannelModel(edit, options);
    if (outcome === 'session ended') await assert.rejects(attempt, /previous session/);
    else if (outcome === 'new schema') await assert.rejects(attempt, savedChannelChanged);
    else if (outcome === 'unreadable') await assert.rejects(attempt, /could not verify the saved channel/i);
    else assert.equal(await attempt, outcome === 'accept');
    assert.deepEqual(events, ['loss:TYPE', 'write:false', 'conflict', 'loss:LATE',
        ...(outcome === 'accept' ? ['write:true'] : [])], 'the overwrite requires consent to newly discovered losses only');
    if (outcome === 'cancel') {
        assert.deepEqual(editorServer.properties, metadataProperties(['TYPE', 'STRING'], ['LATE', 'STRING']));
        events.length = 0;
        assert.equal(await saveChannelModel(edit, options), true);
        assert.deepEqual(events, ['conflict', 'loss:TYPE,LATE', 'write:false'], 'retry rechecks all losses from the latest schema');
    }
    if (outcome === 'new schema' || outcome === 'unreadable') {
        unreadable = false;
        events.length = 0;
        assert.equal(await saveChannelModel(edit, options), true);
        const losses = outcome === 'new schema' ? 'TYPE,LATE,NEW' : 'TYPE,LATE';
        assert.deepEqual(events, ['conflict', `loss:${losses}`, 'write:false'], 'retry requires consent to the fresh schema');
    }
}
console.log('channel-save: metadata warning covers current and late schemas, cancellation, retry and session fencing');

editorServer = original();
const lateDisabled = await loadChannelForEdit('one');
beginImportedChannelEdit(lateDisabled, submitted => `<channel><enabled>${submitted.exportData.metadata.enabled}</enabled></channel>`);
lateDisabled.name = 'Pending initial write';
const overrideWrites = [];
api.channels.update = async (_id, body, override) => {
    overrideWrites.push(body);
    if (!override) {
        editorServer.exportData.metadata.enabled = false;
        return false;
    }
    return true;
};
assert.equal(await saveChannelModel(lateDisabled, { ...allow, userId: 8 }), true);
assert.deepEqual(overrideWrites, ['<channel><enabled>true</enabled></channel>', '<channel><enabled>false</enabled></channel>']);
assert.equal(channelEditState(lateDisabled).savedSnapshot, overrideWrites[1]);
assert.equal(lateDisabled.exportData.metadata.enabled, false);
console.log('channel-save: preserves known disabled state across stale saves, lost receipts and serialized overrides');
