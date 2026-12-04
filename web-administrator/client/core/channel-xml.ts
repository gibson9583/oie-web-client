import { parseMessageDocument, readXStreamElement } from './message-xml.js';
import type { ChannelGroup, WireChannel } from './wire-types.js';

// XStream leaves have no JSON type. Only fields declared as Java booleans or
// numbers in the engine models are converted. In particular, ports, scripts,
// retry expressions and unknown extension settings can contain arbitrary text.
function fieldsByModel(fields: Record<string, string>) {
    return new Map(Object.entries(fields).map(([model, names]) => [model, new Set(names.split(' '))]));
}

const primitiveFields = fieldsByModel({
    channel: 'revision nextMetaDataId',
    channelGroup: 'revision',
    iteratorRuleProperties: 'intersectIterations breakEarly',
    connector: 'metaDataId enabled waitForPrevious',
    channelProperties: 'clearGlobalChannelMap encryptData encryptAttachments encryptCustomMetaData storeAttachments' +
        ' removeContentOnCompletion removeOnlyFilteredOnCompletion removeAttachmentsOnCompletion',
    metadata: 'enabled userId',
    pruningSettings: 'pruneMetaDataDays pruneContentDays archiveEnabled pruneErroredMessages',
    lastModified: 'time',
    backgroundColor: 'red green blue alpha',
    codeTemplate: 'revision',
    codeTemplateLibrary: 'revision includeNewChannels',
    sourceConnectorProperties: 'respondAfterProcessing processBatch firstResponse processingThreads queueBufferSize',
    destinationConnectorProperties: 'queueEnabled sendFirst retryIntervalMillis regenerateTemplate retryCount rotate' +
        ' includeFilterTransformer threadCount validateResponse queueBufferSize reattachAttachments',
    pollConnectorProperties: 'pollOnStart pollingFrequency pollingHour pollingMinute',
    pollConnectorPropertiesAdvanced: 'weekly dayOfMonth allDay startingHour startingMinute endingHour endingMinute',
    'com.mirth.connect.connectors.dimse.DICOMDispatcherProperties':
        'pdv1 stgcmt tcpDelay ts1 uidnegrsp noClientAuth nossl2',
    'com.mirth.connect.connectors.dimse.DICOMReceiverProperties':
        'pdv1 bigEndian defts nativeData tcpDelay noClientAuth nossl2',
    'com.mirth.connect.connectors.doc.DocumentDispatcherProperties':
        'encrypt',
    'com.mirth.connect.connectors.file.FileDispatcherProperties':
        'anonymous keepConnectionOpen secure passive validateConnection outputAppend errorOnExists temporary' +
        ' binary',
    'com.mirth.connect.connectors.file.FileReceiverProperties':
        'regex directoryRecursion ignoreDot anonymous secure passive validateConnection checkFileAge' +
        ' ignoreFileSizeMaximum binary',
    'com.mirth.connect.connectors.file.S3SchemeProperties':
        'useDefaultCredentialProviderChain useTemporaryCredentials duration',
    'com.mirth.connect.connectors.file.SftpSchemeProperties':
        'passwordAuth keyAuth',
    'com.mirth.connect.connectors.http.HttpDispatcherProperties':
        'useProxyServer overrideLocalBinding useHeadersVariable useParametersVariable responseXmlBody' +
        ' responseParseMultipart responseIncludeMetadata responseBinaryMimeTypesRegex multipart' +
        ' useAuthentication usePreemptiveAuthentication dataTypeBinary',
    'com.mirth.connect.connectors.http.HttpReceiverProperties':
        'xmlBody parseMultipart includeMetadata binaryMimeTypesRegex responseDataTypeBinary' +
        ' useResponseHeadersVariable',
    'com.mirth.connect.connectors.jdbc.DatabaseDispatcherProperties':
        'useScript',
    'com.mirth.connect.connectors.jdbc.DatabaseReceiverProperties':
        'useScript aggregateResults cacheResults keepConnectionOpen updateMode',
    'com.mirth.connect.connectors.jms.JmsDispatcherProperties':
        'useJndi topic',
    'com.mirth.connect.connectors.jms.JmsReceiverProperties':
        'useJndi topic durableTopic',
    'com.mirth.connect.connectors.smtp.SmtpDispatcherProperties':
        'overrideLocalBinding authentication isUseHeadersVariable html isUseAttachmentsVariable',
    'com.mirth.connect.connectors.tcp.TcpDispatcherProperties':
        'serverMode overrideLocalBinding keepConnectionOpen checkRemoteHost ignoreResponse' +
        ' queueOnResponseTimeout dataTypeBinary',
    'com.mirth.connect.connectors.tcp.TcpReceiverProperties':
        'serverMode overrideLocalBinding keepConnectionOpen dataTypeBinary respondOnNewConnection',
    'com.mirth.connect.connectors.ws.WebServiceDispatcherProperties':
        'useAuthentication oneWay isUseHeadersVariable useMtom isUseAttachmentsVariable',
    'com.mirth.connect.plugins.datatypes.delimited.DelimitedBatchProperties':
        'batchSkipRecords batchMessageDelimiterIncluded',
    'com.mirth.connect.plugins.datatypes.delimited.DelimitedDeserializationProperties':
        'escapeWithDoubleQuote',
    'com.mirth.connect.plugins.datatypes.delimited.DelimitedSerializationProperties':
        'escapeWithDoubleQuote numberedRows ignoreCR',
    'com.mirth.connect.plugins.datatypes.edi.EDISerializationProperties':
        'inferX12Delimiters',
    'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2DeserializationProperties':
        'useStrictParser useStrictValidation',
    'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2ResponseGenerationProperties':
        'msh15ACKAccept',
    'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2ResponseValidationProperties':
        'validateMessageControlId',
    'com.mirth.connect.plugins.datatypes.hl7v2.HL7v2SerializationProperties':
        'handleRepetitions handleSubcomponents useStrictParser useStrictValidation stripNamespaces' +
        ' convertLineBreaks',
    'com.mirth.connect.plugins.datatypes.hl7v3.HL7V3SerializationProperties':
        'stripNamespaces',
    'com.mirth.connect.plugins.datatypes.ncpdp.NCPDPDeserializationProperties':
        'useStrictValidation',
    'com.mirth.connect.plugins.datatypes.xml.XMLBatchProperties':
        'level',
    'com.mirth.connect.plugins.datatypes.xml.XMLSerializationProperties':
        'stripNamespaces',
    'com.mirth.connect.plugins.httpauth.basic.BasicHttpAuthProperties':
        'isUseCredentialsVariable',
    'com.mirth.connect.plugins.httpauth.digest.DigestHttpAuthProperties':
        'isUseCredentialsVariable',
    'com.mirth.connect.plugins.mllpmode.MLLPModeProperties':
        'useMLLPv2',
    'com.mirth.connect.plugins.xsltstep.XsltStep':
        'useCustomFactory'
});

// Match the existing wire model for empty engine collections. An empty
// String stays '', and XStream attributes on a collection remain an object.
const collectionFields = fieldsByModel({
    channel: 'destinationConnectors',
    channelGroup: 'channels',
    iteratorRuleProperties: 'prefixSubstitutions children',
    iteratorStepProperties: 'prefixSubstitutions children',
    channelProperties: 'metaDataColumns resourceIds',
    exportData: 'codeTemplateLibraries dependentIds dependencyIds channelTags',
    channelTag: 'channelIds',
    codeTemplateLibrary: 'enabledChannelIds disabledChannelIds codeTemplates',
    filter: 'elements',
    transformer: 'elements',
    attachmentProperties: 'properties',
    sourceConnectorProperties: 'resourceIds',
    destinationConnectorProperties: 'resourceIds pluginProperties',
    pollConnectorProperties: 'cronJobs',
    pollConnectorPropertiesAdvanced: 'inactiveDays',
    'com.mirth.connect.connectors.file.FTPSchemeProperties': 'initialCommands',
    'com.mirth.connect.connectors.file.S3SchemeProperties': 'customHeaders',
    'com.mirth.connect.connectors.file.SftpSchemeProperties': 'configurationSettings',
    'com.mirth.connect.connectors.http.HttpDispatcherProperties': 'headers parameters',
    'com.mirth.connect.connectors.http.HttpReceiverProperties': 'responseHeaders staticResources',
    'com.mirth.connect.connectors.jdbc.DatabaseDispatcherProperties': 'parameters',
    'com.mirth.connect.connectors.jms.JmsReceiverProperties': 'connectionProperties',
    'com.mirth.connect.connectors.jms.JmsDispatcherProperties': 'connectionProperties',
    'com.mirth.connect.connectors.smtp.SmtpDispatcherProperties': 'headers attachments',
    'com.mirth.connect.connectors.tcp.TcpReceiverProperties': 'responseConnectorPluginProperties',
    'com.mirth.connect.connectors.vm.VmDispatcherProperties': 'mapVariables',
    'com.mirth.connect.connectors.ws.WebServiceDispatcherProperties': 'headers attachmentNames attachmentContents attachmentTypes',
    'com.mirth.connect.plugins.datatypes.delimited.DelimitedDeserializationProperties': 'columnWidths',
    'com.mirth.connect.plugins.datatypes.delimited.DelimitedSerializationProperties': 'columnWidths columnNames',
    'com.mirth.connect.plugins.destinationsetfilter.DestinationSetFilterStep': 'metaDataIds values',
    'com.mirth.connect.plugins.httpauth.basic.BasicHttpAuthProperties': 'credentials',
    'com.mirth.connect.plugins.httpauth.custom.CustomHttpAuthProperties': 'properties',
    'com.mirth.connect.plugins.httpauth.digest.DigestHttpAuthProperties': 'algorithms qopModes credentials',
    'com.mirth.connect.plugins.httpauth.oauth2.OAuth2HttpAuthProperties': 'connectorPluginProperties',
    'com.mirth.connect.plugins.mapper.MapperStep': 'replacements',
    'com.mirth.connect.plugins.messagebuilder.MessageBuilderStep': 'replacements',
    'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule': 'values'
});

// Concrete extension classes appear as either an XStream class attribute or
// an element name. The non-polymorphic engine models use field names instead.
const modelByPath = new Map(Object.entries({
    'com.mirth.connect.model.IteratorRule/properties': 'iteratorRuleProperties',
    'com.mirth.connect.model.IteratorStep/properties': 'iteratorStepProperties',
    'channelGroup/lastModified': 'lastModified',
    'channel/sourceConnector': 'connector',
    'channel/exportData': 'exportData',
    'channelTags/channelTag': 'channelTag',
    'properties/attachmentProperties': 'attachmentProperties',
    'sourceConnector/filter': 'filter',
    'connector/filter': 'filter',
    'sourceConnector/transformer': 'transformer',
    'connector/transformer': 'transformer',
    'connector/responseTransformer': 'transformer',
    'destinationConnectors/connector': 'connector',
    'channel/properties': 'channelProperties',
    'exportData/metadata': 'metadata',
    'metadata/pruningSettings': 'pruningSettings',
    'metadata/lastModified': 'lastModified',
    'codeTemplate/lastModified': 'lastModified',
    'codeTemplateLibrary/lastModified': 'lastModified',
    'channelTag/backgroundColor': 'backgroundColor',
    'codeTemplates/codeTemplate': 'codeTemplate',
    'codeTemplateLibraries/codeTemplateLibrary': 'codeTemplateLibrary',
    'properties/sourceConnectorProperties': 'sourceConnectorProperties',
    'properties/destinationConnectorProperties': 'destinationConnectorProperties',
    'properties/pollConnectorProperties': 'pollConnectorProperties',
    'pollConnectorProperties/pollConnectorPropertiesAdvanced': 'pollConnectorPropertiesAdvanced'
}));

// The native DOM reader and the worker's streaming reader share the same
// Java field types. Only the element's class and its ancestry are needed.
export interface ChannelXmlElement {
    tagName: string;
    parentElement: ChannelXmlElement | null;
    getAttribute(name: string): string | null;
}

function modelOf(node: ChannelXmlElement): string {
    const owner = node.parentElement?.tagName;
    if ((!owner || owner === 'list') && ['channel', 'channelGroup', 'codeTemplate', 'codeTemplateLibrary'].includes(node.tagName)) return node.tagName;
    return node.getAttribute('class') ?? modelByPath.get(owner + '/' + node.tagName)
        ?? (node.tagName.includes('.') ? node.tagName : '');
}

const numberItems = new Set(['byte', 'short', 'int', 'long', 'float', 'double']);
const collectionTypes = new Set(['list', 'array-list', 'linked-list', 'set', 'hash-set', 'linked-hash-set', 'sorted-set']);

export function channelScalar(node: ChannelXmlElement, text: string): string | number | boolean | null {
    const tag = node.tagName;
    const parent = node.parentElement;
    if (!parent) return text;
    const model = modelOf(parent);
    const container = parent.parentElement;
    if (!text && collectionFields.get(model)?.has(tag)) return null;
    // All connector property classes inherit this Java Set, including extensions.
    if (!text && tag === 'pluginProperties' && parent.tagName === 'properties'
        && (container?.tagName === 'connector' || container?.tagName === 'sourceConnector')) return null;
    const primitive = primitiveFields.get(model)?.has(tag)
        || (tag === 'enabled' && (container?.tagName === 'elements' || container?.tagName === 'children'));
    if (!primitive) {
        if (tag !== 'boolean' && tag !== 'null' && !numberItems.has(tag)) return text;
        const type = parent.getAttribute('class') ?? parent.tagName;
        const collection = parent.tagName === 'entry' || collectionTypes.has(type) || type.endsWith('-array')
            || (container && collectionFields.get(modelOf(container))?.has(parent.tagName));
        if (!collection) return text;
        if (tag === 'null') return null;
    }
    if (text === 'true' || text === 'false') return text === 'true';
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) {
        const value = Number(text);
        if (Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) return value;
    }
    return text;
}

export function channelTagElements(container: Element): Element[] {
    const tags = Array.from(container.children);
    const seen = new Set<string>();
    for (const tag of tags) {
        const id = tag.querySelector(':scope > id')?.textContent;
        const name = tag.querySelector(':scope > name')?.textContent;
        if (tag.tagName !== 'channelTag' || !id || !name || seen.has(id)) throw new Error('Engine returned invalid channel tag XML');
        seen.add(id);
    }
    return tags;
}

function channelRoot(xml: string): Element {
    try {
        return parseMessageDocument(xml).documentElement;
    } catch {
        throw new Error('Engine returned invalid channel XML.');
    }
}

function readChannel(node: Element): WireChannel {
    if (node.tagName !== 'channel' || !node.children.length) throw new Error('Engine returned invalid channel XML.');
    return readXStreamElement(node, channelScalar) as WireChannel;
}

export function parseChannelXml(xml: string): WireChannel {
    const root = channelRoot(xml);
    const channel = readChannel(root);
    const tags = root.querySelector(':scope > exportData > channelTags');
    if (tags) channelTagElements(tags);
    return channel;
}

const responseName = (name: string, parent: string) =>
    name === 'responseVariable' && parent === 'sourceConnectorProperties'
    || name === 'variable' && parent === 'com.mirth.connect.plugins.mapper.MapperStep';

const hasResponseName = (value: unknown, test: (key: unknown) => boolean, parent = ''): boolean => Array.isArray(value)
    ? value.some(item => hasResponseName(item, test, parent))
    : !!value && typeof value === 'object' && Object.entries(value).some(([key, child]) =>
        responseName(key, parent) && test(child) || hasResponseName(child, test, key));

/** Response names must be reloadable even when the channel is written as native XML. */
export function assertReloadableChannelResponseNames(channel: unknown): void {
    if (hasResponseName(channel, value => typeof value === 'string' && /[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value))) {
        throw new Error('This response name contains a character the engine cannot reload. Choose a different response name.');
    }
}

export function parseChannelListXml(xml: string): WireChannel[] {
    const root = channelRoot(xml);
    if (root.tagName !== 'list' || Array.from(root.childNodes).some(node =>
        (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.trim())) {
        throw new Error('Engine returned invalid channel list XML.');
    }
    return Array.from(root.children, readChannel);
}

/** Group backups and live inventories use the same XStream document. Validate
    every member before it can be used in a whole-inventory update. */
export function readChannelGroupDocument(xml: string): { doc: XMLDocument; groups: Element[] } {
    const doc = parseMessageDocument(xml);
    const root = doc.documentElement;
    const groups = root.tagName === 'channelGroup' ? [root] : Array.from(root.children);
    if ((root.tagName !== 'channelGroup' && root.tagName !== 'list')
        || (root.tagName === 'list' && Array.from(root.childNodes).some(node =>
            (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.trim()))
        || groups.some(group => group.tagName !== 'channelGroup' || !group.querySelector(':scope > id')?.textContent)) {
        throw new Error('Engine returned invalid channel group XML.');
    }
    return { doc, groups };
}

export function parseChannelGroupListXml(xml: string): ChannelGroup[] {
    return readChannelGroupDocument(xml).groups.map(group => readXStreamElement(group, channelScalar) as ChannelGroup);
}
