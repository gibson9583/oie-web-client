import { describeTargets } from './action-targets.js';
import { users } from '@oie/web-api';
import { optionYesNo } from './channel-dialogs.js';
import { alertThrowable } from './channel-transfer-error.js';
import { confirmDialog } from '@oie/web-ui';
import * as store from '../core/store.js';
import { InvalidImportedChannelError, saveChannelModel } from '../core/channel-save.js';
import { navigate } from '../core/router.js';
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

export const confirmLibraryOverwrite = () => optionYesNo('Select an Option',
    'One or more code templates or libraries have been modified since you last refreshed.\nDo you want to overwrite the changes?');

export async function confirmChannelOverwrite(lastUserId?: string | number): Promise<boolean> {
    const assertSession = captureEngineSession();
    const user = lastUserId != null && String(lastUserId) !== '0' ? await users.get(String(lastUserId)) : null;
    assertSession();
    return optionYesNo('Select an Option',
        `Another user (${user?.username || 'unknown'}) has made changes to this channel since you started editing and\n`
        + 'your changes will overwrite theirs. Are you sure you want to save your changes?');
}

export async function persistChannelModel(channel: any, assertCanSave?: () => void): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await saveChannelModel(channel, {
        userId: store.getState('user')?.id,
        skipUnchanged: true,
        assertCanSave,
        confirmCreationRetry: () => confirmDialog('Creation Outcome Unknown',
            `The previous create request for ${describeTargets('channel', [channel])} did not return a result and the channel is not visible yet. The engine may still be processing it. Retry creation with the same channel ID?`,
            { danger: true, okLabel: 'Retry Creation' }),
        confirmConflict: confirmChannelOverwrite
    }).catch((error: unknown) => {
        assertSession();
        if (!(error instanceof InvalidImportedChannelError) || store.getState('editingChannel') !== channel) throw error;
        // Close the editor after the notice and after the in-flight save releases its navigation lock.
        void alertThrowable(error).then(() => {
            try { assertSession(); } catch { return; }
            if (store.getState('editingChannel') !== channel) return;
            store.setState('editingChannel', null);
            store.setState('editingChannelDirty', false);
            store.setState('editingChannelNew', false);
            store.setState('navGuard', null);
            navigate('/channels');
        });
        return false;
    });
    assertSession();
    if (saved) store.setState('editingChannelNew', false);
    return saved;
}

/** Classic/subeditor saves also finish shared writes carried from the wizard. */
export async function persistChannelEdits(channel: any, assertCanSave?: () => void): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    assertCanSave?.();
    const saved = await persistChannelModel(channel, assertCanSave);
    assertSession();
    if (!saved) return false;
    assertCanSave?.();
    const pending = channelDependencyState(channel);
    const version = channel['@version'] || store.getState('serverVersion');
    const librariesSaved = await persistLibraryAssociations(channel, pending.libraries, version, confirmLibraryOverwrite);
    assertSession();
    if (!librariesSaved) return false;
    await persistChannelDependencies(pending.dependencies);
    assertSession();
    return true;
}
