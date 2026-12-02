import { describeTargets } from './action-targets.js';
import { useLayoutEffect, useRef } from 'react';
import { confirmDialog, modal, h } from '@oie/web-ui';
import { platform } from '@oie/web-shell';
import * as store from '../core/store.js';
import { currentPath } from '../core/router.js';
import { saveChannelModel } from '../core/channel-save.js';
import { captureEngineSession } from '../core/engine-fetch.js';
import { channelDependencyState, persistLibraryAssociations, persistChannelDependencies } from '../core/channel-dependencies.js';

/** UI continuations must stop quietly when their initiating session has ended. */
export function channelSessionActive(channel?: object, signal?: AbortSignal): () => boolean {
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); }
    catch { return () => false; }
    return () => {
        try {
            assertSession();
            return !signal?.aborted && (!channel || store.getState('editingChannel') === channel);
        }
        catch { return false; }
    };
}

/* Leaving the editor with unsaved changes asks Save / Don't Save / Cancel
   (classic behavior). Every dismissal path (Esc/backdrop/X) resolves 'cancel'
   and blocks navigation. Users whose role can't save (channelEdit/doSaveChannel
   denied) must not be offered a Save that the server would reject — they get an
   OK-only notice instead. */
export function confirmLeaveChannel(channel: { name?: string }, signal?: AbortSignal): Promise<'save' | 'discard' | 'cancel'> {
    return new Promise(resolve => {
        if (!platform.checkTask('channelEdit', 'doSaveChannel')) {
            modal({
                signal,
                title: 'Unsaved Changes',
                body: h('div', `You don't have permission to save changes to "${channel.name || 'this channel'}". Your changes will be discarded.`),
                onClose: () => resolve('cancel'),
                buttons: [{ label: 'OK', primary: true, onClick: () => { resolve('discard'); } }]
            });
            return;
        }
        modal({
            signal,
            title: 'Unsaved Changes',
            body: h('div', `Would you like to save the changes made to "${channel.name || 'this channel'}"?`),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Cancel', onClick: () => { resolve('cancel'); } },
                { label: "Don't Save", danger: true, onClick: () => { resolve('discard'); } },
                { label: 'Save Changes', primary: true, onClick: () => { resolve('save'); } }
            ]
        });
    });
}

/** Tie deployment dialogs and their continuations to the initiating editor. */
export function useChannelEditorOperation(channel: object) {
    const lifetime = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        return () => controller.abort();
    }, []);
    return () => {
        const signal = lifetime.current?.signal;
        const path = currentPath();
        const sessionActive = channelSessionActive();
        const isCurrent = () => !!signal && !signal.aborted && store.getState('editingChannel') === channel
            && currentPath() === path && sessionActive();
        return { signal, isCurrent };
    };
}

export const confirmLibraryOverwrite = () => confirmDialog('Code Template Libraries Modified',
    'One or more code templates or libraries have been modified since you last refreshed. Do you want to overwrite the changes?',
    { danger: true, okLabel: 'Overwrite' });

export const confirmChannelOverwrite = (channel: { id?: string; name?: string }) => confirmDialog('Channel Modified',
    `The saved ${describeTargets('channel', [channel])} has changed, or its edit timestamp could not be verified. Overwrite it with your changes?`,
    { danger: true, okLabel: 'Overwrite' });

export async function persistChannelModel(channel: any): Promise<boolean> {
    const assertSession = captureEngineSession();
    assertSession();
    const saved = await saveChannelModel(channel, {
        userId: store.getState('user')?.id,
        skipUnchanged: true,
        confirmCreationRetry: () => confirmDialog('Creation Outcome Unknown',
            `The previous create request for ${describeTargets('channel', [channel])} did not return a result and the channel is not visible yet. The engine may still be processing it. Retry creation with the same channel ID?`,
            { danger: true, okLabel: 'Retry Creation' }),
        confirmConflict: () => confirmChannelOverwrite(channel)
    });
    assertSession();
    if (saved) store.setState('editingChannelNew', false);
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
