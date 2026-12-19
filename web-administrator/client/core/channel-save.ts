import api, { ApiError } from './api.js';
import { channelDraftFromXml } from './channel-draft-xml.js';
import { channelScalar, isInvalidChannelPlaceholder } from './channel-xml.js';
import { parseMessageDocument, readXStreamElement } from './message-xml.js';
import { toXStreamXml } from './xstream-xml.js';
import { destinationsOf, encodeChannelTemplates, uuid, validateChannelStorageQueues, validateMetaDataNames } from './oie.js';
import { captureEngineSession } from './engine-fetch.js';
import { compareVersions } from './import-guard.js';
import { normalizeChannelDataTypeArrays } from './datatype-arrays.js';
import type { ChannelTag, MetaDataColumn } from './wire-types.js';

type EditState = {
    isNew: boolean; baseline: string | null; workingBaseline: string | null; saving: boolean; creationAttempts?: any[];
    imported?: boolean; serialize?: (submitted: any) => string; savedSnapshot?: string | object; savedAsInvalid?: boolean;
    savedColumns: MetaDataColumn[];
    savedScriptIssue?: 'invalid' | 'unavailable';
    interruptedDisabledUpdate?: { submitted: any; previous: any; previousVerified: boolean; assertSession: () => void };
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
async function restoreChannelTagNames(channel: any, originalTagIds: Set<string>, currentTags: ChannelTag[]): Promise<void> {
    const tags = api.asList(channel?.exportData?.channelTags, 'channelTag');
    if (!tags.length) return;
    const assertSession = captureEngineSession();
    // An existing channel's save preflight already read the engine's current
    // assigned tag names in XML. Unassigned IDs may still exist in the global set.
    const names = new Map(currentTags.map(tag => [String(tag.id), tag.name]));
    if (tags.some(tag => !names.has(String(tag?.id)))) {
        try {
            const known = await api.server.channelTags();
            for (const tag of known) names.set(String(tag.id), tag.name);
        } catch {
            assertSession();
            // Channel View also exposes assigned tags; Tags View is not required.
            // Newly entered strings are already exact and are not in the saved export.
            const assigned = tags.filter(tag => originalTagIds.has(String(tag?.id))
                || typeof tag?.name !== 'string');
            if (assigned.some(tag => !names.has(String(tag?.id)))) {
                throw new Error('Cannot verify channel tag names. Retry before saving.');
            }
        }
    }
    assertSession();
    for (const tag of tags) {
        const name = names.get(String(tag?.id)) ?? tag?.name;
        if (typeof name !== 'string') throw new Error('Cannot verify channel tag names. Retry before saving.');
        tag.name = name;
    }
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
    }
    return JSON.stringify(value, (_key, node) => node && typeof node === 'object' && !Array.isArray(node)
        ? Object.fromEntries(Object.keys(node).sort().map(key => [key, node[key]])) : node);
}

async function readEditorChannel(id: string) {
    let xml: string | undefined;
    const model = await api.channels.get(id, value => { xml = value; });
    if (model && xml && (model.nextMetaDataId === 1 || /\sreference\s*=/.test(xml))) {
        const element = parseMessageDocument(xml).documentElement;
        if (isInvalidChannelPlaceholder(element)) return { model, xml, placeholder: element, serialize: undefined };
        if (element.querySelector('[reference]')) return { ...channelDraftFromXml(element), xml, placeholder: undefined };
    }
    return { model, xml, placeholder: undefined, serialize: undefined };
}

/** Clone an independent editor model without inheriting the source's save baseline. */
export async function loadChannelForClone(id: string) {
    const { model, placeholder, serialize } = await readEditorChannel(id);
    if (!model || model.id !== id) throw new Error('Channel is no longer available. Refresh and try again.');
    if (placeholder || !model.sourceConnector) throw new Error('This channel is invalid and cannot be cloned.');
    // Reference-bearing XML was already parsed into a private draft. Its
    // serializer tracks object identities through edits and connector reorders.
    const copy = serialize ? model : structuredClone(model);
    normalizeChannelDataTypeArrays(copy);
    copy.id = uuid();
    copy.revision = 0;
    channelEditState(copy, true).serialize = serialize;
    return copy;
}

export async function loadChannelForEdit(id: string): Promise<any> {
    const assertSession = captureEngineSession();
    const { model: channel, xml, placeholder, serialize } = await readEditorChannel(id);
    assertSession();
    if (!channel || channel.id !== id) throw new Error(`Channel ${id} was not found.`);
    const savedColumns = placeholder ? await readInvalidMetaDataColumns(placeholder, assertSession) : clone(metaDataColumns(channel));
    assertSession();
    const baseline = fingerprint(channel);
    sessions.set(channel, { isNew: false, baseline, workingBaseline: baseline, saving: false, serialize,
        savedColumns, savedSnapshot: xml ?? clone(channel) });
    return channel;
}

/** Identity follows the working model through classic, wizard and subeditors.
 * Only a new draft may initialize without an authoritative read. */
export function channelEditState(channel: any, isNew = false): EditState {
    let state = sessions.get(channel);
    if (!state) {
        state = { isNew, baseline: null, workingBaseline: null, saving: false, savedColumns: clone(metaDataColumns(channel)) };
        sessions.set(channel, state);
    }
    return state;
}

export function beginImportedChannelEdit(channel: object, serialize?: (submitted: any) => string) {
    const state = channelEditState(channel, true);
    state.imported = true;
    state.serialize = serialize;
}

const metaDataColumnTypes = ['STRING', 'NUMBER', 'BOOLEAN', 'TIMESTAMP'] as const;

function normalizeMetaDataType(type: unknown) {
    if (typeof type !== 'string') return undefined;
    const lowerCase = type.toLowerCase();
    return metaDataColumnTypes.find(candidate => candidate.toLowerCase() === lowerCase);
}

export function metaDataColumns(channel: any): MetaDataColumn[] {
    const columns = channel?.properties?.metaDataColumns;
    // An empty XStream list can retain its implementation class without any rows.
    if (columns && Object.keys(columns).every(key => key === '@class')) return [];
    // Compare and display strings without mutating the imported payload.
    return api.asList<MetaDataColumn>(columns, 'metaDataColumn').map(column => {
        // The engine's JSON writer coerces some string names to numbers or booleans.
        if (Number.isFinite(column?.name) || typeof column?.name === 'boolean') {
            column = { ...column, name: String(column.name) };
        }
        const type = normalizeMetaDataType(column?.type);
        return type && type !== column.type ? { ...column, type } : column;
    });
}

/** Read a detached copy so edits and tab remounts cannot move the saved baseline. */
export function savedMetaDataColumns(channel: object): MetaDataColumn[] {
    return clone(sessions.get(channel)?.savedColumns ?? []);
}

type MetaDataLoss = { name: string; previousType?: string; newType?: string };

export function savedChannelXml(channel: object): string {
    const snapshot = sessions.get(channel)?.savedSnapshot;
    if (!snapshot) throw new Error('Save the channel before exporting it.');
    return typeof snapshot === 'string' ? snapshot
        : toXStreamXml('channel', encodeChannelTemplates(clone(snapshot)), 'channel', { allowXStreamCharacterReferences: true });
}

export async function readOriginalInvalidChannels(placeholders: Element[], assertSession: () => void, timeoutMs?: number | null): Promise<Map<Element, Element>> {
    const matches = new Map<Element, Element>();
    if (!placeholders.length) return matches;
    const incomplete = () => new Error('The original invalid channel definition could not be recovered. Refresh and export again.');
    const byId = new Map<string, Element>();
    for (const channel of placeholders) {
        const id = channel.querySelector(':scope > id')?.textContent;
        if (!id || byId.has(id) || !channel.querySelector(':scope > revision')?.textContent) throw incomplete();
        byId.set(id, channel);
    }
    const entry = [...byId.keys()].map(id => ({ string: id, channelHeader: { revision: -1, codeTemplatesChanged: false } }));
    const xml = await api.post('/channels/_getSummary', toXStreamXml('map', { entry }, 'channel header'), {
        params: { ignoreNewChannels: true }, contentType: 'application/xml', accept: 'application/xml', raw: true, timeoutMs
    });
    assertSession();
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list') throw incomplete();
    for (const summary of root.children) {
        const id = summary.querySelector(':scope > channelId')?.textContent;
        const placeholder = id && byId.get(id);
        const source = summary.querySelector(':scope > channelStatus > channel');
        if (summary.tagName !== 'channelSummary' || !placeholder || !source || matches.has(placeholder)
            || summary.querySelector(':scope > deleted')?.textContent === 'true'
            || source.querySelector(':scope > id')?.textContent !== id
            || ['revision', 'name'].some(tag => source.querySelector(':scope > ' + tag)?.textContent !== placeholder.querySelector(':scope > ' + tag)?.textContent)) throw incomplete();
        matches.set(placeholder, source);
    }
    if (matches.size !== placeholders.length) throw incomplete();
    return matches;
}

async function readInvalidMetaDataColumns(placeholder: Element, assertSession: () => void): Promise<MetaDataColumn[]> {
    assertSession();
    try {
        const originals = await readOriginalInvalidChannels([placeholder], assertSession);
        const original = originals.get(placeholder)!;
        const properties = original.querySelectorAll(':scope > properties');
        const schemas = properties[0]?.querySelectorAll(':scope > metaDataColumns');
        // An explicit empty list is valid. Missing fields and unresolved references
        // cannot establish that a disconnected channel had no saved columns.
        if (isInvalidChannelPlaceholder(original) || properties.length !== 1 || schemas?.length !== 1
            || original.hasAttribute('reference') || properties[0].hasAttribute('reference')) throw new Error('Missing metadata schema.');
        const schema = schemas[0];
        if (schema.hasAttribute('reference') || schema.querySelector('[reference]')
            || Array.from(schema.childNodes).some(node => (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.trim())) {
            throw new Error('Unreadable metadata schema.');
        }
        return Array.from(schema.children, element => {
            const column = readXStreamElement(element, channelScalar) as MetaDataColumn;
            const type = normalizeMetaDataType(column?.type);
            // Older drafts could store <name/>. Keep that row editable, but reject a missing field.
            if ((element.tagName !== 'metaDataColumn' && element.tagName !== 'com.mirth.connect.donkey.model.channel.MetaDataColumn')
                || typeof column?.name !== 'string'
                || !type
                || (column.mappingName !== undefined && typeof column.mappingName !== 'string')) {
                throw new Error('Unreadable metadata column.');
            }
            return { ...column, type };
        });
    } catch (cause) {
        assertSession();
        throw new Error('Cannot verify the original custom metadata columns for this invalid channel. Refresh and try again.', { cause });
    }
}

async function matchesInvalidSave(placeholder: Element, stamp: number, userId: number | undefined, assertSession: () => void) {
    const originals = await readOriginalInvalidChannels([placeholder], assertSession);
    assertSession();
    const metadata = originals.get(placeholder)?.querySelector(':scope > exportData > metadata');
    return metadata?.querySelector(':scope > lastModified > time')?.textContent === String(stamp)
        && (userId == null || metadata.querySelector(':scope > userId')?.textContent === String(userId));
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

export function isChannelDisabled(channel: any): boolean {
    const enabled = channel?.exportData?.metadata?.enabled;
    return enabled === false || enabled === 'false';
}

function isExplicitlyEnabled(channel: any): boolean {
    const enabled = channel?.exportData?.metadata?.enabled;
    return enabled === true || enabled === 'true';
}

function disableChannel(channel: any) {
    const exportData = channel.exportData ||= {};
    (exportData.metadata ||= {}).enabled = false;
}

function enabledAfterDisabledSave(): Error {
    return new Error('The engine accepted a disabled channel save and now reports the channel enabled. Review Enabled and save again.');
}

/** Swing's conflict choice is shared by imports and editor saves. Retry only
 * the channel write, using the latest saver rather than a cached channel list. */
export async function updateChannelWithConflict(channelId: string, update: (override: boolean) => Promise<unknown>, options: {
    userId?: string | number;
    confirmConflict: () => Promise<boolean>;
    assertSession: () => void;
    readLatest?: () => Promise<any>;
    confirmOverride?: (latest: any) => Promise<boolean>;
}): Promise<boolean> {
    const { assertSession } = options;
    assertSession();
    let accepted = await update(false);
    assertSession();
    if (String(accepted) === 'false') {
        const latest = options.readLatest ? await options.readLatest() : await api.channels.get(channelId);
        assertSession();
        if (!latest || latest.id !== channelId) throw new Error('The channel was removed. Reopen the channel list before saving.');
        if (!savedByUser(latest, options.userId)) {
            const confirmed = await options.confirmConflict();
            assertSession();
            if (!confirmed) return false;
        }
        if (options.confirmOverride) {
            const confirmed = await options.confirmOverride(latest);
            assertSession();
            if (!confirmed) return false;
        }
        accepted = await update(true);
        assertSession();
    }
    if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
    return true;
}

// XStream omits the redundant ArrayList class for these declared list fields.
// Keep the contents, order, and all other attributes in the comparison.
const connectorListFields = new Map([
    ['com.mirth.connect.connectors.vm.VmDispatcherProperties', ['mapVariables']],
    ['com.mirth.connect.connectors.http.HttpReceiverProperties', ['staticResources']],
    ['com.mirth.connect.connectors.smtp.SmtpDispatcherProperties', ['attachments']],
    ['com.mirth.connect.connectors.ws.WebServiceDispatcherProperties', ['attachmentNames', 'attachmentContents', 'attachmentTypes']]
]);

function normalizeConnectorDefaults(channel: any, engineVersion?: string) {
    for (const connector of [channel.sourceConnector, ...destinationsOf(channel)]) {
        const properties = connector?.properties;
        if (!properties) continue;
        const type = properties['@class'];
        for (const field of connectorListFields.get(type) ?? []) {
            const list = properties[field];
            if (list?.['@class'] === 'java.util.ArrayList') delete list['@class'];
        }
        // HTTP Sender gained this primitive in 4.7. Older drafts omit it.
        if (type === 'com.mirth.connect.connectors.http.HttpDispatcherProperties'
            && engineVersion && compareVersions(engineVersion, '4.7.0') >= 0 && !Object.hasOwn(properties, 'overrideLocalBinding')) {
            properties.overrideLocalBinding = false;
        }
    }
}

function channelContent(channel: any, engineVersion?: string): string {
    // Compare templates in their wire form too.
    const content = encodeChannelTemplates(clone(channel));
    normalizeConnectorDefaults(content, engineVersion ?? content['@version']);
    delete content.exportData;
    delete content.revision;
    delete content.lastModified;
    // A number or boolean in a form and the equivalent XML text represent the
    // same element. Keep distinct spellings and line endings in Java Strings.
    // Arrays repeat child elements, so [] emits no child. Null is an empty element.
    const wireElements = (value: any): any => {
        if (Array.isArray(value)) return value.length === 1
            ? wireElements(value[0]) : value.map(wireElements);
        if (value && typeof value === 'object') {
            const entries = Object.entries(value)
                .filter(([key, node]) => !(key === '$' && (node == null || node === ''))
                    && (!Array.isArray(node) || node.length > 0))
                .map(([key, node]) => {
                    // MigratableConverter stamps each node, including older connectors in a current channel.
                    if (key === '@version' && engineVersion && typeof node === 'string'
                        && /^\d+(?:\.\d+)*$/.test(node) && compareVersions(node, engineVersion) < 0) return [key, engineVersion];
                    return [key, key.startsWith('@') && node == null ? node : wireElements(node)];
                });
            if (entries.length === 1 && entries[0][0] === '$') return entries[0][1];
            return entries.length ? Object.fromEntries(entries) : '';
        }
        return String(value ?? '');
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

function matchesSavedAttempt(saved: any, submitted: any, engineVersion?: string): boolean {
    return saved.id === submitted.id && modifiedTime(saved) === modifiedTime(submitted)
        && channelContent(saved) === channelContent(submitted, engineVersion);
}

function matchesDisabledMetadata(saved: any, submitted: any): boolean {
    const actual = saved.exportData?.metadata;
    const expected = submitted.exportData?.metadata;
    // A missing settings object gets the engine default (archive enabled).
    // Inside a supplied object, XStream leaves omitted primitive flags false.
    const pruning = (metadata: any) => {
        const settings = metadata?.pruningSettings;
        return JSON.stringify([
            String(settings?.pruneMetaDataDays ?? ''), String(settings?.pruneContentDays ?? ''),
            String(settings?.archiveEnabled ?? (settings == null)), String(settings?.pruneErroredMessages ?? false)
        ]);
    };
    return isChannelDisabled(saved) && isChannelDisabled(submitted)
        && String(actual?.userId ?? '') === String(expected?.userId ?? '')
        && pruning(actual) === pruning(expected);
}

export function channelWriteRejected(error: unknown): boolean {
    return error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
}

type VerifyChannelWrite = () => Promise<'changed' | 'unchanged' | 'unverified'>;

/** Shared legacy-engine contract. The preflight catches revision/metadata changes
 * inside the engine's second-resolution timestamp window. Conflict choices
 * follow Swing: same-user replacement proceeds; other users require confirmation.
 * The remaining read-to-write race is documented, not an atomic CAS. */
export async function saveChannelModel(channel: any, options: {
    userId?: string | number;
    confirmConflict: () => Promise<boolean>;
    confirmCreationRetry?: () => Promise<boolean>;
    confirmMetaDataLoss?: (columns: MetaDataLoss[]) => Promise<boolean>;
    validateScripts?: (submitted: any) => Promise<boolean | 'unavailable' | null>;
    onChannelWrite?: (enabledChoice: boolean | undefined, verify?: VerifyChannelWrite) => Promise<void>;
    explicitEnabledChoice?: { enabled: boolean; onVerifiedUnchanged: () => void };
    skipUnchanged?: boolean;
    localDisable?: 'enable' | (() => Promise<'disable' | 'enable' | null>);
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
        const [reserved] = validateMetaDataNames(channel);
        if (reserved) throw new Error(reserved);
        let current: any = null;
        let verifiedDisabledSave: string | undefined;
        let currentXml: string | undefined;
        let currentPlaceholder: Element | undefined;
        const readCurrent = async () => {
            const result = await readEditorChannel(channel.id);
            currentXml = result.xml;
            currentPlaceholder = result.placeholder;
            return result.model;
        };
        const readCurrentIfPresent = async () => {
            try { return await readCurrent(); }
            catch (error: any) {
                if (error?.status !== 404) throw error;
                return null;
            }
        };
        const savedChannelChanged = () => new Error('The saved channel changed while preparing to save. Save again to review the latest changes.');
        const verifySavedChannel = async (approved: string | undefined) => {
            // Validation, consent and tag lookup can outlast an engine edit.
            assertSession();
            const result = await readEditorChannel(channel.id).catch((cause: unknown) => {
                assertSession();
                throw new Error('Could not verify the saved channel. Retry saving.', { cause });
            });
            assertSession();
            const { model: latest } = result;
            if (!latest || latest.id !== channel.id) throw new Error('The channel was removed. Reopen the channel list before saving.');
            if (fingerprint(latest) !== approved) throw savedChannelChanged();
            return result;
        };
        const checkCreateId = state.isNew && (state.imported || !!state.creationAttempts?.length);
        if (checkCreateId) {
            current = await readCurrentIfPresent();
            assertSession();
            if (current && !state.creationAttempts?.length && !savedByUser(current, options.userId)
                && !await confirm(options.confirmConflict())) return false;
        }
        if (state.isNew && state.creationAttempts?.length) {
            if (current) {
                const attempt = state.creationAttempts.find(candidate => current.id === channel.id && matchesSavedAttempt(current, candidate));
                if (!attempt) throw new Error('A channel with this ID exists, but the interrupted creation could not be verified. Open it from Channels before saving again.');
                // The lost response belonged to our UUID and submitted model.
                // Keep any edits made since then, but never POST another create.
                state.isNew = false;
                state.savedColumns = metaDataColumns(current);
                state.baseline = fingerprint(current);
                state.savedSnapshot = currentXml ?? clone(current);
                const acknowledged = clone(attempt);
                acknowledged.revision = current.revision;
                channel.revision = current.revision;
                const metadata = (channel.exportData = channel.exportData || {}).metadata || {};
                channel.exportData.metadata = { ...attempt.exportData.metadata, ...metadata,
                    lastModified: attempt.exportData.metadata.lastModified, userId: attempt.exportData.metadata.userId };
                if (isChannelDisabled(current)) {
                    disableChannel(acknowledged);
                    if (isExplicitlyEnabled(channel) && matchesDisabledMetadata(current, attempt)) {
                        verifiedDisabledSave = state.baseline;
                    } else disableChannel(channel);
                }
                state.workingBaseline = fingerprint(acknowledged);
                state.creationAttempts = undefined;
                if (isChannelDisabled(attempt) && isExplicitlyEnabled(current)) throw enabledAfterDisabledSave();
            } else if (!options.confirmCreationRetry || !await confirm(options.confirmCreationRetry())) return false;
        }
        if (!state.isNew) {
            if (!state.baseline) throw new Error('Cannot verify the original channel. Reopen it before saving.');
            current = current || await readCurrent();
            assertSession();
            if (!current || current.id !== channel.id) throw new Error('The channel was removed. Reopen the channel list before saving.');
        }
        const currentFingerprint = current ? fingerprint(current) : undefined;
        // An imported draft can have issued a PUT before its first acknowledged save.
        let interrupted = state.interruptedDisabledUpdate;
        try { interrupted?.assertSession(); } catch {
            interrupted = undefined;
            delete state.interruptedDisabledUpdate;
        }
        if (current && current.id === channel.id && interrupted) {
            const { previous, submitted } = interrupted;
            const revisionAdvanced = current.revision === previous.revision + 1;
            // A metadata-only save can keep the revision. In that case the
            // timestamp must distinguish this write from the preflight model.
            const ownRevision = Number.isInteger(previous.revision) && (revisionAdvanced
                || (current.revision === previous.revision && modifiedTime(current) !== modifiedTime(previous)));
            // A revision-advancing PUT retains the larger counter so an
            // overwrite of a newer channel cannot reuse a connector ID.
            const expected = revisionAdvanced && Number.isInteger(previous.nextMetaDataId) && Number.isInteger(submitted.nextMetaDataId)
                ? { ...submitted, nextMetaDataId: Math.max(previous.nextMetaDataId, submitted.nextMetaDataId) }
                : submitted;
            if (ownRevision && submitted.exportData?.metadata?.userId != null
                && matchesDisabledMetadata(current, submitted) && matchesSavedAttempt(current, expected, previous['@version'])) {
                verifiedDisabledSave = currentFingerprint;
            } else if (currentFingerprint !== fingerprint(previous)) delete state.interruptedDisabledUpdate;
            else if (interrupted.previousVerified) verifiedDisabledSave = currentFingerprint;
        }
        const conflict = !state.isNew && currentFingerprint !== state.baseline;
        if (conflict && !savedByUser(current, options.userId) && !await confirm(options.confirmConflict())) return false;
        const original = state.baseline ? JSON.parse(state.baseline) : null;
        const submitted = clone(channel);
        // Check the submitted snapshot again after asynchronous conflict handling.
        const problems = [...validateChannelStorageQueues(submitted), ...validateMetaDataNames(submitted)];
        if (problems.length) throw new Error(problems.join('\n'));
        const columns = new Map<string, MetaDataColumn>();
        for (const column of metaDataColumns(submitted)) {
            const name = column?.name;
            if (typeof name !== 'string' || !name.trim()) throw new Error('Custom metadata column names cannot be blank. Name or remove the empty column.');
            if (columns.has(name)) throw new Error(`Custom metadata column names must be unique. Rename or remove the duplicate "${name}".`);
            columns.set(name, column);
        }
        const workingAtSubmit = fingerprint(channel);
        const credentialRepair = repairFileCredentials(submitted);
        // An acknowledged Disable and an unconfirmed read can also conceal an
        // Enable from another client. Ask before writing either state.
        const localDisable = options.localDisable;
        const chooseEnabledState = typeof localDisable === 'function' && !isChannelDisabled(submitted) ? localDisable : undefined;
        const currentConfirmsDisable = isChannelDisabled(current);
        let enableAfterLocalDisable = localDisable === 'enable' && isExplicitlyEnabled(submitted);
        if (chooseEnabledState && !currentConfirmsDisable) {
            const choice = await chooseEnabledState();
            assertSession();
            if (choice === null) return false;
            if (choice === 'enable') {
                ((submitted.exportData ||= {}).metadata ||= {}).enabled = true;
                enableAfterLocalDisable = true;
            }
        }
        const mustKeepDisabled = (saved: any) => !isChannelDisabled(submitted) && !enableAfterLocalDisable
            && (!!chooseEnabledState || (isChannelDisabled(saved)
                && (verifiedDisabledSave && isExplicitlyEnabled(submitted)
                    ? fingerprint(saved) !== verifiedDisabledSave : !isChannelDisabled(original))));
        let preservedDisabled = mustKeepDisabled(current);
        if (preservedDisabled) disableChannel(submitted);
        // Validate the exact copied scripts that will be submitted. Prepare the
        // disabled payload before any confirmations without changing the draft.
        const scriptValidation = options.validateScripts ? await options.validateScripts(submitted) : null;
        const invalidScripts = scriptValidation === false;
        const scriptIssue = invalidScripts ? 'invalid' : scriptValidation === 'unavailable' ? 'unavailable' : undefined;
        if (invalidScripts) disableChannel(submitted);
        const normalized = credentialRepair || invalidScripts || preservedDisabled
            || (!!chooseEnabledState && enableAfterLocalDisable);
        const normalizedAtSubmit = normalized ? fingerprint(submitted) : workingAtSubmit;
        const unchanged = !state.isNew && !conflict && options.skipUnchanged && !enableAfterLocalDisable
            && isChannelDisabled(current) === isChannelDisabled(submitted)
            && normalizedAtSubmit === state.workingBaseline;
        const explicitEnabledChoice = options.explicitEnabledChoice;
        const matchesExplicitChoice = explicitEnabledChoice && (explicitEnabledChoice.enabled
            ? isExplicitlyEnabled(submitted) && isExplicitlyEnabled(current)
            : isChannelDisabled(submitted));
        // Confirm disabled no-ops and explicit choices that can supersede a
        // pending list action after validation has finished.
        const verifyUnchanged = unchanged && (isChannelDisabled(submitted) || matchesExplicitChoice);
        if (verifyUnchanged) await verifySavedChannel(currentFingerprint);
        assertSession();
        if ((options.validateScripts || verifyUnchanged) && fingerprint(channel) !== workingAtSubmit) {
            throw new Error('The draft changed while preparing to save. Save again to review the current draft.');
        }
        if (unchanged) {
            // A recovered create may already have persisted this repair.
            if (credentialRepair) repairFileCredentials(channel);
            if (invalidScripts || preservedDisabled) disableChannel(channel);
            if (scriptValidation !== null) state.savedScriptIssue = scriptIssue;
            if (matchesExplicitChoice) explicitEnabledChoice.onVerifiedUnchanged();
            return true;
        }
        const confirmedLosses = new Set<string>();
        let approvedInvalidColumns: MetaDataColumn[] | undefined;
        const confirmMetaDataLoss = async (saved: any, previous: MetaDataColumn[] = []) => {
            approvedInvalidColumns = currentPlaceholder ? await readInvalidMetaDataColumns(currentPlaceholder, assertSession) : undefined;
            assertSession();
            const affected = new Map<string, MetaDataLoss>();
            // Either saved schema may have been deployed while the editor was open.
            for (const { name, type } of [...previous, ...(approvedInvalidColumns ?? metaDataColumns(saved))]) {
                if (!name) continue;
                const replacement = columns.get(name);
                if (replacement && replacement.type === type) continue;
                const loss = { name, previousType: type, newType: replacement?.type };
                const key = JSON.stringify(loss);
                if (!confirmedLosses.has(key)) affected.set(key, loss);
            }
            if (!affected.size) return true;
            if (!options.confirmMetaDataLoss) throw new Error('Saving these custom metadata changes requires data-loss confirmation.');
            if (!await confirm(options.confirmMetaDataLoss([...affected.values()]))) return false;
            for (const key of affected.keys()) confirmedLosses.add(key);
            return true;
        };
        if (current && !await confirmMetaDataLoss(current, state.isNew ? [] : state.savedColumns)) return false;
        normalizeChannelDataTypeArrays(submitted);
        const originalTagIds = new Set<string>(api.asList(original?.exportData?.channelTags, 'channelTag')
            .map(tag => String(tag?.id)));
        const currentTags = api.asList<ChannelTag>(current?.exportData?.channelTags, 'channelTag');
        await restoreChannelTagNames(submitted, originalTagIds, currentTags);
        assertSession();
        const exportData = submitted.exportData = submitted.exportData || {};
        const metadata = exportData.metadata = exportData.metadata || { enabled: true };
        const previousTime = modifiedTime(current);
        // Swing stamps the actual save time; do not synthesize future metadata.
        const stamp = Date.now();
        metadata.lastModified = { time: stamp, timezone: metadata.lastModified?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' };
        if (options.userId !== undefined && options.userId !== null) metadata.userId = Number(options.userId);
        const creating = state.isNew && !current;
        submitted.revision = creating ? (Number(channel.revision) || 0) : (Number(current.revision) || 0) + 1;
        const serialize = () => state.serialize ? state.serialize(submitted) : submitted;
        let body = serialize();
        const writeChannel = async (dispatch: () => Promise<unknown>, previous?: any) => {
            let receipt: string | undefined;
            let rejected = false;
            let engineFinished = false;
            try {
                receipt = String(await dispatch());
                engineFinished = true;
                return receipt;
            } catch (error) {
                rejected = channelWriteRejected(error);
                engineFinished = error instanceof ApiError && error.status === 500;
                throw error;
            } finally {
                // A dispatched invalid save may have applied the disabled
                // payload even if its receipt was lost. Clear the old Enable
                // choice so a script-only retry cannot re-enable the channel.
                if (receipt !== 'true' && receipt !== 'false' && (invalidScripts || previous)) {
                    assertSession();
                    if (invalidScripts) disableChannel(channel);
                    if (previous) {
                        // If the retry never reached the engine, the preceding verified
                        // disabled save can still be current. Keep only this one fallback.
                        const previousVerified = verifiedDisabledSave !== undefined && fingerprint(previous) === verifiedDisabledSave;
                        if (previousVerified || (isChannelDisabled(submitted) && isChannelDisabled(channel))) {
                            state.interruptedDisabledUpdate = { submitted, previous, previousVerified, assertSession };
                        } else delete state.interruptedDisabledUpdate;
                    }
                }
                if (options.onChannelWrite && !rejected && receipt !== 'false') {
                    assertSession();
                    const explicitEnable = explicitEnabledChoice?.enabled === true;
                    const enabledChoice = isChannelDisabled(submitted) ? false
                        : isExplicitlyEnabled(submitted) && (isChannelDisabled(original) || verifiedDisabledSave || enableAfterLocalDisable || explicitEnable)
                            ? true : undefined;
                    const verify: VerifyChannelWrite | undefined = receipt === 'true' ? undefined : async () => {
                        const { model: saved } = await readEditorChannel(channel.id).catch(() => ({ model: null }));
                        assertSession();
                        if (saved?.id !== submitted.id) return 'unverified';
                        if (!previous || fingerprint(saved) !== fingerprint(previous)) return 'changed';
                        // A transport failure can arrive while the engine is still handling the write.
                        return engineFinished ? 'unchanged' : 'unverified';
                    };
                    await options.onChannelWrite(enabledChoice, verify);
                }
            }
        };
        let accepted: any;
        if (creating) {
            // The engine's POST can update an existing ID. Recheck the
            // earlier absence after validation and any creation retry consent.
            if (checkCreateId) {
                const latest = await readCurrentIfPresent().catch((cause: unknown) => {
                    assertSession();
                    throw new Error('Could not verify that the channel ID is still available. Retry saving.', { cause });
                });
                assertSession();
                if (latest) throw new Error('A channel with this ID appeared while preparing to save. Check it in Channels before retrying.');
            }
            state.creationAttempts = [...(state.creationAttempts || []), submitted];
            accepted = await writeChannel(() => api.channels.create(body));
            assertSession();
            if (String(accepted) === 'false') state.creationAttempts = state.creationAttempts.filter(attempt => attempt !== submitted);
        }
        else {
            const startEdit = new Date(Math.ceil((Number.isFinite(previousTime) ? previousTime : Date.now()) / 1000) * 1000);
            let approved = currentFingerprint;
            accepted = await updateChannelWithConflict(channel.id,
                async override => {
                    const { model: latest, placeholder } = await verifySavedChannel(approved);
                    // An unchanged placeholder can conceal a different saved schema.
                    if (placeholder) {
                        if (!approvedInvalidColumns || fingerprint(await readInvalidMetaDataColumns(placeholder, assertSession))
                            !== fingerprint(approvedInvalidColumns)) throw savedChannelChanged();
                    } else if (approvedInvalidColumns) throw savedChannelChanged();
                    assertSession();
                    return writeChannel(() => api.channels.update(channel.id, body, override, override ? undefined : startEdit), latest);
                },
                {
                    ...options, assertSession,
                    readLatest: readCurrent,
                    confirmOverride: async latest => {
                        // An implicit Disable only covered a saved model that
                        // also reported disabled. Revisit the choice on retry.
                        if (chooseEnabledState && currentConfirmsDisable && !isChannelDisabled(latest)) throw savedChannelChanged();
                        approved = fingerprint(latest);
                        if (!await confirmMetaDataLoss(latest)) return false;
                        assertSession();
                        if (mustKeepDisabled(latest)) {
                            disableChannel(submitted);
                            preservedDisabled = true;
                            body = serialize();
                        }
                        return true;
                    }
                });
            if (!accepted) return false;
        }
        if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
        const unchangedDuringWrite = fingerprint(channel) === workingAtSubmit;
        // Creation is accepted independently of later dependency/deploy stages.
        state.isNew = false;
        state.savedColumns = metaDataColumns(submitted);
        delete state.interruptedDisabledUpdate;
        state.creationAttempts = undefined;
        channel.revision = submitted.revision || 1;
        (channel.exportData = channel.exportData || {}).metadata = clone(metadata);
        if (credentialRepair && unchangedDuringWrite) repairFileCredentials(channel);
        state.baseline = fingerprint({ ...submitted, revision: channel.revision });
        state.savedSnapshot = body;
        if (scriptValidation !== null) state.savedScriptIssue = scriptIssue;
        // Only this write's readback can confirm that this save was invalid.
        state.savedAsInvalid = false;
        const acknowledged = clone(channel);
        let readbackEnabled = false;
        // The engine can retain the old revision for a metadata-only save and
        // normalize model fields. Rebase only a receipt carrying our save stamp;
        // a newer writer's model must never become this draft's clean baseline.
        try {
            const persisted = await readCurrent();
            assertSession();
            if (persisted && persisted.id === submitted.id) {
                const invalid = state.imported && persisted.name === submitted.name ? currentPlaceholder : undefined;
                // An invalid placeholder omits the save stamp. Only the original
                // XML can distinguish our save from a different writer's.
                const ownSave = invalid
                    ? await matchesInvalidSave(invalid, stamp, metadata.userId, assertSession)
                    : modifiedTime(persisted) === stamp
                        && (persisted.revision === acknowledged.revision || persisted.revision === current?.revision);
                assertSession();
                // Enable and Disable may leave both the revision and stamp intact.
                readbackEnabled = !invalid && isChannelDisabled(submitted) && isExplicitlyEnabled(persisted);
                if (ownSave) {
                    channel.revision = acknowledged.revision = persisted.revision;
                    if (isChannelDisabled(persisted) && !isChannelDisabled(submitted)) {
                        disableChannel(channel);
                        disableChannel(acknowledged);
                        preservedDisabled = true;
                    }
                    state.baseline = fingerprint(persisted);
                    // Keep the submitted snapshot for invalid-channel recovery.
                    if (invalid) state.savedAsInvalid = true;
                    else {
                        state.savedColumns = metaDataColumns(persisted);
                        state.savedSnapshot = currentXml ?? clone(persisted);
                    }
                }
            }
        } catch {
            // An ordinary readback failure does not undo the accepted write.
            // Session invalidation must still stop callers from starting later
            // library/dependency/deployment stages as a departed user.
            assertSession();
        }
        // An edit made during a normalizing save must remain unsaved.
        state.workingBaseline = (normalized || preservedDisabled) && !unchangedDuringWrite
            ? workingAtSubmit : fingerprint(acknowledged);
        if (readbackEnabled) throw enabledAfterDisabledSave();
        return true;
    } finally {
        state.saving = false;
    }
}
