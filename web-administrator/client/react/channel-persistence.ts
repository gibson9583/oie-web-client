import { describeTargets } from './action-targets.js';
import { confirmDialog, h, modal, toast } from '@oie/web-ui';
import api from '../core/api.js';
import * as store from '../core/store.js';
import { channelEditState, channelWriteRejected, isChannelDisabled, saveChannelModel } from '../core/channel-save.js';
import { isInvalidChannelPlaceholder } from '../core/channel-xml.js';
import { captureEngineSession } from '../core/engine-fetch.js';
import { parseMessageDocument } from '../core/message-xml.js';
import { channelScripts } from './channel-settings.js';
import { validateScript } from '../core/serialize.js';
import { webSupportBase } from '../core/websupport.js';
import { channelDependencyState, persistLibraryAssociations, persistChannelDependencies } from '../core/channel-dependencies.js';

export type ChannelEnabledIntent = {
    enabled: boolean;
    isCurrent: () => boolean;
    write?: ChannelEnabledWrite;
    saveVersion: number;
    skip?: string;
};

type ChannelEnabledWrite = {
    request: ReturnType<typeof api.channels.setEnabled>;
    assertSession: () => void;
    enabled: boolean;
    acknowledged: boolean;
    reconciled?: boolean;
    previousDisable?: ChannelEnabledWrite;
};

// Batches can outlive their list view. Keep a confirmed Disable through stale
// or incomplete reads and through an unsuccessful attempt to enable again.
export const channelEnabledIntents = new Map<string, ChannelEnabledIntent>();
export const enabledWrites = new Map<string, ChannelEnabledWrite>();
const channelOperations = new Map<string, { assertSession: () => void; done: Promise<void> }>();
const editorEnabledChoices = new WeakMap<object, { disable?: ChannelEnabledWrite; intent?: ChannelEnabledIntent }>();
const activeBulkDeploys = new Set<{ blocked: Set<string>; isCurrent: () => boolean }>();

export async function withDeployBlockedChannels<T>(run: (blocked: ReadonlySet<string>) => Promise<T>): Promise<T> {
    const deploy = { blocked: new Set<string>(), isCurrent: channelSessionActive() };
    activeBulkDeploys.add(deploy);
    try {
        return await run(deploy.blocked);
    } finally {
        activeBulkDeploys.delete(deploy);
    }
}

function blockActiveBulkDeploys(id: string) {
    for (const deploy of activeBulkDeploys) if (deploy.isCurrent()) deploy.blocked.add(id);
}

function currentOperation<T extends { assertSession: () => void }>(operations: Map<string, T>, id: string): T | undefined {
    const operation = operations.get(id);
    try { operation?.assertSession(); } catch {
        operations.delete(id);
        return undefined;
    }
    return operation;
}

export const localEnabledWrite = (id: string) => currentOperation(enabledWrites, id);
export const pendingChannelOperation = (id: string) => currentOperation(channelOperations, id);

export function acknowledgedEnabledWrites() {
    return new Map([...enabledWrites].filter(([, write]) => write.acknowledged));
}

function localChannelDisable(id: string, state?: 'acknowledged') {
    const write = localEnabledWrite(id);
    return write && !write.enabled && (state !== 'acknowledged' || write.acknowledged) ? write : write?.previousDisable;
}

export async function writeChannelEnabled(id: string, intent: ChannelEnabledIntent, assertSession: () => void) {
    const previousDisable = localChannelDisable(id, 'acknowledged');
    const { enabled } = intent;
    const write: ChannelEnabledWrite = { request: api.channels.setEnabled(id, enabled), assertSession, enabled, acknowledged: false, previousDisable };
    intent.write = write;
    enabledWrites.set(id, write);
    try {
        await write.request;
        assertSession();
        write.acknowledged = true;
    } catch (error) {
        // A lost receipt can outlive the local write while Deploy still has an older list.
        if (!enabled && !channelWriteRejected(error) && localEnabledWrite(id) === write) {
            blockActiveBulkDeploys(id);
        }
        throw error;
    } finally {
        if (!write.acknowledged && enabledWrites.get(id) === write) {
            if (previousDisable) enabledWrites.set(id, previousDisable);
            else enabledWrites.delete(id);
        }
        delete write.previousDisable;
    }
}

function isQueued(intent?: ChannelEnabledIntent): intent is ChannelEnabledIntent {
    return !!intent && !intent.write && !intent.skip && intent.isCurrent();
}

export function hasLocalChannelDisable(id: string, observedWrite?: ChannelEnabledWrite): boolean {
    const intent = channelEnabledIntents.get(id);
    const disable = localChannelDisable(id);
    return (isQueued(intent) && !intent.enabled) || (disable !== undefined && disable !== observedWrite);
}

export function recordChannelEnabledChoice(channel: { id: string }, enabled: boolean) {
    const disable = enabled ? localChannelDisable(channel.id) : undefined;
    const pending = channelEnabledIntents.get(channel.id);
    // Bind the choice to the opposing action that was already pending.
    const intent = isQueued(pending) && pending.enabled !== enabled ? pending : undefined;
    if (disable || intent) editorEnabledChoices.set(channel, { disable, intent });
    else editorEnabledChoices.delete(channel);
}

export function capturePendingChannelDisable(id: string, isCurrent: () => boolean) {
    const intent = channelEnabledIntents.get(id);
    const queued = intent?.enabled === false && intent.isCurrent() ? intent : undefined;
    const pending = localEnabledWrite(id);
    return async () => {
        if (!isCurrent()) return false;
        const write = pending?.enabled === false && !pending.acknowledged ? pending : queued?.write;
        if (write?.enabled !== false || write.acknowledged) return true;
        try {
            await write.request;
        } catch (error) {
            if (!isCurrent()) return false;
            // A lost response can leave the engine processing Disable after the
            // confirmation opens. Ask the operator to check before trying again.
            if (!channelWriteRejected(error)) {
                toast('The Disable action outcome is unknown. Check the saved channel before deploying again.', 'warn');
                return false;
            }
        }
        return isCurrent();
    };
}

async function waitForEnabledWrite(write: ReturnType<typeof localEnabledWrite>): Promise<boolean> {
    if (!write || write.acknowledged) return true;
    try {
        await write.request;
        return true;
    } catch {
        // The batch reports its error, and the request may still take effect.
        return false;
    }
}

export async function runChannelOperation(ids: string[], assertSession: () => void,
    operation: (release: () => void) => Promise<boolean>): Promise<boolean> {
    if (ids.some(pendingChannelOperation)) {
        toast('A save or deployment is already in progress for this channel.', 'warn');
        return false;
    }
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    const pending = { assertSession, done };
    for (const id of ids) channelOperations.set(id, pending);
    const release = () => {
        for (const id of ids) {
            if (channelOperations.get(id) === pending) channelOperations.delete(id);
        }
        resolve();
    };
    try {
        return await operation(release);
    } finally {
        release();
    }
}

/** UI continuations must stop quietly when their initiating session has ended. */
export function channelSessionActive(isActive?: () => boolean): () => boolean {
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); }
    catch { return () => false; }
    return () => {
        try { assertSession(); } catch { return false; }
        return isActive?.() ?? true;
    };
}

export const confirmLibraryOverwrite = () => confirmDialog('Code Template Libraries Modified',
    'One or more code templates or libraries have been modified since you last refreshed. Do you want to overwrite the changes?',
    { danger: true, okLabel: 'Overwrite' });

export const confirmChannelOverwrite = (channel: { id?: string; name?: string }) => confirmDialog('Channel Modified',
    `The saved ${describeTargets('channel', [channel])} has changed, or its edit timestamp could not be verified. Overwrite it with your changes?`,
    { danger: true, okLabel: 'Overwrite' });

function confirmChannelEnabledState(channel: { id: string; name?: string }) {
    return new Promise<'disable' | 'enable' | null>(resolve => modal({
        title: 'Confirm Channel Enabled State',
        body: h('div', `You disabled ${describeTargets('channel', [channel])} from Channels. The latest read could not confirm it is still disabled. Choose how to save it.`),
        onClose: () => resolve(null),
        buttons: [
            { label: 'Cancel', onClick: () => resolve(null) },
            { label: 'Save Disabled', onClick: () => resolve('disable') },
            { label: 'Save Enabled', onClick: () => resolve('enable') }
        ]
    }));
}

export { isChannelDisabled };

export function warnIfChannelDisabled(channel: any): boolean {
    if (!isChannelDisabled(channel)) return false;
    toast('Enable and save the channel before deploying.', 'warn');
    return true;
}

/** The engine's channel GET serializes an invalid placeholder as a plain Channel. */
export async function readSavedChannel(channelId: string) {
    let xml: string | undefined;
    const channel = await api.channels.get(channelId, value => { xml = value; });
    return { channel, invalid: !!xml && isInvalidChannelPlaceholder(parseMessageDocument(xml).documentElement) };
}

/** The engine can undeploy the running instance before skipping a disabled replacement. */
export async function deploySavedChannel(channelId: string, isCurrent: () => boolean, debugOptions?: string): Promise<boolean> {
    if (!isCurrent()) return false;
    const assertSession = captureEngineSession();
    const queued = channelEnabledIntents.get(channelId);
    // Let an earlier queued Disable finish before starting a deployment. An
    // accepted editor Enable may have already superseded that intent.
    if (isQueued(queued) && !queued.enabled) {
        toast('A Disable action is pending for this channel. Check its state before deploying.', 'warn');
        return false;
    }
    return runChannelOperation([channelId], assertSession, async () => {
        const write = localEnabledWrite(channelId);
        if (write?.enabled === false && !await waitForEnabledWrite(write)) return false;
        if (!isCurrent()) return false;
        if (localChannelDisable(channelId, 'acknowledged')) {
            toast('This channel was disabled from Channels. Enable and save the channel before deploying. If the enabled checkbox is already selected, clear and select it again.', 'warn');
            return false;
        }
        const { channel: saved, invalid } = await readSavedChannel(channelId);
        if (!isCurrent()) return false;
        if (!saved || saved.id !== channelId) throw new Error('The saved channel is no longer available. Reopen the channel list before deploying.');
        if (invalid) {
            toast(`The saved channel "${saved.name}" is invalid. Verify that the required extensions are installed before deploying.`, 'warn');
            return false;
        }
        if (warnIfChannelDisabled(saved)) return false;
        // The engine treats a missing metadata record as enabled.
        if (saved.exportData?.metadata != null && saved.exportData.metadata.enabled !== true) {
            throw new Error('The engine did not confirm that the saved channel is enabled.');
        }
        if (debugOptions === undefined) await api.engine.deploy(channelId);
        else await api.post(`/channels/${encodeURIComponent(channelId)}/_deploy`, null, { params: { returnErrors: true, debugOptions } });
        return isCurrent();
    });
}

export async function persistChannelModel(channel: any, prepare?: () => Promise<boolean>): Promise<boolean> {
    const assertSession = captureEngineSession();
    return runChannelOperation([channel.id], assertSession, async release => {
        if (prepare && !await prepare()) return false;
        return saveEditorChannel(channel, assertSession, release);
    });
}

function skipEnabledIntentAfterSave(intent: ChannelEnabledIntent, reason: string) {
    const action = intent.enabled ? 'enabling' : 'disabling';
    intent.skip = `${reason} Try ${action} it again.`;
}

export async function validateChannelScripts(scripts: ReturnType<typeof channelScripts>, assertSession: () => void) {
    const errors: string[] = [];
    const unavailable: string[] = [];
    const pending = scripts.filter(script => script.text.trim());
    if (!pending.length) return { errors, unavailable, unsupported: false };

    assertSession();
    let base: string | null;
    try {
        base = await webSupportBase();
    } catch (e) {
        assertSession();
        unavailable.push(`Script validation unavailable: ${(e as Error)?.message || e}`);
        return { errors, unavailable, unsupported: false };
    }
    assertSession();
    // Only confirmed missing endpoints establish the optional capability is
    // absent. An installed validator's failure is a separate result.
    if (base === null) return { errors, unavailable, unsupported: true };

    const results = await Promise.all(pending.map(script => validateScript(script.text)));
    assertSession();
    results.forEach((result, index) => {
        const label = pending[index].label;
        if (result.ok === false && result.message !== 'Unknown error occurred during validation.') errors.push(`${label} script: ${result.message}`);
        else if (result.ok !== true) unavailable.push(`Validation unavailable for the ${label} script: ${result.message}`);
    });
    return { errors, unavailable, unsupported: false };
}

async function saveEditorChannel(channel: any, assertSession: () => void, release: () => void): Promise<boolean> {
    assertSession();
    const wasDisabled = isChannelDisabled(channel);
    const earlierIntent = channelEnabledIntents.get(channel.id);
    const choice = editorEnabledChoices.get(channel);
    const earlierWrite = localEnabledWrite(channel.id);
    if (!await waitForEnabledWrite(earlierWrite)) return false;
    assertSession();
    const disable = localChannelDisable(channel.id, 'acknowledged');
    const enableAfterDisable = disable !== undefined
        && (choice?.disable === disable || choice?.intent?.write === disable);
    const conflictingIntent = earlierIntent === choice?.intent && isQueued(earlierIntent) ? earlierIntent : undefined;
    let scriptWarnings: string[] = [];
    const saved = await saveChannelModel(channel, {
        localDisable: enableAfterDisable ? 'enable' : disable ? () => confirmChannelEnabledState(channel) : undefined,
        explicitEnabledChoice: conflictingIntent && {
            enabled: !conflictingIntent.enabled,
            onVerifiedUnchanged: () => {
                if (channelEnabledIntents.get(channel.id) !== conflictingIntent || conflictingIntent.write || !conflictingIntent.isCurrent()) return;
                conflictingIntent.saveVersion++;
                skipEnabledIntentAfterSave(conflictingIntent, "A later save confirmed the channel's enabled state.");
            }
        },
        onChannelWrite: async (enabledChoice, verify) => {
            try {
                if (!verify && enabledChoice === true && disable && localEnabledWrite(channel.id) === disable) {
                    enabledWrites.delete(channel.id);
                    if (editorEnabledChoices.get(channel) === choice) editorEnabledChoices.delete(channel);
                }
                const intent = channelEnabledIntents.get(channel.id);
                const tracksIntent = intent && !intent.write && intent.isCurrent();
                const conflicts = tracksIntent && intent === earlierIntent && enabledChoice === !intent.enabled;
                const mayDisable = enabledChoice === false;
                const outcome = verify && (conflicts || (mayDisable && activeBulkDeploys.size)) ? await verify() : 'changed';
                if (outcome === 'unchanged') return;
                // An active deployment may still have a list from before this save.
                if (mayDisable) blockActiveBulkDeploys(channel.id);
                if (!tracksIntent || !intent.isCurrent() || channelEnabledIntents.get(channel.id) !== intent) return;
                intent.saveVersion++;
                if (conflicts) {
                    const reason = outcome === 'changed' ? 'The saved channel changed.' : 'The channel save could not be verified.';
                    skipEnabledIntentAfterSave(intent, reason);
                }
            } finally {
                // The engine has already applied this write before readback.
                if (!verify) release();
            }
        },
        validateScripts: async submitted => {
            const result = await validateChannelScripts(channelScripts(submitted), assertSession);
            if (result.errors.length) {
                scriptWarnings = ['Channel saved disabled because its lifecycle scripts contain errors.', ...result.errors, ...result.unavailable];
                return false;
            }
            if (result.unavailable.length) {
                if (!isChannelDisabled(submitted)) throw new Error(result.unavailable.join('\n'));
                scriptWarnings = ['Channel saved disabled without script validation. Validate the lifecycle scripts before deploying.', ...result.unavailable];
                return 'unavailable';
            }
            return result.unsupported ? null : true;
        },
        userId: store.getState('user')?.id,
        skipUnchanged: true,
        confirmCreationRetry: () => confirmDialog('Creation Outcome Unknown',
            `The previous create request for ${describeTargets('channel', [channel])} did not return a result and the channel is not visible yet. The engine may still be processing it. Retry creation with the same channel ID?`,
            { danger: true, okLabel: 'Retry Creation' }),
        confirmConflict: () => confirmChannelOverwrite(channel),
        confirmMetaDataLoss: columns => {
            const affected = columns.map(({ name, previousType, newType }) =>
                newType ? `${name} (${previousType} → ${newType})` : `${name} (${previousType}, removed)`);
            return confirmDialog('Custom Metadata Data Loss',
                `Deploying ${describeTargets('channel', [channel])} after this save will delete stored values for these custom metadata columns. ` +
                affected.join(', '), { danger: true, okLabel: 'Save Anyway' });
        }
    });
    assertSession();
    if (saved) {
        store.setState('editingChannelNew', false);
        if (scriptWarnings.length) toast(scriptWarnings.join('\n'), 'warn');
        else if (!wasDisabled && isChannelDisabled(channel)) toast('Your changes were saved with the channel disabled.', 'info');
    }
    return saved;
}

/** Classic/subeditor saves also finish shared writes carried from the wizard. */
export async function persistChannelEdits(channel: any, prepare?: () => Promise<boolean>): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await persistChannelModel(channel, prepare);
    assertSession();
    if (!saved) return false;
    const pending = channelDependencyState(channel);
    const version = channel['@version'] || store.getState('serverVersion');
    const librariesSaved = await persistLibraryAssociations(channel, pending.libraries, version, confirmLibraryOverwrite);
    assertSession();
    if (!librariesSaved) return false;
    await persistChannelDependencies(pending.dependencies);
    assertSession();
    return true;
}

export function warnIfChannelSavedAsInvalid(channel: { name: string }): boolean {
    if (!channelEditState(channel).savedAsInvalid) return false;
    toast(`The engine saved "${channel.name}" as an invalid channel. Verify that the required extensions are installed. You can export the original definition for recovery.`, 'warn');
    return true;
}

export function notifyChannelSaved(channel: { name: string }) {
    if (!warnIfChannelSavedAsInvalid(channel)) toast(`Saved ${channel.name}`);
}
