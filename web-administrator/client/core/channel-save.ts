import api from './api.js';
import { destinationsOf, encodeChannelTemplates } from './oie.js';
import { captureEngineSession } from './engine-fetch.js';
import { normalizeChannelDataTypeArrays } from './datatype-arrays.js';
import { isResponseNameField } from './response-variables.js';
import type { ChannelTag, WireChannel } from './wire-types.js';

type TagIdentity = Pick<ChannelTag, 'id' | 'name'> & { unconfirmed?: boolean };
type EditState = {
    isNew: boolean;
    baseline: string | null;
    workingBaseline: string | null;
    saving: boolean;
    channelStageComplete?: boolean;
    deployAfterSave?: boolean;
    missingSaveReceipt?: boolean;
    tagBaseline?: TagIdentity[];
    // Explicit additions/removals survive refreshes until the write is accepted.
    editedTags?: TagIdentity[];
    // An ID supplied by the engine can outlive the tag name displayed in the editor.
    knownTagIds?: Set<string>;
    creationAttempts?: any[];
};
const sessions = new WeakMap<object, EditState>();
const clone = (value: any): any => JSON.parse(JSON.stringify(value));

/** Repair File settings left by older web clients without changing intentional
 * anonymous credentials (including a custom password with a blank username). */
function repairFileCredentials(channel: any): boolean {
    const destinations = channel?.destinationConnectors?.connector;
    const connectors = [channel?.sourceConnector,
        ...(Array.isArray(destinations) ? destinations : destinations ? [destinations] : [])];
    let changed = false;
    for (const connector of connectors) {
        const p = connector?.properties;
        const fileConnector = connector?.transportName === 'File Reader' || connector?.transportName === 'File Writer'
            || p?.['@class'] === 'com.mirth.connect.connectors.file.FileReceiverProperties'
            || p?.['@class'] === 'com.mirth.connect.connectors.file.FileDispatcherProperties';
        if (!fileConnector || !p) continue;
        const anonymous = p.anonymous === true || p.anonymous === 'true';
        if ((p.scheme === 'SFTP' || p.scheme === 'SMB') && anonymous) {
            p.anonymous = false;
            changed = true;
        } else if ((p.scheme === 'FTP' || p.scheme === 'WEBDAV') && anonymous
            && String(p.username ?? '').trim() === '' && String(p.password ?? '').trim() === '') {
            p.username = 'anonymous';
            p.password = 'anonymous';
            changed = true;
        }
    }
    return changed;
}

/** Send the engine's exact name for every tag it already knows by id. */
export async function restoreChannelTagNames(channel: any, originalTagIds?: Set<string>): Promise<void> {
    await restoreTagNames(channel?.id, assignedTags(channel), originalTagIds);
}

// The global XML catalog includes assignments for all channels. Channel View
// can instead read just this channel's assignments, also with exact names.
async function readTagAssignments(channelId: string, required: ChannelTag[], hasAssignments: boolean) {
    const assertSession = captureEngineSession();
    let known: ChannelTag[];
    try { known = await api.server.channelTags(); }
    catch {
        assertSession();
        // A new draft can contain locally typed names before the channel exists.
        known = required.length || hasAssignments ? await api.channels.tags(channelId) : [];
        assertSession();
        if (required.some(tag => !contains(known, tag))) {
            throw new Error('Cannot verify channel tag names. Retry before saving.');
        }
        return { known, assigned: known };
    }
    assertSession();
    // When the catalog omits a selected tag from the preflight, verify its
    // current assignment against a fresh channel export.
    if (hasAssignments && required.some(tag => !contains(known, tag))) {
        const assigned = await api.channels.tags(channelId);
        assertSession();
        return { known: [...assigned, ...known.filter(tag => !contains(assigned, tag))], assigned };
    }
    const assigned = known.filter(tag => api.asList<string>(tag.channelIds, 'string').includes(channelId));
    return { known, assigned };
}

function applyTagNames(tags: any[], known: ChannelTag[]) {
    const names = new Map(known.map(tag => [String(tag.id), tag.name]));
    for (const tag of tags) {
        const name = names.get(String(tag?.id)) ?? tag?.name;
        if (typeof name !== 'string') throw new Error('Cannot verify channel tag names. Retry before saving.');
        tag.name = name;
    }
}

async function restoreTagNames(channelId: string, tags: any[], originalTagIds?: Set<string>): Promise<void> {
    if (!tags.length) return;
    const required = tags.filter(tag => !originalTagIds || originalTagIds.has(String(tag?.id))
        || typeof tag?.name !== 'string');
    const { known } = await readTagAssignments(channelId, required, false);
    applyTagNames(tags, known);
}

export function assignedTags(channel: any): any[] {
    return api.asList(channel?.exportData?.channelTags, 'channelTag');
}

function sameTagName(a: ChannelTag, b: ChannelTag): boolean {
    return typeof a.name === 'string' && typeof b.name === 'string'
        && a.name.toLowerCase() === b.name.toLowerCase();
}

export function sameTag(a: ChannelTag, b: ChannelTag): boolean {
    if (a.id != null && b.id != null) return String(a.id) === String(b.id);
    return sameTagName(a, b);
}

function contains(tags: ChannelTag[], tag: ChannelTag) {
    return tags.some(item => sameTag(item, tag));
}

function rememberKnownTags(state: EditState, tags: ChannelTag[]) {
    const ids = state.knownTagIds ??= new Set();
    for (const tag of tags) ids.add(String(tag.id));
}

function submittedTagIdentities(previous: TagIdentity[], submitted: ChannelTag[], latest: ChannelTag[]): TagIdentity[] {
    return submitted.map(({ id, name }) => {
        const known = previous.find(tag => sameTag(tag, { id, name }));
        // Without Tags View, the engine may accept a newly typed name under an
        // existing ID. Only an unconfirmed addition can acquire a different ID.
        return (known && !known.unconfirmed) || contains(latest, { id, name }) ? { id, name } : { id, name, unconfirmed: true };
    });
}

function canonicalTagIds(before: TagIdentity[], latest: ChannelTag[]) {
    const aliases = new Map<string, ChannelTag>();
    for (const tag of before) {
        if (!tag.unconfirmed || contains(latest, tag)) continue;
        const canonical = latest.find(item => sameTagName(item, tag) && !contains(before, item));
        if (canonical) aliases.set(String(tag.id), canonical);
    }
    return aliases;
}

function resolveTagIds(tags: any[], aliases: Map<string, ChannelTag>): any[] {
    return tags.map(tag => aliases.get(String(tag.id)) ?? tag);
}

// Apply only local membership changes to the latest settings.
function mergedChannelTags(state: EditState, draft: any[], latest: any[]) {
    let before = state.tagBaseline ?? [];
    const aliases = canonicalTagIds(before, latest);
    before = resolveTagIds(before, aliases);
    draft = resolveTagIds(draft, aliases);
    const edits = resolveTagIds(state.editedTags ?? [], aliases);
    const merged: any[] = [];
    for (const tag of draft) {
        const match = latest.find(item => sameTag(item, tag));
        const original = before.find(item => sameTag(item, tag));
        if (match || contains(edits, tag) || !original || original.name !== tag.name) merged.push(match ?? tag);
    }
    const additions = latest.filter(tag => !contains(before, tag) && !contains(edits, tag) && !contains(merged, tag));
    return { tags: [...merged, ...additions], edits };
}

// A typed name can resolve to an existing tag. A previously observed engine ID,
// however, can have been renamed while the global list was unavailable.
function reconcileTagNames(tags: any[], verified: ChannelTag[], state: EditState, forSave: boolean) {
    const unique: any[] = [];
    const aliases = new Map<string, ChannelTag>();
    const unverified = (tag: ChannelTag) => !!state.knownTagIds?.has(String(tag.id)) && !contains(verified, tag);
    const ambiguous = (tag: ChannelTag) => new Error(`Cannot verify which tag is named "${tag.name}". Retry when the server tag list is available, or remove the unverified selection.`);
    for (const tag of tags) {
        // The engine matches by ID OR name, even when the conflicting assigned
        // tag was explicitly removed from this submission.
        if (forSave && state.knownTagIds?.has(String(tag.id))) {
            const conflicting = verified.filter(other => !sameTag(other, tag) && sameTagName(other, tag));
            // An explicit selection identifies an existing tag. Its old name
            // could now belong to a tag that this channel's export cannot see.
            if (unverified(tag) && (conflicting.length || contains(state.editedTags ?? [], tag))) throw ambiguous(tag);
            if (conflicting.some(other => !contains(tags, other))) {
                throw new Error(`The server has multiple tags named "${tag.name}". Rename one in Tags settings before changing that assignment.`);
            }
        }
        const index = unique.findIndex(item => sameTagName(item, tag));
        if (index < 0) {
            unique.push(tag);
            continue;
        }
        const other = unique[index];
        if (sameTag(other, tag)) continue;
        const knownOther = contains(verified, other), knownTag = contains(verified, tag);
        if (unverified(other) || unverified(tag)) {
            if (forSave) throw ambiguous(tag);
            unique.push(tag);
            continue;
        }
        if (knownOther && knownTag) {
            unique.push(tag);
            continue;
        }
        const selected = knownTag ? tag : other;
        aliases.set(String(knownTag ? other.id : tag.id), selected);
        unique[index] = selected;
    }
    return { tags: unique, aliases };
}

function writeChannelTags(channel: any, tags: any[]) {
    if (!tags.length && channel.exportData?.channelTags == null) return;
    (channel.exportData ??= {}).channelTags = tags.length ? { channelTag: tags } : '';
}

function channelSavePayload(channel: any) {
    const payload = { ...channel, exportData: { ...channel.exportData } };
    // OIE creates missing tags with every submitted membership. Scope the write to this channel.
    const tags = assignedTags(channel).map(tag => tag.channelIds?.string === channel.id
        ? tag : { ...tag, channelIds: { string: [channel.id] } });
    writeChannelTags(payload, tags);
    return payload;
}

async function prepareChannelTags(submitted: any, draftTags: any[], state: EditState, current: any) {
    const preflight = assignedTags(current);
    if (!draftTags.length && !preflight.length) {
        writeChannelTags(submitted, []);
        return;
    }
    const original = state.baseline ? JSON.parse(state.baseline) : null;
    const originalTags = assignedTags(original);
    const required = draftTags.filter(tag => typeof tag.name !== 'string'
        || (contains(preflight, tag) && (contains(originalTags, tag) || contains(state.editedTags ?? [], tag))));
    const { known, assigned } = await readTagAssignments(submitted.id, required, preflight.length > 0);
    // Settings can delete or reassign a tag after the channel preflight. Apply
    // the editor's choices to the latest XML assignments on every PUT attempt.
    const draft = clone(draftTags);
    const tags = current ? mergedChannelTags(state, draft, assigned).tags : draft;
    applyTagNames(draft, known);
    rememberKnownTags(state, known);
    writeChannelTags(submitted, reconcileTagNames(tags, known, state, true).tags);
}

function sameTagAppearance(a: any, b: any): boolean {
    return sameTag(a, b) && a.name === b.name
        && ['red', 'green', 'blue', 'alpha'].every(key => a.backgroundColor?.[key] === b.backgroundColor?.[key]);
}

function sameTagChoices(a: ChannelTag[], b: ChannelTag[]): boolean {
    return a.length === b.length && a.every(tag => b.some(other => sameTagAppearance(tag, other)));
}

async function acknowledgeTagIds(state: EditState, persisted: any, ...drafts: any[]) {
    const before = state.tagBaseline ?? [];
    let canonical = assignedTags(persisted);
    rememberKnownTags(state, canonical);
    if (!before.some(tag => tag.unconfirmed)) return;
    if (canonical.some(tag => typeof tag.name !== 'string' && !contains(before, tag))) {
        // Preserve the raw JSON receipt used for the channel conflict baseline.
        canonical = clone(canonical);
        await restoreTagNames(persisted.id, canonical);
    }
    const aliases = canonicalTagIds(before, canonical);
    if (aliases.size) {
        for (const draft of drafts) writeChannelTags(draft, resolveTagIds(assignedTags(draft), aliases));
    }
    state.tagBaseline = resolveTagIds(before, aliases).map(tag => contains(canonical, tag)
        ? { id: tag.id, name: tag.name } : tag);
}

export function setTagMembership(channel: any, tag: any, add: boolean, version: string) {
    const state = channelEditState(channel);
    const edits = (state.editedTags ?? []).filter(item => !sameTag(item, tag));
    if (add !== contains(state.tagBaseline ?? [], tag)) edits.push({ id: tag.id, name: tag.name });
    state.editedTags = edits;
    const tags = assignedTags(channel).filter(item => !sameTag(item, tag));
    if (add) {
        const ids = new Set(api.asList<string>(tag.channelIds, 'string'));
        ids.add(channel.id);
        tags.push({ '@version': version, ...tag, channelIds: { string: [...ids] } });
    }
    writeChannelTags(channel, tags);
}

export async function loadTagChoices(channel: any, isCurrent: () => boolean): Promise<any[]> {
    const state = channelEditState(channel);
    const before = state.tagBaseline;
    const assertSession = captureEngineSession();
    const choices = await api.server.channelTags().catch(() => null);
    assertSession();
    let latest = choices?.filter(tag => api.asList<string>(tag.channelIds, 'string').includes(channel.id)) ?? [];
    // Channel View also supplies exact tag names when the global list is denied
    // or does not contain a tag from the channel export.
    if (before && (!choices || before.some(tag => !contains(choices, tag)))) {
        latest = await api.channels.tags(channel.id);
        assertSession();
    }
    // The channel read can observe a rename after the global catalog read.
    const verified = [...latest, ...(choices ?? []).filter(tag => !contains(latest, tag))];
    if (!isCurrent()) return verified;
    // Choices can be offered to the user even when this read is too old to
    // update membership. Remember which IDs came from the engine in either case.
    rememberKnownTags(state, verified);
    if (!state.saving && state.tagBaseline === before) {
        const draft = assignedTags(channel);
        const result = mergedChannelTags(state, draft, latest);
        const exact = result.tags.map(tag => {
            const known = verified.find(item => sameTag(item, tag));
            return known && known.name !== tag.name ? { ...tag, name: known.name } : tag;
        });
        const { tags: merged, aliases } = reconcileTagNames(exact, verified, state, false);
        state.editedTags = resolveTagIds(result.edits, aliases);
        // XML choices and JSON exports encode the same memberships differently
        // (singleton collections, @version and channelIds). A lookup alone
        // must leave the clean working model unchanged.
        if (!sameTagChoices(draft, merged)) {
            // A Settings refresh can update the tags displayed on an accepted save
            // while dependencies or deployment await retry. Rebase only those tags.
            if ((state.channelStageComplete || state.deployAfterSave) && !state.editedTags?.length && state.workingBaseline) {
                const saved = JSON.parse(state.workingBaseline);
                if (sameTagChoices(assignedTags(saved), draft)) {
                    writeChannelTags(saved, merged);
                    state.workingBaseline = fingerprint(saved);
                }
            }
            writeChannelTags(channel, merged);
        }
        if (before) state.tagBaseline = latest.map(({ id, name }) => ({ id, name }));
    }
    return verified;
}

// External library/graph exports are not written by a channel save. Keep them
// out of its baseline; resources, tags and all channel metadata remain included.
function fingerprint(channel: any): string {
    const value = clone(channel);
    if (value.exportData) {
        delete value.exportData.codeTemplateLibraries;
        delete value.exportData.channelDependencies;
        delete value.exportData.dependencyIds;
        delete value.exportData.dependentIds;
        // OIE reads a single XML child as an object (or a scalar channel ID).
        // Compare both collection shapes equally when the save receipt is unavailable.
        const tagList = value.exportData.channelTags;
        if (tagList === '') {
            value.exportData.channelTags = null;
        } else if (tagList?.channelTag != null) {
            tagList.channelTag = assignedTags(value);
            for (const tag of tagList.channelTag) {
                if (tag.channelIds?.string != null) tag.channelIds.string = api.asList(tag.channelIds, 'string');
            }
        }
    }
    return JSON.stringify(value, (_key, node) => node && typeof node === 'object' && !Array.isArray(node)
        ? Object.fromEntries(Object.keys(node).sort().map(key => [key, node[key]])) : node);
}

export async function loadChannelForEdit(id: string): Promise<any> {
    const channel = await api.channels.get(id);
    if (!channel || channel.id !== id) throw new Error(`Channel ${id} was not found.`);
    const baseline = fingerprint(channel);
    await restoreChannelTagNames(channel);
    const state = { isNew: false, baseline, workingBaseline: fingerprint(channel), saving: false };
    const tagBaseline = assignedTags(channel).map(({ id, name }) => ({ id, name }));
    sessions.set(channel, { ...state, tagBaseline, knownTagIds: new Set(tagBaseline.map(tag => String(tag.id))) });
    return channel;
}

/** Identity follows the working model through classic, wizard and subeditors.
 * Only a new draft may initialize without an authoritative read. */
export function channelEditState(channel: any, isNew = false): EditState {
    let state = sessions.get(channel);
    if (!state) {
        state = { isNew, baseline: null, workingBaseline: null, saving: false };
        sessions.set(channel, state);
    }
    return state;
}

/** Read draft provenance without letting a route/query initialize a session. */
export function isNewChannelDraft(channel: object): boolean {
    return sessions.get(channel)?.isNew === true;
}

function modifiedTime(channel: any): number {
    const modified = channel?.exportData?.metadata?.lastModified;
    return modified == null ? NaN : Number(modified.time ?? modified);
}

function savedByUser(channel: any, userId?: string | number): boolean {
    const saver = channel?.exportData?.metadata?.userId;
    return userId != null && saver != null && String(userId) === String(saver);
}

async function readCurrentChannel(id: string, assertSession: () => void): Promise<WireChannel> {
    const channel = await api.channels.get(id);
    assertSession();
    if (!channel || channel.id !== id) throw new Error('The channel was removed. Reopen the channel list before saving.');
    return channel;
}

/** Swing's conflict choice is shared by imports and editor saves. Retry only
 * the channel write, using the latest saver rather than a cached channel list. */
export async function updateChannelWithConflict(channelId: string, update: (override: boolean, latest?: WireChannel) => Promise<unknown>, options: {
    userId?: string | number;
    confirmConflict: () => Promise<boolean>;
    assertSession: () => void;
}): Promise<boolean> {
    const { assertSession } = options;
    assertSession();
    let accepted = await update(false);
    assertSession();
    if (String(accepted) === 'false') {
        const latest = await readCurrentChannel(channelId, assertSession);
        if (!savedByUser(latest, options.userId)) {
            const confirmed = await options.confirmConflict();
            assertSession();
            if (!confirmed) return false;
        }
        accepted = await update(true, latest);
        assertSession();
    }
    if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
    return true;
}

// XStream's default implementation for these stock List fields is ArrayList.
// An explicit class on the request disappears when the engine returns the list.
const connectorListFields = new Map<string, string[]>([
    ['com.mirth.connect.connectors.http.HttpReceiverProperties', ['staticResources']],
    ['com.mirth.connect.connectors.vm.VmDispatcherProperties', ['mapVariables']],
    ['com.mirth.connect.connectors.smtp.SmtpDispatcherProperties', ['attachments']],
    ['com.mirth.connect.connectors.ws.WebServiceDispatcherProperties', ['attachmentNames', 'attachmentContents', 'attachmentTypes']]
]);

const stockConnectorClasses = new Set([
    'dimse.DICOMDispatcherProperties', 'dimse.DICOMReceiverProperties', 'doc.DocumentDispatcherProperties',
    'file.FileDispatcherProperties', 'file.FileReceiverProperties', 'http.HttpDispatcherProperties', 'http.HttpReceiverProperties',
    'jdbc.DatabaseDispatcherProperties', 'jdbc.DatabaseReceiverProperties', 'jms.JmsDispatcherProperties', 'jms.JmsReceiverProperties',
    'js.JavaScriptDispatcherProperties', 'js.JavaScriptReceiverProperties', 'smtp.SmtpDispatcherProperties',
    'tcp.TcpDispatcherProperties', 'tcp.TcpReceiverProperties', 'vm.VmDispatcherProperties', 'vm.VmReceiverProperties',
    'ws.WebServiceDispatcherProperties', 'ws.WebServiceReceiverProperties'
].map(name => 'com.mirth.connect.connectors.' + name));

const oauthProperties = 'com.mirth.connect.plugins.httpauth.oauth2.OAuth2HttpAuthProperties';
const stockHttpAuthProperties = new Set([
    'NoneHttpAuthProperties', 'basic.BasicHttpAuthProperties', 'digest.DigestHttpAuthProperties',
    'custom.CustomHttpAuthProperties', 'javascript.JavaScriptHttpAuthProperties', 'oauth2.OAuth2HttpAuthProperties'
].map(name => 'com.mirth.connect.plugins.httpauth.' + name));

// MigratableConverter writes the engine release on every Migratable it serializes.
// Follow the declared channel model so versioned data inside a plugin, map, or
// template still participates in the comparison. Never change the save payload.
function restampChannelModels(channel: any, receipt: any) {
    const release = receipt?.['@version'];
    if (!release) return;
    const stamp = (model: any, saved: any) => {
        if (model && typeof model === 'object' && saved?.['@version'] === release) model['@version'] = release;
    };
    function stampItems(collection: any, saved: any, kind: 'elements' | 'plugins') {
        for (const [type, items] of Object.entries(collection ?? {})) {
            if (type.startsWith('@')) continue;
            // PluginPropertiesConverter relays an unavailable plugin's original
            // XML verbatim. Its version attribute can be application data.
            if (kind === 'plugins' && !stockHttpAuthProperties.has(type)) continue;
            const readback = api.asList(saved?.[type]);
            api.asList(items).forEach((item, index) => {
                stamp(item, readback[index]);
                if (kind === 'elements' && (type === 'com.mirth.connect.model.IteratorStep' || type === 'com.mirth.connect.model.IteratorRule')) {
                    stampItems(item?.properties?.children, readback[index]?.properties?.children, 'elements');
                } else if (kind === 'plugins' && type === oauthProperties) {
                    stampItems(item?.connectorPluginProperties, readback[index]?.connectorPluginProperties, 'plugins');
                }
            });
        }
    }
    stamp(channel, receipt);
    stamp(channel.properties, receipt.properties);
    stamp(channel.properties?.attachmentProperties, receipt.properties?.attachmentProperties);
    const connectors = [channel.sourceConnector, ...destinationsOf(channel)];
    const savedConnectors = [receipt.sourceConnector, ...destinationsOf(receipt)];
    connectors.forEach((connector, index) => {
        const saved = savedConnectors[index];
        if (!connector || !saved) return;
        stamp(connector, saved);
        const properties = connector.properties;
        stamp(properties, saved.properties);
        stampItems(properties?.pluginProperties, saved.properties?.pluginProperties, 'plugins');
        if (stockConnectorClasses.has(properties?.['@class'])) {
            for (const field of ['sourceConnectorProperties', 'destinationConnectorProperties', 'pollConnectorProperties', 'listenerConnectorProperties']) {
                stamp(properties[field], saved.properties?.[field]);
            }
            stampItems(properties.destinationConnectorProperties?.pluginProperties, saved.properties?.destinationConnectorProperties?.pluginProperties, 'plugins');
            if (properties['@class'] === 'com.mirth.connect.connectors.tcp.TcpReceiverProperties') {
                stampItems(properties.responseConnectorPluginProperties, saved.properties?.responseConnectorPluginProperties, 'plugins');
            }
        }
        for (const key of ['filter', 'transformer', 'responseTransformer']) {
            const editor = connector[key], savedEditor = saved[key];
            stamp(editor, savedEditor);
            stampItems(editor?.elements, savedEditor?.elements, 'elements');
            if (key === 'filter') continue;
            for (const side of ['inboundProperties', 'outboundProperties']) {
                const dataType = editor?.[side], savedType = savedEditor?.[side];
                stamp(dataType, savedType);
                for (const group of ['serializationProperties', 'deserializationProperties', 'batchProperties', 'responseGenerationProperties', 'responseValidationProperties']) {
                    stamp(dataType?.[group], savedType?.[group]);
                }
            }
        }
    });
}

function channelContent(channel: any, receipt?: WireChannel): string {
    // Compare templates in their wire form too: decoded template text must
    // not acquire the scalar coercion applied to ordinary XML element text.
    const content = encodeChannelTemplates(clone(channel));
    if (receipt) restampChannelModels(content, receipt);
    delete content.exportData;
    delete content.revision;
    delete content.lastModified;
    for (const connector of [content.sourceConnector, ...destinationsOf(content)]) {
        const properties = connector?.properties;
        // OIE 4.7 added this primitive boolean; an imported 4.6 HTTP Sender
        // with no override materializes as false when the engine reads it.
        if (properties?.['@class'] === 'com.mirth.connect.connectors.http.HttpDispatcherProperties' &&
            (properties.overrideLocalBinding === false || properties.overrideLocalBinding === 'false')) {
            delete properties.overrideLocalBinding;
        }
        for (const field of connectorListFields.get(properties?.['@class']) ?? []) {
            const list = properties[field];
            if (list?.['@class'] === 'java.util.ArrayList' || list?.['@class'] === 'list') delete list['@class'];
        }
    }
    // Compare the XML represented by the engine's JSON bridge: arrays repeat
    // child elements, so [] emits no child and an empty wrapper returns null.
    // AutoPrimitiveTarget also converts exact JSON primitive text; attributes
    // are exempt. Preserve other text, null children and element order.
    const wireElements = (value: any, parent = ''): any => {
        if (value === '') return null;
        if (typeof value === 'string') {
            // XML normalizes ordinary text line endings; encoded templates
            // above and attributes below retain their original characters.
            value = value.replace(/\r\n?/g, '\n');
            const primitive = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)$/.exec(value);
            // Require the whole value: JS's $ can match before a final newline.
            if (primitive?.[0] === value) {
                const parsed = JSON.parse(value);
                // JSON cloning loses non-finite numbers as null. They cannot
                // provide reliable evidence that the submitted text matches.
                if (typeof parsed !== 'number' || Number.isFinite(parsed)) return parsed;
            }
        }
        if (Array.isArray(value)) return value.length === 1
            ? wireElements(value[0], parent) : value.map(child => wireElements(child, parent));
        if (value && typeof value === 'object') {
            const entries = Object.entries(value)
                .filter(([key, node]) => {
                    // StAXon's $ member represents XML character data. Empty text
                    // emits no characters; a JSON null read back here can mean "null".
                    if (key === '$' && node === '') return false;
                    return key.startsWith('@') || !Array.isArray(node) || node.length > 0;
                })
                .map(([key, node]) => {
                    if (key.startsWith('@')) return [key, node];
                    if (isResponseNameField(key, parent) && typeof node === 'string') {
                        return [key, node.replace(/\r\n?/g, '\n') || null];
                    }
                    return [key, wireElements(node, key)];
                });
            return entries.length ? Object.fromEntries(entries) : null;
        }
        return value;
    };
    const normalized = wireElements(content);
    // AttachmentHandlerProperties.properties defaults to Java HashMap. Its
    // entry order is not retained by persistence (unlike an explicit ordered
    // map or the channel's connector/rule lists).
    const attachmentMap = normalized.properties?.attachmentProperties?.properties;
    if (attachmentMap && (!attachmentMap['@class'] || attachmentMap['@class'] === 'hash-map')
        && Array.isArray(attachmentMap.entry)) {
        attachmentMap.entry.sort((left: any, right: any) => {
            const a = fingerprint(left), b = fingerprint(right);
            return a < b ? -1 : a > b ? 1 : 0;
        });
    }
    return fingerprint(normalized);
}

function deploymentSettings(model: WireChannel) {
    const metadata = model.exportData?.metadata;
    const pruning = metadata?.pruningSettings;
    // XStream fills absent primitive fields with false when a settings element
    // is present. With no pruning element the engine constructs its default
    // settings on use (archive enabled). Boxed retention days default to null.
    return {
        enabled: metadata?.enabled ?? !metadata,
        pruningSettings: {
            ...pruning,
            archiveEnabled: pruning?.archiveEnabled ?? !(metadata && Object.hasOwn(metadata, 'pruningSettings')),
            pruneErroredMessages: pruning?.pruneErroredMessages ?? false,
            pruneMetaDataDays: pruning?.pruneMetaDataDays ?? null,
            pruneContentDays: pruning?.pruneContentDays ?? null
        }
    };
}

// OIE can update the initial state or enabled flag without changing the
// channel's save timestamp. Verify the submitted configuration before adopting
// a readback as the receipt. Tag and dependency assignments have their own writers.
function matchesSubmittedConfiguration(submitted: WireChannel, current: WireChannel): boolean {
    return fingerprint(deploymentSettings(current)) === fingerprint(deploymentSettings(submitted))
        && channelContent(current) === channelContent(submitted, current);
}

// OIE preserves the destination ID counter across overwrites and removals.
function keepNextMetaDataId(channel: WireChannel, nextMetaDataId: number | undefined): void {
    if (nextMetaDataId != null && Number(nextMetaDataId) > Number(channel.nextMetaDataId ?? 0)) {
        channel.nextMetaDataId = Number(nextMetaDataId);
    }
}

// An allocation between the last GET and PUT advances the stored revision
// before OIE applies our write and advances it again. Only those two fields
// may differ from this writer's stamped, reviewed configuration.
function matchesRacingAllocation(submitted: WireChannel, current: WireChannel): boolean {
    return submitted.id === current.id && modifiedTime(current) === modifiedTime(submitted)
        && savedByUser(current, submitted.exportData?.metadata?.userId)
        && Number(current.revision) > Number(submitted.revision)
        && Number(current.nextMetaDataId) > Number(submitted.nextMetaDataId)
        && matchesSubmittedConfiguration({ ...submitted, nextMetaDataId: current.nextMetaDataId }, current);
}

function recoverAllocatedCounter(state: EditState, channel: WireChannel, current: WireChannel): void {
    if (!state.missingSaveReceipt || !state.baseline || !state.workingBaseline) return;
    if (!matchesRacingAllocation(JSON.parse(state.baseline), current)) return;
    const acknowledged = JSON.parse(state.workingBaseline);
    keepNextMetaDataId(acknowledged, current.nextMetaDataId);
    keepNextMetaDataId(channel, current.nextMetaDataId);
    acknowledged.revision = current.revision;
    channel.revision = current.revision;
    state.workingBaseline = fingerprint(acknowledged);
    state.baseline = fingerprint(current);
    state.missingSaveReceipt = false;
}

function checkSavedDeployment(state: EditState, current: WireChannel): void {
    const saved = state.baseline && JSON.parse(state.baseline);
    if (saved && saved.revision === current.revision) {
        const expected = { ...saved, exportData: deploymentSettings(saved) };
        const actual = { ...current, exportData: deploymentSettings(current) };
        if (fingerprint(actual) === fingerprint(expected)) return;
        // Without readback we have the submitted model. Accept its engine-normalized
        // collection shapes only when the next GET also carries this save's stamp.
        if (state.missingSaveReceipt && modifiedTime(current) === modifiedTime(saved)
            && matchesSubmittedConfiguration(saved, current)) return;
    }
    throw new Error('The saved channel configuration has changed. Reopen the channel to review the saved version before deploying.');
}

export async function verifyChannelForDeployment(channel: { id: string }): Promise<void> {
    const state = channelEditState(channel);
    if (state.deployAfterSave) {
        const current = await readCurrentChannel(channel.id, captureEngineSession());
        recoverAllocatedCounter(state, channel, current);
        checkSavedDeployment(state, current);
    }
}

/** Shared legacy-engine contract. The preflight catches revision/metadata changes
 * inside the engine's second-resolution timestamp window. Conflict choices
 * follow Swing: same-user replacement proceeds; other users require confirmation.
 * The remaining read-to-write race is documented, not an atomic CAS. */
export async function saveChannelModel(channel: any, options: {
    userId?: string | number;
    confirmConflict: () => Promise<boolean>;
    confirmCreationRetry?: () => Promise<boolean>;
    skipUnchanged?: boolean;
    forDeployment?: boolean;
}): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const confirm = async (answer: Promise<boolean>) => {
        const accepted = await answer;
        assertSession();
        return accepted;
    };
    const state = channelEditState(channel);
    if (state.saving) return false;
    state.saving = true;
    try {
        let current: any = null;
        if (state.isNew && state.creationAttempts?.length) {
            try { current = await api.channels.get(channel.id); }
            catch (e: any) { if (e.status !== 404) throw e; }
            assertSession();
            if (current) {
                const attempt = state.creationAttempts.find(candidate => current.id === channel.id
                    && modifiedTime(current) === modifiedTime(candidate) && matchesSubmittedConfiguration(candidate, current));
                if (!attempt) throw new Error('A channel with this ID exists, but the interrupted creation could not be verified. Open it from Channels before saving again.');
                // The lost response belonged to our UUID and submitted model.
                // Keep any edits made since then, but never POST another create.
                state.isNew = false;
                state.baseline = fingerprint(current);
                const acknowledged = clone(attempt);
                acknowledged.revision = current.revision;
                state.editedTags = undefined;
                state.tagBaseline = submittedTagIdentities([], assignedTags(acknowledged), assignedTags(current));
                try { await acknowledgeTagIds(state, current, channel, acknowledged); }
                catch { /* Retry an unavailable exact-name lookup on the next save. */ }
                assertSession();
                state.workingBaseline = fingerprint(acknowledged);
                channel.revision = current.revision;
                const metadata = (channel.exportData = channel.exportData || {}).metadata || {};
                channel.exportData.metadata = { ...attempt.exportData.metadata, ...metadata,
                    lastModified: attempt.exportData.metadata.lastModified, userId: attempt.exportData.metadata.userId };
                state.creationAttempts = undefined;
            } else if (!options.confirmCreationRetry || !await confirm(options.confirmCreationRetry())) return false;
        }
        let conflict = false;
        let previousTime = NaN;
        if (!state.isNew) {
            if (!state.baseline) throw new Error('Cannot verify the original channel. Reopen it before saving.');
            current = current || await readCurrentChannel(channel.id, assertSession);
            recoverAllocatedCounter(state, channel, current);
            previousTime = modifiedTime(current);
            // A previous channel stage succeeded. A retry with no further local
            // channel edits only has library/dependency work left, even when
            // another administrator has edited the saved channel meanwhile.
            if (options.skipUnchanged && (state.channelStageComplete || (options.forDeployment && state.deployAfterSave))
                && !state.editedTags?.length && fingerprint(channel) === state.workingBaseline) {
                if (options.forDeployment) checkSavedDeployment(state, current);
                return true;
            }
            conflict = fingerprint(current) !== state.baseline;
            if (conflict && !savedByUser(current, options.userId)) {
                if (!await confirm(options.confirmConflict())) return false;
                // Settings can change tag assignments while the dialog is open.
                // Keep the earlier startEdit for the engine's content conflict check.
                current = await readCurrentChannel(channel.id, assertSession);
            }
        }
        const submitted = clone(channel);
        const workingAtSubmit = fingerprint(channel);
        const credentialRepair = repairFileCredentials(submitted);
        const normalizedAtSubmit = credentialRepair ? fingerprint(submitted) : workingAtSubmit;
        if (!state.isNew && !conflict && options.skipUnchanged
            && normalizedAtSubmit === state.workingBaseline) {
            // A recovered create may already have persisted this repair.
            if (credentialRepair) repairFileCredentials(channel);
            if (state.editedTags?.length) {
                state.tagBaseline = submittedTagIdentities(state.tagBaseline ?? [], assignedTags(channel), assignedTags(current));
                state.editedTags = undefined;
            }
            return true;
        }
        normalizeChannelDataTypeArrays(submitted);
        const draftTags = assignedTags(submitted);
        await prepareChannelTags(submitted, draftTags, state, current);
        assertSession();
        const exportData = submitted.exportData = submitted.exportData || {};
        const metadata = exportData.metadata = exportData.metadata || { enabled: true };
        // Swing stamps the actual save time; do not synthesize future metadata.
        metadata.lastModified = { time: Date.now(), timezone: metadata.lastModified?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' };
        if (options.userId !== undefined && options.userId !== null) metadata.userId = Number(options.userId);
        submitted.revision = state.isNew ? (Number(channel.revision) || 0) : (Number(current.revision) || 0) + 1;
        let accepted: any;
        if (state.isNew) {
            state.creationAttempts = [...(state.creationAttempts || []), submitted];
            accepted = await api.channels.create(channelSavePayload(submitted));
            assertSession();
            if (String(accepted) === 'false') state.creationAttempts = state.creationAttempts.filter(attempt => attempt !== submitted);
        }
        else {
            const startEdit = new Date(Math.ceil((Number.isFinite(previousTime) ? previousTime : Date.now()) / 1000) * 1000);
            accepted = await updateChannelWithConflict(channel.id, async (override, latest) => {
                if (latest) {
                    // The same-user retry has a fresh GET. An interactive overwrite
                    // can take arbitrarily long, so read the assignments again.
                    current = savedByUser(latest, options.userId) ? latest : await readCurrentChannel(channel.id, assertSession);
                    await prepareChannelTags(submitted, draftTags, state, current);
                    assertSession();
                    submitted.revision = (Number(current.revision) || 0) + 1;
                    metadata.lastModified.time = Date.now();
                }
                keepNextMetaDataId(submitted, current.nextMetaDataId);
                return api.channels.update(channel.id, channelSavePayload(submitted), override, override ? undefined : startEdit);
            }, { ...options, assertSession });
            if (!accepted) return false;
        }
        if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
        const unchangedDuringWrite = fingerprint(channel) === workingAtSubmit;
        const acknowledged = JSON.parse(workingAtSubmit);
        keepNextMetaDataId(acknowledged, submitted.nextMetaDataId);
        keepNextMetaDataId(channel, submitted.nextMetaDataId);
        const submittedTags = assignedTags(submitted);
        writeChannelTags(acknowledged, submittedTags);
        (acknowledged.exportData ??= {}).metadata = metadata;
        if (credentialRepair) repairFileCredentials(acknowledged);
        // Creation is accepted independently of later dependency/deploy stages.
        state.isNew = false;
        state.creationAttempts = undefined;
        if (unchangedDuringWrite) {
            writeChannelTags(channel, clone(submittedTags));
            state.editedTags = undefined;
        } else {
            const liveTags = assignedTags(channel);
            const added = liveTags.filter(tag => !contains(draftTags, tag));
            const removed = draftTags.filter(tag => !contains(liveTags, tag));
            const acceptedTags = submittedTags.filter(tag => !contains(removed, tag));
            writeChannelTags(channel, [...clone(acceptedTags), ...added.filter(tag => !contains(acceptedTags, tag))]);
            state.editedTags = [...added, ...removed].map(({ id, name }) => ({ id, name }));
        }
        state.tagBaseline = submittedTagIdentities(state.tagBaseline ?? [], submittedTags, assignedTags(current));
        channel.revision = submitted.revision || 1;
        if (!unchangedDuringWrite && channel.exportData?.metadata) {
            channel.exportData.metadata.lastModified = clone(metadata.lastModified);
            if (metadata.userId != null) channel.exportData.metadata.userId = metadata.userId;
        } else {
            (channel.exportData ??= {}).metadata = clone(metadata);
        }
        if (credentialRepair && unchangedDuringWrite) repairFileCredentials(channel);
        state.baseline = fingerprint({ ...submitted, revision: channel.revision });
        // The engine can retain the old revision for a metadata-only save and
        // normalize model fields. Rebase only a receipt carrying our save stamp;
        // a newer writer's model must never become this draft's clean baseline.
        const persisted = await api.channels.get(channel.id).catch(() => null);
        assertSession();
        state.missingSaveReceipt = true;
        const expectedReceipt = persisted && persisted.id === channel.id && modifiedTime(persisted) === metadata.lastModified.time
            && (persisted.revision === channel.revision || persisted.revision === current?.revision)
            && matchesSubmittedConfiguration(submitted, persisted);
        if (persisted && (expectedReceipt || matchesRacingAllocation(submitted, persisted))) {
            channel.revision = persisted.revision;
            keepNextMetaDataId(acknowledged, persisted.nextMetaDataId);
            keepNextMetaDataId(channel, persisted.nextMetaDataId);
            state.baseline = fingerprint(persisted);
            state.missingSaveReceipt = false;
            try { await acknowledgeTagIds(state, persisted, channel, acknowledged); }
            catch { assertSession(); } // Retry an unavailable exact-name lookup on the next save.
        } else if (current && channelContent(current) === channelContent(submitted, current)) {
            // An accepted metadata-only update retains the engine revision even
            // when its readback is unavailable or already contains a later edit.
            channel.revision = current.revision;
            state.baseline = fingerprint({ ...submitted, revision: current.revision });
        }
        // Only the submitted snapshot was accepted. The user can have changed
        // the draft during the PUT or the subsequent receipt/identity reads.
        acknowledged.revision = channel.revision;
        state.workingBaseline = fingerprint(acknowledged);
        return true;
    } finally {
        state.saving = false;
    }
}
