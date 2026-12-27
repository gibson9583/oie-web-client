import { SAMPLE_CHANNELS, SAMPLE_STATUSES } from './fixtures.js';

export const channelList = (channels = SAMPLE_CHANNELS) => ({ list: { channel: channels } });
export const GROUPS = { list: { channelGroup: [{
    '@version': '4.6.0', id: 'g-cache', name: 'Cached group', revision: 1,
    channels: { channel: [{ id: 'c-started' }] },
}] } };
export const TAGS = { set: { channelTag: [{
    id: 'tag-cache', name: 'Cached tag', channelIds: { string: ['c-started'] },
    backgroundColor: { red: 100, green: 150, blue: 200, alpha: 255 },
}] } };
export const STATUSES = { list: { dashboardStatus: SAMPLE_STATUSES.map(status => ({
    ...status, deployedRevisionDelta: status.channelId === 'c-started' ? 2 : 0,
})) } };
export const fixtures = {
    'GET /channels': channelList(),
    'GET /channelgroups': GROUPS,
    'GET /server/channelTags': TAGS,
    'GET /channels/statuses': STATUSES,
};
