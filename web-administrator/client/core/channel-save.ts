import api from './api.js';
import { encodeChannelTemplates } from './oie.js';
import { captureEngineSession } from './engine-fetch.js';
import { normalizeChannelDataTypeArrays } from './datatype-arrays.js';
import { assertReloadableChannelResponseNames } from './channel-xml.js';
import { channelDraftFromXml } from './channel-draft-xml.js';
import { parseMessageDocument } from './message-xml.js';
import { toXStreamXml } from './xstream-xml.js';
import type { ChannelTag } from './wire-types.js';

type ChannelEditSource = { serialize?: (submitted: any) => string; read: (captureXml?: (xml: string) => void) => Promise<any> };
/** Stock GET exposes a diagnostic clone when it cannot deserialize a saved
 * definition. Editing that clone would replace the original XML. */
export class InvalidImportedChannelError extends Error {}
type EditState = { isNew: boolean; baseline: string | null; workingBaseline: string | null; saving: boolean; creationAttempts?: any[]; source?: ChannelEditSource; savedSnapshot?: string | object };
const sessions = new WeakMap<object, EditState>();
const clone = (value: any): any => JSON.parse(JSON.stringify(value));

export function decodeJavaInt(value: unknown): number {
    if (typeof value === 'string') {
        // XStream's int converter uses Long.decode. Preserve valid spellings
        // from older wire models while rejecting values that would wrap.
        const match = /^([+-]?)(?:(?:0[xX]|#)([\da-fA-F]+)|0([0-7]*)|([1-9]\d*))$/.exec(value);
        if (!match || match[0] !== value) return NaN;
        const [, sign, hex, octal, decimal] = match;
        const magnitude = hex !== undefined ? parseInt(hex, 16) : octal !== undefined ? parseInt(octal || '0', 8) : Number(decimal);
        value = sign === '-' ? -magnitude : magnitude;
    }
    return typeof value === 'number' && Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647
        ? value : NaN;
}

/** Some source settings can be hidden but still go over the wire. This guard
 * applies to their stored representation independently of form validation. */
export function sourceIntegerProblems(channel: any): string[] {
    const properties = channel?.sourceConnector?.properties;
    const poll = properties?.pollConnectorProperties;
    const fields = [
        ['Max Processing Threads', properties?.sourceConnectorProperties?.processingThreads],
        ['Polling Frequency', poll?.pollingFrequency],
        ['Polling Hour', poll?.pollingHour],
        ['Polling Minute', poll?.pollingMinute]
    ] as const;
    return fields
        .filter(([, value]) => value !== undefined && Number.isNaN(decodeJavaInt(value)))
        .map(([label]) => label + " must be a whole number in the engine's integer range of −2,147,483,648 to 2,147,483,647.");
}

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

async function readChannelEditDraft(id: string, captureXml?: (xml: string) => void): Promise<{
    model: any; serialize?: (submitted: any) => string;
}> {
    let xml: string | undefined;
    const model = await api.channels.get(id, text => { xml = text; captureXml?.(text); });
    // The ordinary reader stores XStream aliases as markers. Resolve them so
    // forms can display and validate the actual values.
    if (model && xml && /\sreference\s*=/.test(xml)) {
        const root = parseMessageDocument(xml).documentElement;
        if (root.hasAttribute('reference') || root.querySelector('[reference]')) {
            return channelDraftFromXml(root);
        }
    }
    return { model };
}

export async function loadChannelForEdit(id: string): Promise<any> {
    let savedSnapshot: string | undefined;
    const { model: channel, serialize } = await readChannelEditDraft(id, xml => { savedSnapshot = xml; });
    if (!channel || channel.id !== id) throw new Error(`Channel ${id} was not found.`);
    const baseline = fingerprint(channel);
    const source: ChannelEditSource = { read: async capture => (await readChannelEditDraft(id, capture)).model };
    if (serialize) {
        source.serialize = submitted => {
            assertReloadableChannelResponseNames(submitted);
            return serialize(submitted);
        };
    }
    sessions.set(channel, { isNew: false, baseline, workingBaseline: baseline, saving: false, source, savedSnapshot });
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

/** The persisted model has been read back after an overwrite. A new import
 * carries its source XML through the editor until the operator chooses Save. */
export function beginImportedChannelEdit(channel: any, isNew: boolean, source: ChannelEditSource, savedSnapshot?: string): void {
    const baseline = isNew ? null : fingerprint(channel);
    sessions.set(channel, { isNew, baseline, workingBaseline: baseline, saving: false, source, savedSnapshot });
}

/** Swing exports the editor's saved model. Retain its native XML, including
 * plugin field order and object references. An accepted write without a matching
 * readback can still export the exact configuration we submitted. */
export function savedChannelXml(channel: object): string {
    const snapshot = sessions.get(channel)?.savedSnapshot;
    if (!snapshot) throw new Error('Reopen the saved channel before exporting it.');
    return typeof snapshot === 'string' ? snapshot
        : toXStreamXml('channel', encodeChannelTemplates(clone(snapshot)), 'channel', { allowXStreamCharacterReferences: true });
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

/** Swing's conflict choice is shared by imports and editor saves. Retry only
 * the channel write, using the latest saver rather than a cached channel list. */
export async function updateChannelWithConflict(channelId: string, update: (override: boolean) => Promise<unknown>, options: {
    userId?: string | number;
    confirmConflict: (lastUserId?: string | number) => Promise<boolean>;
    assertSession: () => void;
}): Promise<boolean> {
    const { assertSession } = options;
    assertSession();
    let accepted = await update(false);
    assertSession();
    if (String(accepted) === 'false') {
        const latest = await api.channels.get(channelId);
        assertSession();
        if (!latest || latest.id !== channelId) throw new Error('The channel was removed. Reopen the channel list before saving.');
        if (!savedByUser(latest, options.userId)) {
            const confirmed = await options.confirmConflict(latest.exportData?.metadata?.userId);
            assertSession();
            if (!confirmed) return false;
        }
        accepted = await update(true);
        assertSession();
    }
    if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
    return true;
}

function channelContent(channel: any): string {
    // Compare templates in their wire form too.
    const content = encodeChannelTemplates(clone(channel));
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
                .map(([key, node]) => [key, key.startsWith('@') && node == null ? node : wireElements(node)]);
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

/** Shared legacy-engine contract. The preflight catches revision/metadata changes
 * inside the engine's second-resolution timestamp window. Conflict choices
 * follow Swing: same-user replacement proceeds; other users require confirmation.
 * The remaining read-to-write race is documented, not an atomic CAS. */
export async function saveChannelModel(channel: any, options: {
    userId?: string | number;
    confirmConflict: (lastUserId?: string | number) => Promise<boolean>;
    confirmCreationRetry?: () => Promise<boolean>;
    skipUnchanged?: boolean;
    assertCanSave?: () => void;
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
    let lastReadXml: string | undefined;
    const readPersisted = () => {
        lastReadXml = undefined;
        const capture = (xml: string) => { lastReadXml = xml; };
        return state.source ? state.source.read(capture) : api.channels.get(channel.id, capture);
    };
    try {
        let current: any = null;
        // An imported ID comes from another server. Another user may create it
        // while this unsaved draft is open; stock POST also updates existing IDs.
        if (state.isNew && state.source && !state.creationAttempts?.length) {
            try { current = await readPersisted(); }
            catch (e: any) {
                if (e instanceof InvalidImportedChannelError) throw new Error('A channel with this ID now exists. Import again to review the latest channel before saving.');
                if (e.status !== 404) throw e;
            }
            assertSession();
            if (current) throw new Error('A channel with this ID now exists. Import again to review the latest channel before saving.');
        }
        if (state.isNew && state.creationAttempts?.length) {
            try { current = await readPersisted(); }
            catch (e: any) {
                if (e instanceof InvalidImportedChannelError) throw new Error('A channel with this ID exists, but the interrupted creation could not be verified. Open it from Channels before saving again.');
                if (e.status !== 404) throw e;
            }
            assertSession();
            if (current) {
                const attempt = state.creationAttempts.find(candidate => current.id === channel.id
                    && modifiedTime(current) === modifiedTime(candidate) && channelContent(current) === channelContent(candidate));
                if (!attempt) throw new Error('A channel with this ID exists, but the interrupted creation could not be verified. Open it from Channels before saving again.');
                // The lost response belonged to our UUID and submitted model.
                // Keep any edits made since then, but never POST another create.
                state.isNew = false;
                state.baseline = fingerprint(current);
                state.savedSnapshot = lastReadXml ?? current;
                const acknowledged = clone(attempt);
                acknowledged.revision = current.revision;
                state.workingBaseline = fingerprint(acknowledged);
                channel.revision = current.revision;
                const metadata = (channel.exportData = channel.exportData || {}).metadata || {};
                channel.exportData.metadata = { ...attempt.exportData.metadata, ...metadata,
                    lastModified: attempt.exportData.metadata.lastModified, userId: attempt.exportData.metadata.userId };
                state.creationAttempts = undefined;
            } else if (!options.confirmCreationRetry || !await confirm(options.confirmCreationRetry())) return false;
        }
        let conflict = false;
        if (!state.isNew) {
            if (!state.baseline) throw new Error('Cannot verify the original channel. Reopen it before saving.');
            try { current = current || await readPersisted(); }
            catch (e) {
                if (e instanceof InvalidImportedChannelError) throw new Error('The saved channel is now invalid. Export the original from Channels before saving your changes.');
                throw e;
            }
            assertSession();
            if (!current || current.id !== channel.id) throw new Error('The channel was removed. Reopen the channel list before saving.');
            conflict = fingerprint(current) !== state.baseline;
            if (conflict && !savedByUser(current, options.userId) && !await confirm(options.confirmConflict(current.exportData?.metadata?.userId))) return false;
        }
        // Check before JSON cloning, which can silently turn a non-finite
        // number into null, and before any channel or dependent write.
        const sourceProblems = sourceIntegerProblems(channel);
        if (sourceProblems.length) throw new Error(sourceProblems.join('\n'));
        const submitted = clone(channel);
        const workingAtSubmit = fingerprint(channel);
        const credentialRepair = repairFileCredentials(submitted);
        const normalizedAtSubmit = credentialRepair ? fingerprint(submitted) : workingAtSubmit;
        if (!state.isNew && !conflict && options.skipUnchanged
            && normalizedAtSubmit === state.workingBaseline) {
            // A recovered create may already have persisted this repair.
            if (credentialRepair) repairFileCredentials(channel);
            return true;
        }
        normalizeChannelDataTypeArrays(submitted);
        const original = state.baseline ? JSON.parse(state.baseline) : null;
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
        submitted.revision = state.isNew ? (Number(channel.revision) || 0) : (Number(current.revision) || 0) + 1;
        let accepted: any;
        const body = state.source?.serialize ? state.source.serialize(submitted) : submitted;
        if (state.isNew) {
            options.assertCanSave?.();
            state.creationAttempts = [...(state.creationAttempts || []), submitted];
            accepted = await api.channels.create(body);
            assertSession();
            if (String(accepted) === 'false') state.creationAttempts = state.creationAttempts.filter(attempt => attempt !== submitted);
        }
        else {
            const startEdit = new Date(Math.ceil((Number.isFinite(previousTime) ? previousTime : Date.now()) / 1000) * 1000);
            accepted = await updateChannelWithConflict(channel.id,
                override => {
                    options.assertCanSave?.();
                    return api.channels.update(channel.id, body, override, override ? undefined : startEdit);
                },
                { ...options, assertSession });
            if (!accepted) return false;
        }
        if (String(accepted) !== 'true') throw new Error('The engine did not confirm the channel save. Your changes are still unsaved.');
        const unchangedDuringWrite = fingerprint(channel) === workingAtSubmit;
        // Creation is accepted independently of later dependency/deploy stages.
        state.isNew = false;
        state.creationAttempts = undefined;
        channel.revision = submitted.revision || 1;
        (channel.exportData = channel.exportData || {}).metadata = metadata;
        if (credentialRepair && unchangedDuringWrite) repairFileCredentials(channel);
        state.baseline = fingerprint({ ...submitted, revision: channel.revision });
        state.savedSnapshot = body;
        // The engine can retain the old revision for a metadata-only save and
        // normalize model fields. Rebase only a receipt carrying our save stamp;
        // a newer writer's model must never become this draft's clean baseline.
        try {
            const persisted = await readPersisted();
            assertSession();
            if (persisted && persisted.id === channel.id && modifiedTime(persisted) === stamp
                && (persisted.revision === channel.revision || persisted.revision === current?.revision)) {
                channel.revision = persisted.revision;
                state.baseline = fingerprint(persisted);
                state.savedSnapshot = lastReadXml ?? persisted;
            }
        } catch (e) {
            // An ordinary readback failure does not undo the accepted write.
            // Session invalidation must still stop callers from starting later
            // library/dependency/deployment stages as a departed user.
            assertSession();
            if (e instanceof InvalidImportedChannelError) throw e;
        }
        // A credential edit made during the request must remain unsaved. Force
        // the next Save to send it instead of treating the live draft as sent.
        state.workingBaseline = credentialRepair && !unchangedDuringWrite
            ? workingAtSubmit : fingerprint(channel);
        return true;
    } finally {
        state.saving = false;
    }
}
