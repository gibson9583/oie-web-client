import { makeChannel } from './connector-fixtures.js';

const alert = {
    '@version': '4.6.0', id: 'handoff', name: 'Original', enabled: true,
    trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] },
        alertChannels: { newChannelSource: false, newChannelDestination: false, enabledChannels: null, disabledChannels: null, partialChannels: null } },
    actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null
};

export const handoff = {
    'GET /channels/handoff': { channel: makeChannel('handoff') },
    'GET /alerts/handoff': { alertModel: alert },
};
