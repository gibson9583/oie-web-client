import { makeChannel } from './connector-fixtures.js';

export const retainedDraftFixtures = {
    'GET /channels/retained': { channel: { ...makeChannel('retained'), name: 'Saved channel' } },
    'GET /alerts/retained': { alertModel: {
        '@version': '4.6.0', id: 'retained', name: 'Saved alert', enabled: true,
        trigger: {
            '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] },
            alertChannels: { newChannelSource: false, newChannelDestination: false, enabledChannels: null, disabledChannels: null, partialChannels: null },
        },
        actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null,
    } },
};
