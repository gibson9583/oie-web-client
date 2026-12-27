import { CASES, makeChannel } from './connector-fixtures.js';

export type Model = Record<string, any>;
export const existingGroups = () => [{ id: 'g-1', name: 'Demo Group', revision: 7, channels: { channel: [{ id: 'c-started' }] } }];
export const template = (id: string) => ({ id, name: id, revision: 3, properties: { '@class': 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties', type: 'FUNCTION', code: 'original code' } });
export const library = (id: string, templates: Model[] = []) => ({ id, name: id, revision: 4, includeNewChannels: false, enabledChannelIds: '', disabledChannelIds: '', codeTemplates: { codeTemplate: templates } });
export const importedLibrary = `<codeTemplateLibrary version="4.6.0"><id>lib</id><name>lib</name><revision>0</revision><includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/><codeTemplates><codeTemplate version="4.6.0"><id>tpl</id><name>tpl</name><revision>0</revision><properties class="com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties" version="4.6.0"><type>FUNCTION</type><code>imported code</code></properties></codeTemplate></codeTemplates></codeTemplateLibrary>`;
export const channelXml = (id: string, name: string, libraries = '') => `<channel version="4.6.0"><id>${id}</id><name>${name}</name><revision>1</revision>${libraries ? `<exportData><codeTemplateLibraries>${libraries}</codeTemplateLibraries></exportData>` : ''}</channel>`;
export const groupXml = (id: string, name: string, channels = '<channel><id>c-stopped</id></channel>') => `<channelGroup version="4.6.0"><id>${id}</id><name>${name}</name><revision>1</revision><channels>${channels}</channels></channelGroup>`;

export type ChannelWrite = { override: string | null; startEdit: string | null; body: string | null };
export function channelWrite(request: { url(): string; postData(): BodyInit | null }): ChannelWrite {
    const params = new URL(request.url()).searchParams;
    return { override: params.get('override'), startEdit: params.get('startEdit'), body: request.postData() as string | null };
}

export const latestChannel = (userId?: number | string) => ({ channel: { id: 'c-started', name: 'Demo Started', revision: 8,
    exportData: { metadata: { userId, lastModified: { time: 1_900_000_000_000, timezone: 'UTC' } } } } });

export const legacyChannel = '<channel version="3.4.2"><id>legacy-backup</id><name>Legacy backup</name><revision>0</revision>'
    + '<enabled>false</enabled><properties/><sourceConnector version="3.4.2">'
    + '<properties class="com.mirth.connect.connectors.vm.VmReceiverProperties" version="3.4.2"/>'
    + '<transportName>Channel Reader</transportName><transformer version="3.4.2"><steps/></transformer>'
    + '</sourceConnector><destinationConnectors/></channel>';

export function missingJmsDraft() {
    const jms = CASES.find(connector => connector.name === 'JMS Sender')!;
    const id = 'missing-jms';
    const name = 'Missing JMS';
    const channel = makeChannel(id, { destination: { transportName: jms.name, properties: jms.properties() } });
    channel.name = name;
    const placeholder = (revision = 1) => `<channel version="4.6.0"><id>${id}</id><name>${name}</name>`
        + `<revision>${revision}</revision><nextMetaDataId>1</nextMetaDataId>`
        + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
        + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/>'
        + '<exportData><metadata><enabled>false</enabled></metadata></exportData></channel>';
    return { channel, jms, placeholder };
}

export function invalidChannelSummary(body: string, revision: number): string {
    const original = body.replace(/<revision>\d+<\/revision>/, `<revision>${revision}</revision>`);
    return '<list><channelSummary><channelId>missing-jms</channelId><channelStatus>'
        + original + '</channelStatus></channelSummary></list>';
}

export const invalidLifecycleScript = 'var invalid = ;';
