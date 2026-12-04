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
    options: { expectedGroup?: ChannelGroup; expectedGroups?: ChannelGroup[]; guardedRetry?: boolean; confirmOverwrite?: () => Promise<boolean> } = {}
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
        if (expected.some(target => target.id && (options.guardedRetry || !removedIds.includes(target.id)) && !groups.some(group => group.id === target.id))) {
            throw new Error('This group was removed. Refresh the channel list before saving.');
        }
        return groups;
    };
    const confirm = async () => {
        if (!options.confirmOverwrite) throw new Error('Groups were not saved. Refresh and review the current groups before retrying; another administrator may have changed them.');
        return options.confirmOverwrite();
    };
    let current = await read();
    const save = async (override: boolean) => {
        assertSession();
        const result = await api.channelGroups.bulkUpdate(change(structuredClone(current)), removedIds, override);
        assertSession();
        if (result === true || result === 'true') return true;
        if (result === false || result === 'false') return false;
        throw new GroupSaveRejectedError();
    };
    const changed = expected.some(target => {
        const latest = current.find(group => group.id === target.id);
        return latest && latest.revision !== target.revision;
    });
    if (!changed) {
        if (await save(false)) return true;
        if (options.guardedRetry) current = await read();
    }
    if (!await confirm()) return false;
    const reviewed = current;
    current = await read();
    // Import reapplies the reviewed identities to current revisions. Sending
    // override here would delete any group created between the read and write.
    if (options.guardedRetry && expected.some(target =>
        reviewed.find(group => group.id === target.id)?.revision !== current.find(group => group.id === target.id)?.revision)) {
        throw new GroupSaveRejectedError();
    }
    if (!await save(!onlyRemoving && !options.guardedRetry)) throw new GroupSaveRejectedError();
    return true;
}
