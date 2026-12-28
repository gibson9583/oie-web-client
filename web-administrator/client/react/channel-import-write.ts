import api from '@oie/web-api';
import { getState } from '../core/store.js';
import { updateChannelWithConflict } from '../core/channel-save.js';
import { confirmChannelOverwrite } from './channel-persistence.js';

/** Web imports omit startEdit for both XML and JSON so the engine uses server time.
 * Swing sends the client's current time as startEdit on overwrite.
 * Resubmit only the resolved channel body if the save guard allows it. */
export function writeImportedChannel(channel: { id: string; name?: string }, assertSession: () => void, xml?: string) {
    return updateChannelWithConflict(channel.id, override => xml === undefined
        ? api.channels.update(channel.id, channel, override)
        : api.putXml(`/channels/${encodeURIComponent(channel.id)}`, xml, { override }),
    { userId: getState('user')?.id, confirmConflict: () => confirmChannelOverwrite(channel), assertSession });
}
