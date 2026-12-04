import api from './api.js';
import { captureEngineSession } from './engine-fetch.js';
import type { ChannelGroup } from './wire-types.js';

export class GroupSaveRejectedError extends Error {
    constructor() { super('Unable to save channel groups.'); }
}

/** Swing's guarded save and explicit overwrite choice, applied to a fresh set.
 * Even an approved overwrite must preserve groups added while the prompt was open. */
export async function mutateChannelGroups(
    change: (groups: ChannelGroup[]) => ChannelGroup[], removedIds: string[] = [],
    options: { expectedGroup?: ChannelGroup; expectedGroups?: ChannelGroup[]; confirmOverwrite?: () => Promise<boolean> } = {}
): Promise<boolean> {
    const assertSession = captureEngineSession();
    const expected = options.expectedGroups ?? (options.expectedGroup ? [options.expectedGroup] : []);
    // The engine removes these groups by ID alone. After approval, a fresh
    // guarded request is sufficient and protects other groups added meanwhile.
    const onlyRemoving = expected.length > 0 && expected.every(group => group.id && removedIds.includes(group.id));
    const read = async () => {
        assertSession();
        const groups = await api.channelGroups.list();
        assertSession();
        if (expected.some(target => target.id && !removedIds.includes(target.id) && !groups.some(group => group.id === target.id))) {
            throw new Error('This group was removed. Refresh the channel list before saving.');
        }
        return groups;
    };
    const confirm = async () => {
        if (!options.confirmOverwrite) throw new Error('Groups were not saved. Refresh and review the current groups before retrying; another administrator may have changed them.');
        return options.confirmOverwrite();
    };
    let current = await read();
    let override = false;
    const changed = expected.some(target => {
        const latest = current.find(group => group.id === target.id);
        return latest && latest.revision !== target.revision;
    });
    if (changed) {
        if (!await confirm()) return false;
        override = true;
        current = await read();
    }
    let result = await api.channelGroups.bulkUpdate(change(structuredClone(current)), removedIds, override && !onlyRemoving);
    assertSession();
    if ((result === false || result === 'false') && !override) {
        if (!await confirm()) return false;
        result = await api.channelGroups.bulkUpdate(change(structuredClone(await read())), removedIds, !onlyRemoving);
        assertSession();
    }
    if (result !== true && result !== 'true') throw new GroupSaveRejectedError();
    return true;
}
