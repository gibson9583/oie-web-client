import { parseMessageDocument } from '../../core/message-xml.js';
import { defaultDestinationConnector, defaultSourceConnector, newChannel } from '../../core/oie.js';
import { referenceTargets, serializeXStreamNode, toXStreamXml } from '../../core/xstream-xml.js';
import { dataTypeDef } from '../../datatypes/index.js';
import { migrateChannelExportFields } from './channel-import.js';

type Model = Record<string, any>;
const child = (element: Element, tag: string) => [...element.children].find(node => node.tagName === tag);
const text = (element: Element, tag: string) => child(element, tag)?.textContent ?? '';
const properties = (node?: Element) => new Map([...node?.children ?? []].map(field => [field.getAttribute('name'), field.textContent ?? '']));
const xmlElement = (tag: string, value: unknown) => parseMessageDocument(toXStreamXml(tag, value, 'channel',
    { allowXStreamCharacterReferences: true })).documentElement;

// Filter.migrate3_5_0 and Transformer.migrate3_5_0 replaced the generic rules
// and steps with concrete plugin classes. Their shared 3.7 migration enables
// each old element. Keep sequence numbers as Java Strings (including leading zeros).
function migratedElement(element: Element, filter: boolean): Element {
    const type = text(element, 'type');
    const data = new Map([...child(element, 'data')!.children].map(entry =>
        [entry.children[0].textContent, entry.children[1]]));
    const value = (key: string) => data.get(key)!.textContent ?? '';
    const result: Model = { '@version': '3.7.0', name: text(element, 'name'), sequenceNumber: text(element, 'sequenceNumber'), enabled: true };
    if (filter) result.operator = text(element, 'operator');
    let className: string;
    if (filter && type === 'Rule Builder') {
        className = 'rulebuilder.RuleBuilderRule';
        result.field = value('Field');
        const conditions = ['NOT_EQUAL', 'EQUALS', 'EXISTS', 'NOT_EXIST', 'CONTAINS', 'NOT_CONTAIN'];
        const condition = value('Equals');
        result.condition = /^[0-5]$/.test(condition) ? conditions[Number(condition)] : 'EXISTS';
        result.values = { string: [...data.get('Values')!.children].map(node => node.textContent) };
    } else if (!filter && (type === 'Mapper' || type === 'Message Builder')) {
        className = type === 'Mapper' ? 'mapper.MapperStep' : 'messagebuilder.MessageBuilderStep';
        result[type === 'Mapper' ? 'variable' : 'messageSegment'] = value('Variable');
        result.mapping = value('Mapping');
        result.defaultValue = value('DefaultValue');
        result.replacements = { 'org.apache.commons.lang3.tuple.ImmutablePair': [...data.get('RegularExpressions')!.children].map(pair => ({
            left: { '@class': 'string', $: pair.children[0].textContent },
            right: { '@class': 'string', $: pair.children[1].textContent }
        })) };
        if (type === 'Mapper') {
            const scopes = new Map([['global', 'GLOBAL'], ['globalchannel', 'GLOBAL_CHANNEL'], ['response', 'RESPONSE'], ['connector', 'CONNECTOR']]);
            result.scope = scopes.get(value('isGlobal').toLowerCase()) ?? 'CHANNEL';
        }
    } else if (type === 'External Script') {
        className = filter ? 'scriptfilerule.ExternalScriptRule' : 'scriptfilestep.ExternalScriptStep';
        result.scriptPath = value('Variable');
    } else if (!filter && type === 'XSLT Step') {
        className = 'xsltstep.XsltStep';
        result.sourceXml = value('Source');
        result.resultVariable = value('Result');
        result.template = value('XsltTemplate');
        result.useCustomFactory = data.has('Factory');
        result.customFactory = data.get('Factory')?.textContent ?? '';
    } else {
        className = filter ? 'javascriptrule.JavaScriptRule' : 'javascriptstep.JavaScriptStep';
        result.script = data.get('Script')?.textContent ?? text(element, 'script');
    }
    return xmlElement('com.mirth.connect.plugins.' + className, result);
}

function migrateElements(channel: Element): boolean {
    const containers = [...channel.querySelectorAll(':scope > sourceConnector, :scope > destinationConnectors > connector')]
        .flatMap(connector => [...connector.children].filter(field => ['filter', 'transformer', 'responseTransformer'].includes(field.tagName)))
        .map(container => ({ container, old: child(container, container.tagName === 'filter' ? 'rules' : 'steps') }))
        .filter((entry): entry is { container: Element; old: Element } => !!entry.old);
    if (!containers.length) return true;
    // A relative reference into a collection whose field names change would no
    // longer point to the same object. Leave that graph to the native converter.
    const targets = referenceTargets(channel);
    if (containers.some(({ old }) => [...targets].some(([holder, owner]) => old.contains(holder) || old.contains(owner)))) return false;
    for (const { container, old } of containers) {
        const migrated = channel.ownerDocument.createElement('elements');
        for (const item of old.children) migrated.appendChild(migratedElement(item, container.tagName === 'filter'));
        old.replaceWith(migrated);
        container.setAttribute('version', '3.5.0');
    }
    return true;
}

const oldBoolean = (value?: string) => value === '1' || value?.toLowerCase() === 'true';

// ImportConverter3_0_0.migrateHL7v2Properties used older defaults than a
// newly created channel. Later migrations also kept the pre-3.2 ACK timestamp
// and control-ID behavior. Use the registered HL7 type's normal object shape.
function hl7Properties(defaults: () => Model, values: Map<string | null, string>) {
    const result = defaults();
    const serialization = result.serializationProperties;
    for (const key of ['handleRepetitions', 'handleSubcomponents', 'useStrictParser', 'useStrictValidation', 'stripNamespaces']) {
        serialization[key] = values.get(key) ?? (key === 'stripNamespaces');
    }
    serialization.convertLineBreaks = values.get('convertLFtoCR') ?? true;
    for (const key of ['useStrictParser', 'useStrictValidation']) result.deserializationProperties[key] = serialization[key];
    for (const key of ['successfulACKCode', 'successfulACKMessage', 'errorACKCode', 'errorACKMessage',
        'rejectedACKCode', 'rejectedACKMessage', 'msh15ACKAccept']) {
        if (values.has(key)) result.responseGenerationProperties[key] = values.get(key);
    }
    result.responseGenerationProperties.dateFormat = 'yyyyMMddHHmmss';
    result.responseValidationProperties.validateMessageControlId = false;
    return result;
}

/** The bundled VM connectors and HL7v2 data type have known 2.2 migrations.
 * Other 1.x/2.x combinations need their own native transport/data type
 * converters (including installed extensions). Preserve those XML drafts for
 * the engine instead of applying current connector defaults. */
function migrateVmChannel(channel: Element, version: string): Element | null {
    const source = child(channel, 'sourceConnector');
    const destinations = child(channel, 'destinationConnectors');
    const def = dataTypeDef('HL7V2');
    if (!/^2\.2\.\d+(?:\.\d+)*$/.test(text(channel, 'version')) || !source || !destinations || !def
        || channel.querySelector('[reference]') || text(source, 'transportName') !== 'Channel Reader'
        || [...destinations.children].some(node => node.tagName !== 'connector' || text(node, 'transportName') !== 'Channel Writer')) return null;
    const connectors = [source, ...destinations.children];
    if (connectors.some(connector => {
        const transformer = child(connector, 'transformer');
        return !child(connector, 'properties') || !transformer || !child(transformer, 'steps')
            || !child(connector, 'filter')?.querySelector(':scope > rules') || text(transformer, 'inboundProtocol') !== 'HL7V2' || text(transformer, 'outboundProtocol') !== 'HL7V2';
    })) return null;

    // ImportConverter applies these substitutions across the whole 2.2 export
    // (scripts and expressions as well as connector configuration).
    channel = parseMessageDocument(serializeXStreamNode(channel).replace(/com.webreach.mirth/g, 'com.mirth.connect')
        .replace(/localMap.put/g, 'channelMap.put').replace(/localMap.get/g, 'channelMap.get')).documentElement;
    const defaults = () => def.defaults(version);
    const options = properties(child(channel, 'properties'));
    const response = properties(child(child(channel, 'sourceConnector')!, 'properties')).get('responseValue') ?? 'None';
    let hasQueue = false;
    const nodes = [child(channel, 'sourceConnector')!, ...child(channel, 'destinationConnectors')!.children];
    const responseIndex = nodes.findIndex((node, index) => index > 0 && text(node, 'name') === response);

    for (const [index, connector] of nodes.entries()) {
        const original = child(connector, 'properties')!;
        const old = properties(original);
        const props = index ? defaultDestinationConnector(version).properties : defaultSourceConnector(version).properties;
        delete props.pluginProperties; // Absent in the native migrated model.
        if (index) {
            delete props.mapVariables;
            const destination = props.destinationConnectorProperties;
            delete destination.threadAssignmentVariable;
            destination.queueEnabled = !oldBoolean(old.get('synchronised'));
            hasQueue ||= destination.queueEnabled;
            const host = old.get('host') ?? 'none';
            props.channelId = host === 'sink' ? 'none' : host;
            props.channelTemplate = (old.get('template') ?? '${message.encodedData}')
                .replace(/(\$!?\{)MESSAGEATTACH\}/g, '$1message.encodedData}')
                .replace(/(\$!?\{)ORIGINALNAME\}/g, '$1originalFilename}');
        } else {
            props.sourceConnectorProperties.responseVariable = responseIndex > 0 ? 'd' + responseIndex : response;
        }
        original.replaceWith(xmlElement('properties', props));
        child(connector, 'version')?.remove();
        connector.setAttribute('version', version);
        connector.append(xmlElement('metaDataId', index), xmlElement('waitForPrevious', index ? options.get('synchronous') ?? 'true' : true));
        const transformer = child(connector, 'transformer')!;
        const inbound = properties(child(transformer, 'inboundProperties'));
        let outbound = properties(child(transformer, 'outboundProperties'));
        if (inbound.has('convertLFtoCR') && oldBoolean(outbound.get('convertLFtoCR') ?? 'true')) inbound.set('convertLFtoCR', 'true');
        if (!text(transformer, 'outboundTemplate')) outbound = inbound;
        for (const [direction, values] of [['inbound', inbound], ['outbound', outbound]] as const) {
            child(transformer, direction + 'Protocol')?.remove();
            child(transformer, direction + 'Properties')?.remove();
            transformer.append(xmlElement(direction + 'DataType', 'HL7V2'), xmlElement(direction + 'Properties', hl7Properties(defaults, values)));
        }
        if (index) connector.append(xmlElement('responseTransformer', {
            '@version': version, elements: null, inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
            inboundProperties: hl7Properties(defaults, new Map()), outboundProperties: hl7Properties(defaults, new Map())
        }));
    }
    const props = newChannel('', version).properties;
    const store = (options.get('store_messages') ?? 'true') === 'true';
    props.clearGlobalChannelMap = options.get('clearGlobalChannelMap') ?? true;
    props.encryptData = options.get('encryptData') ?? false;
    props.messageStorageMode = store ? 'DEVELOPMENT' : hasQueue ? 'PRODUCTION' : 'DISABLED';
    props.removeAttachmentsOnCompletion = oldBoolean(options.get('error_messages_only')) || (!store && hasQueue);
    props.removeOnlyFilteredOnCompletion = oldBoolean(options.get('dont_store_filtered'));
    props.removeContentOnCompletion = props.removeOnlyFilteredOnCompletion || props.removeAttachmentsOnCompletion;
    props.storeAttachments = false;
    props.initialState = (options.get('initialState') ?? 'started') === 'started' ? 'STARTED' : 'STOPPED';
    props.tags = { '@class': 'linked-hash-set' };
    props.archiveEnabled = true;
    const age = options.get('max_message_age');
    if (age?.trim() && age !== '-1') props.pruneMetaDataDays = age;
    child(channel, 'properties')!.replaceWith(xmlElement('properties', props));
    channel.append(xmlElement('nextMetaDataId', nodes.length));
    child(channel, 'version')!.remove();
    // Remaining top-level export fields use the existing Channel 3.0 migration.
    channel.setAttribute('version', '3.0.0');
    return channel;
}

function minor3(version: string | null) {
    const match = /^3\.(\d+)(?:\.|$)/.exec(version ?? '');
    return match ? Number(match[1]) : Infinity;
}

// Before 3.7 filter/transformer elements were unversioned. Their native
// migration enables every existing element, including nested iterator children.
function migrateEnabledElements(collection: Element) {
    for (const element of collection.children) {
        if (element.hasAttribute('reference') || element.tagName === 'null') continue;
        const version = element.getAttribute('version');
        if (!version || minor3(version) < 7) {
            if (!child(element, 'enabled')) element.append(xmlElement('enabled', true));
            element.setAttribute('version', '3.7.0');
        }
        const type = element.getAttribute('class') || element.tagName;
        if (type === 'com.mirth.connect.model.IteratorStep' || type === 'com.mirth.connect.model.IteratorRule') {
            const children = element.querySelector(':scope > properties > children');
            if (children) migrateEnabledElements(children);
        }
    }
}

// Stock channel-model migrations after 3.4 that change editable connector
// fields. Stamp only the objects whose migrations have been applied, preserving
// independent versions on nested plugin models.
function migrateConnectorFields(channel: Element) {
    for (const connector of channel.querySelectorAll(':scope > sourceConnector, :scope > destinationConnectors > connector')) {
        const props = child(connector, 'properties');
        const destination = props && child(props, 'destinationConnectorProperties');
        if (destination && minor3(destination.getAttribute('version')) < 5) {
            if (!child(destination, 'reattachAttachments')) destination.append(xmlElement('reattachAttachments', true));
            destination.setAttribute('version', '3.5.0');
        }
        const type = props?.getAttribute('class');
        if (props && (type === 'com.mirth.connect.connectors.file.FileDispatcherProperties'
            || type === 'com.mirth.connect.connectors.file.FileReceiverProperties')) {
            const minor = minor3(props.getAttribute('version'));
            if (minor < 7 && type.endsWith('FileDispatcherProperties')) {
                if (!child(props, 'keepConnectionOpen')) props.append(xmlElement('keepConnectionOpen', true));
                if (!child(props, 'maxIdleTime')) props.append(xmlElement('maxIdleTime', '0'));
            }
            if (minor < 9) {
                if (text(props, 'scheme').toLowerCase() === 'smb') {
                    const scheme = child(props, 'schemeProperties') ?? props.appendChild(xmlElement('schemeProperties', null));
                    scheme.setAttribute('class', 'com.mirth.connect.connectors.file.SmbSchemeProperties');
                    if (!child(scheme, 'smbMinVersion')) scheme.append(xmlElement('smbMinVersion', 'SMB1'));
                    if (!child(scheme, 'smbMaxVersion')) scheme.append(xmlElement('smbMaxVersion', 'SMB311'));
                }
                props.setAttribute('version', '3.9.0');
            }
        }
        for (const collection of connector.querySelectorAll(':scope > filter > elements, :scope > transformer > elements, :scope > responseTransformer > elements')) {
            migrateEnabledElements(collection);
        }
    }
}

export function prepareLegacyChannelDraft(source: Element, version: string, channelId: string): Element | null {
    // Before 3.4 the connector/data type migrations also reshape polling,
    // queues, resource sets and plugin-specific configuration.
    if (minor3(source.getAttribute('version')) < 4 || [...source.querySelectorAll('[version]')]
        .some(field => minor3(field.getAttribute('version')) < 4)) return null;
    const legacyVersion = child(source, 'version');
    const channel = legacyVersion && !source.hasAttribute('version')
        ? migrateVmChannel(source, version) : source;
    if (!channel || !migrateElements(channel)) return null;
    migrateConnectorFields(channel);
    const minor = minor3(channel.getAttribute('version'));
    if (Number.isFinite(minor)) {
        migrateChannelExportFields(channel, channelId);
        // Channel.migrate3_12_0 inspected exportData within properties.
        const pruning = channel.querySelector(':scope > properties > exportData > metadata > pruningSettings');
        if (minor < 12 && pruning && !child(pruning, 'pruneErroredMessages')) pruning.append(xmlElement('pruneErroredMessages', false));
        // Editors use the channel version for newly created steps, filters,
        // connectors, and data type settings. These are current model shapes.
        channel.setAttribute('version', version);
    }
    return channel;
}
