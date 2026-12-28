import { fixtureXml } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import { DEFAULT_FIXTURES } from './fixtures.js';

export const surfaces = [
    { name: 'alert list', path: '/alerts', select: 'Error Alert', task: 'Export Alert' },
    { name: 'all alerts', path: '/alerts', task: 'Export All Alerts' },
    { name: 'classic alert', path: '/alerts/al-1/edit', task: 'Export Alert' },
    { name: 'guided alert', path: '/alerts/al-1/guided', task: 'Export Alert' },
    { name: 'code template', path: '/code-templates', select: 'Trim Whitespace', task: 'Export Code Template' },
    { name: 'library', path: '/code-templates', select: 'Demo Library', task: 'Export Library' },
    { name: 'all libraries', path: '/code-templates', select: 'Demo Library', task: 'Export All Libraries', menu: true },
    { name: 'channel list', path: '/channels', select: 'Demo Started', task: 'Export Channel' },
    { name: 'all channels', path: '/channels', select: 'Demo Started', task: 'Export All Channels', menu: true },
    { name: 'group', path: '/channels', select: '[Demo Group]', task: 'Export Group' },
    { name: 'all groups', path: '/channels', select: '[Demo Group]', task: 'Export All Groups' },
    { name: 'channel editor XML', path: '/channels/c-started/edit', task: 'Export Channel' },
    { name: 'connector JSON', path: '/channels/c-started/edit', task: 'Export Connector', json: 'connector', destination: true },
    { name: 'transformer JSON', path: '/channels/c-started/transformer/0', task: 'Export Transformer', json: 'elements' },
];

export function exportFixtures(onXmlRead: () => void) {
    const channel = makeChannel('c-started');
    channel.name = 'Demo Started';
    const alert = { '@version': '4.6.0', id: 'al-1', name: 'Error Alert', enabled: true,
        trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] }, alertChannels: { newChannelSource: false, newChannelDestination: false } },
        actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null };
    const group = { id: 'g-1', name: 'Demo Group', revision: 1, channels: { channel: [{ id: 'c-started' }] } };
    const xml = (request: any, value: string, otherwise: any) => {
        if (!request.headers().accept?.includes('application/xml')) return otherwise;
        onXmlRead();
        return value;
    };
    return {
        'GET /session-expiry-probe': { __status: 401 },
        'GET /alerts/al-1': (request: any) => xml(request, '<alertModel><id>al-1</id><name>Error Alert</name></alertModel>', { alertModel: alert }),
        'GET /alerts/al-2': (request: any) => xml(request, '<alertModel><id>al-2</id></alertModel>', { alertModel: { ...alert, id: 'al-2' } }),
        'GET /channels/c-started': (request: any) => xml(request, fixtureXml('channel', channel), { channel }),
        'GET /channels': (request: any) => xml(request, '<list><channel><id>c-started</id><name>Demo Started</name></channel><channel><id>c-stopped</id><name>Demo Stopped</name></channel></list>', DEFAULT_FIXTURES['GET /channels']),
        'GET /channelgroups': (request: any) => xml(request, '<list><channelGroup><id>g-1</id><name>Demo Group</name><channels><channel><id>c-started</id></channel></channels></channelGroup></list>', { list: { channelGroup: [group] } }),
        'GET /codeTemplateLibraries': (request: any) => xml(request, '<list><codeTemplateLibrary><id>lib-1</id></codeTemplateLibrary></list>', DEFAULT_FIXTURES['GET /codeTemplateLibraries']),
        'GET /codeTemplateLibraries/lib-1': (request: any) => xml(request, '<codeTemplateLibrary><id>lib-1</id></codeTemplateLibrary>', {}),
        'GET /codeTemplates/tpl-1': (request: any) => xml(request, '<codeTemplate><id>tpl-1</id></codeTemplate>', {}),
    };
}
