import { describeTargets } from './action-targets.js';
import { confirmDialog } from '@oie/web-ui';
import * as store from '../core/store.js';
import api from '../core/api.js';
import { channelEditState, saveChannelModel, verifyChannelForDeployment } from '../core/channel-save.js';
import { captureEngineSession } from '../core/engine-fetch.js';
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

export async function persistChannelModel(channel: any, forDeployment = false): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await saveChannelModel(channel, {
        userId: store.getState('user')?.id,
        skipUnchanged: true,
        forDeployment,
        confirmCreationRetry: () => confirmDialog('Creation Outcome Unknown',
            `The previous create request for ${describeTargets('channel', [channel])} did not return a result and the channel is not visible yet. The engine may still be processing it. Retry creation with the same channel ID?`,
            { danger: true, okLabel: 'Retry Creation' }),
        confirmConflict: () => confirmChannelOverwrite(channel)
    });
    assertSession();
    if (saved) {
        const state = channelEditState(channel);
        state.channelStageComplete = true;
        if (forDeployment) state.deployAfterSave = true;
        store.setState('editingChannelNew', false);
    }
    return saved;
}

/** Classic/subeditor saves also finish shared writes carried from the wizard. */
export async function persistChannelEdits(channel: any, forDeployment = false): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await persistChannelModel(channel, forDeployment);
    assertSession();
    if (!saved) return false;
    const pending = channelDependencyState(channel);
    const version = channel['@version'] || store.getState('serverVersion');
    const librariesSaved = await persistLibraryAssociations(channel, pending.libraries, version, confirmLibraryOverwrite);
    assertSession();
    if (!librariesSaved) return false;
    await persistChannelDependencies(pending.dependencies);
    assertSession();
    channelEditState(channel).channelStageComplete = false;
    return true;
}

/** A failed Save & Deploy keeps its reviewed model across retries and editor handoffs. */
export async function deployEditorChannel(channel: any, debugOptions?: string): Promise<void> {
    const assertSession = captureEngineSession();
    await verifyChannelForDeployment(channel);
    assertSession();
    if (debugOptions) {
        await api.post(`/channels/${channel.id}/_deploy`, null, { params: { returnErrors: true, debugOptions } });
    } else {
        await api.engine.deploy(channel.id);
    }
    assertSession();
    channelEditState(channel).deployAfterSave = false;
}
