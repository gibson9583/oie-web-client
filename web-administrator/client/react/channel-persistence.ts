import { describeTargets } from './action-targets.js';
import { confirmDialog, toast } from '@oie/web-ui';
import * as store from '../core/store.js';
import { channelEditState, saveChannelModel } from '../core/channel-save.js';
import { captureEngineSession } from '../core/engine-fetch.js';
import { channelScripts, validateChannelScripts } from './channel-script-validation.js';
import { channelDependencyState, persistLibraryAssociations, persistChannelDependencies } from '../core/channel-dependencies.js';

/** UI continuations must stop quietly when their initiating session has ended. */
export function channelSessionActive(): () => boolean {
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); }
    catch { return () => false; }
    return () => {
        try { assertSession(); return true; }
        catch { return false; }
    };
}

export const confirmLibraryOverwrite = () => confirmDialog('Code Template Libraries Modified',
    'One or more code templates or libraries have been modified since you last refreshed. Do you want to overwrite the changes?',
    { danger: true, okLabel: 'Overwrite' });

export const confirmChannelOverwrite = (channel: { id?: string; name?: string }) => confirmDialog('Channel Modified',
    `The saved ${describeTargets('channel', [channel])} has changed, or its edit timestamp could not be verified. Overwrite it with your changes?`,
    { danger: true, okLabel: 'Overwrite' });

export function isChannelDisabled(channel: any): boolean {
    const enabled = channel.exportData?.metadata?.enabled;
    return enabled === false || enabled === 'false';
}

export function warnIfChannelDisabled(channel: any): boolean {
    if (!isChannelDisabled(channel)) return false;
    toast('Enable and save the channel before deploying.', 'warn');
    return true;
}

export async function persistChannelModel(channel: any): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    let scriptWarnings: string[] = [];
    const saved = await saveChannelModel(channel, {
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
    }
    return saved;
}

/** Classic/subeditor saves also finish shared writes carried from the wizard. */
export async function persistChannelEdits(channel: any): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await persistChannelModel(channel);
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
