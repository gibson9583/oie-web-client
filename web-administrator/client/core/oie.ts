/*
 * Engine model helpers.
 *
 * The engine serializes its Java model with XStream, so the JSON we receive
 * has some conventions to deal with:
 *   - "@class"/"@version" keys are XML attributes and MUST round-trip on save
 *   - polymorphic collections (filter rules, transformer steps) arrive as an
 *     object keyed by Java class name: { "com.x.JavaScriptStep": {...}|[...] }
 *   - single-element lists arrive as a bare object instead of an array
 */

import { ElementType } from './element-types.js';
import type { OieObject, WireChannel, WireConnector, XStreamElements } from './wire-types.js';

// StringUtils.isBlank follows Java whitespace, excluding non-breaking spaces and the byte-order mark.
export function isJavaBlank(text: string | null | undefined): boolean {
    return text == null || /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]*$/.test(text);
}

/** A polymorphic filter rule / transformer step, tagged with its Java `__type`. */
export interface Element {
    __type: string;
    [key: string]: any;
}

export function uuid(): string {
    // randomUUID needs a secure context; plain-HTTP LAN deployments don't have
    // one. getRandomValues is available everywhere we run — only its absence
    // (nothing real) falls back to Math.random.
    if (crypto.randomUUID) return crypto.randomUUID();
    if (crypto.getRandomValues) {
        const b = crypto.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40;   // version 4
        b[8] = (b[8] & 0x3f) | 0x80;   // RFC 4122 variant
        const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
}

/* ---- polymorphic element collections (filter rules / transformer steps) ---- */

export function isIteratorType(type: unknown): boolean {
    return type === ElementType.IteratorStep || type === ElementType.IteratorRule;
}

export function iteratorName(element: OieObject, target: string = element.properties?.target ?? ''): string {
    const all = String(element.properties?.intersectIterations) === 'true';
    return (element.__type || element['@class']) === ElementType.IteratorRule
        ? `Accept message if ${all ? 'all of the iterations return' : 'at least one of the iterations returns'} true for each ${target}`
        : `For each ${target}`;
}

// FilterTransformerElementsConverter compares the digits of Swing positions
// (e.g. "0-2" and "0-10"). Older web channels use a local number at each level.
function sequenceValue(position: unknown): number {
    return Number(String(position ?? '').replace(/\D/g, ''));
}

/**
 * Flatten a class-keyed element map into an ordered array, tagging each entry
 * with `__type` (its Java class) and sorting by `sequenceNumber`. Accepts `''`
 * because that is what an EMPTY collection looks like on the wire.
 */
export function elementsToArray(elements: XStreamElements | OieObject | '' | null | undefined): Element[] {
    if (!elements || typeof elements !== 'object') return [];
    const out: Element[] = [];
    for (const [type, value] of Object.entries(elements)) {
        if (type.startsWith('@')) continue;
        for (const item of Array.isArray(value) ? value : [value]) {
            if (item && typeof item === 'object') out.push({ __type: type, ...item });
        }
    }
    out.sort((a, b) => sequenceValue(a.sequenceNumber) - sequenceValue(b.sequenceNumber));
    return out;
}

export function arrayToElements(items: Element[]): OieObject | null {
    if (!items || !items.length) return null;
    const elements: Record<string, OieObject[]> = {};
    items.forEach((item, index) => {
        const { __type, ...rest } = item;
        rest.sequenceNumber = String(index);
        // Attribute keys ('@class'/'@version') MUST be the first keys: the
        // engine converts this JSON to XML and cannot place an attribute after
        // child elements, and its reorder fallback does not descend into arrays
        // (these objects live in arrays). Out-of-order attributes either drop
        // the element or fail the whole channel ("Cannot read attribute").
        const ordered: OieObject = {};
        for (const k of Object.keys(rest)) if (k.startsWith('@')) ordered[k] = rest[k];
        for (const k of Object.keys(rest)) if (!k.startsWith('@')) ordered[k] = rest[k];
        (elements[__type] = elements[__type] || []).push(ordered);
    });
    return elements;
}

/* ---- channel / connector state ------------------------------------------------ */

export const CHANNEL_STATES: string[] = ['STARTED', 'STARTING', 'STOPPED', 'STOPPING', 'PAUSED', 'PAUSING', 'UNDEPLOYED', 'DEPLOYING', 'UNDEPLOYING', 'SYNCING', 'UNKNOWN'];

export function statePip(state: string): 'ok' | 'warn' | 'err' | 'busy' | '' {
    switch (state) {
        case 'STARTED': return 'ok';
        case 'PAUSED': return 'warn';
        case 'STOPPED': return 'err';
        case 'STARTING': case 'STOPPING': case 'PAUSING':
        case 'DEPLOYING': case 'UNDEPLOYING': case 'SYNCING': return 'busy';
        default: return '';
    }
}

export function stateLabel(state: string | null | undefined): string {
    if (!state) return 'Unknown';
    return state.charAt(0) + state.slice(1).toLowerCase();
}

export const MESSAGE_STATUSES: string[] = ['RECEIVED', 'FILTERED', 'TRANSFORMED', 'SENT', 'QUEUED', 'ERROR', 'PENDING'];

export function messageStatusTag(status: string): 'accent' | 'red' | 'blue' | 'amber' | '' {
    switch (status) {
        case 'SENT': case 'TRANSFORMED': return 'accent';
        case 'ERROR': return 'red';
        case 'QUEUED': case 'PENDING': return 'blue';
        case 'FILTERED': return 'amber';
        default: return '';
    }
}

/* Data types are no longer listed here — each ships as a web plugin
   (plugins/datatype-*) and is read from the platform registry via
   datatypes/index.js (dataTypeDef / dataTypeList). */

/* ---- filter / transformer element types ---------------------------------------------- */

export const STEP_TYPES: Record<string, { label: string }> = {
    [ElementType.JavaScriptStep]: { label: 'JavaScript' },
    [ElementType.Mapper]: { label: 'Mapper' },
    [ElementType.MessageBuilder]: { label: 'Message Builder' },
    [ElementType.Xslt]: { label: 'XSLT Step' },
    [ElementType.DestinationSetFilter]: { label: 'Destination Set Filter' },
    [ElementType.ExternalScriptStep]: { label: 'External Script' },
    [ElementType.IteratorStep]: { label: 'Iterator' }
};

export const RULE_TYPES: Record<string, { label: string }> = {
    [ElementType.JavaScriptRule]: { label: 'JavaScript' },
    [ElementType.RuleBuilder]: { label: 'Rule Builder' },
    [ElementType.ExternalScriptRule]: { label: 'External Script' },
    [ElementType.IteratorRule]: { label: 'Iterator' }
};

export function elementTypeLabel(type: string): string {
    const known = STEP_TYPES[type] || RULE_TYPES[type];
    if (known) return known.label;
    return type.split('.').pop() ?? type;
}

/* ---- new-channel factory ----------------------------------------------------------------
 * Builds a complete default channel (Channel Reader source → one Channel
 * Writer destination, Raw data types) matching the engine's serialized model.
 * `version` should be the engine version string (fetched at login) so the
 * server-side migration accepts the object as current.
 */

const DEFAULT_RESOURCE = {
    '@class': 'linked-hash-map',
    entry: [{ string: ['Default Resource', '[Default Resource]'] }]
};

function rawDataTypeProperties(version: string): OieObject {
    return {
        '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties',
        '@version': version,
        batchProperties: {
            '@class': 'com.mirth.connect.plugins.datatypes.raw.RawBatchProperties',
            '@version': version,
            splitType: 'JavaScript',
            batchScript: null
        }
    };
}

export function emptyTransformer(version: string): OieObject {
    return {
        '@version': version,
        elements: null,
        inboundDataType: 'RAW',
        outboundDataType: 'RAW',
        inboundProperties: rawDataTypeProperties(version),
        outboundProperties: rawDataTypeProperties(version)
    };
}

export function emptyFilter(version: string): OieObject {
    return { '@version': version, elements: null };
}

export function defaultSourceConnector(version: string): OieObject {
    return {
        '@version': version,
        metaDataId: 0,
        name: 'sourceConnector',
        properties: {
            '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties',
            '@version': version,
            pluginProperties: null,
            sourceConnectorProperties: {
                '@version': version,
                responseVariable: 'None',
                respondAfterProcessing: true,
                processBatch: false,
                firstResponse: false,
                processingThreads: 1,
                resourceIds: DEFAULT_RESOURCE,
                queueBufferSize: 0 // Inherit the server default, like the engine constructor.
            }
        },
        transformer: emptyTransformer(version),
        filter: emptyFilter(version),
        transportName: 'Channel Reader',
        mode: 'SOURCE',
        enabled: true,
        waitForPrevious: true
    };
}

export function defaultDestinationConnector(version: string, metaDataId: number = 1, name: string = 'Destination 1'): OieObject {
    return {
        '@version': version,
        metaDataId,
        name,
        properties: {
            '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties',
            '@version': version,
            pluginProperties: null,
            destinationConnectorProperties: {
                '@version': version,
                queueEnabled: false,
                sendFirst: false,
                retryIntervalMillis: 10000,
                regenerateTemplate: false,
                retryCount: 0,
                rotate: false,
                includeFilterTransformer: false,
                threadCount: 1,
                threadAssignmentVariable: null,
                validateResponse: false,
                resourceIds: DEFAULT_RESOURCE,
                queueBufferSize: 0, // Inherit the server default, like the engine constructor.
                reattachAttachments: true
            },
            channelId: 'none',
            channelTemplate: '${message.encodedData}',
            mapVariables: null
        },
        transformer: emptyTransformer(version),
        responseTransformer: emptyTransformer(version),
        filter: emptyFilter(version),
        transportName: 'Channel Writer',
        mode: 'DESTINATION',
        enabled: true,
        waitForPrevious: true
    };
}

export function newChannel(name: string, version: string): OieObject {
    return {
        '@version': version,
        id: uuid(),
        nextMetaDataId: 2,
        name: name || 'New Channel',
        description: '',
        revision: 0,
        sourceConnector: defaultSourceConnector(version),
        destinationConnectors: { connector: [defaultDestinationConnector(version)] },
        preprocessingScript: '// Modify the message variable below to pre process data\nreturn message;',
        postprocessingScript: '// This script executes once after a message has been processed\n// Responses returned from here will be stored as "Postprocessor" in the response map\nreturn;',
        deployScript: '// This script executes once when the channel is deployed\n// You only have access to the globalMap and globalChannelMap here to persist data\nreturn;',
        undeployScript: '// This script executes once when the channel is undeployed\n// You only have access to the globalMap and globalChannelMap here to persist data\nreturn;',
        properties: {
            '@version': version,
            clearGlobalChannelMap: true,
            messageStorageMode: 'DEVELOPMENT',
            encryptData: false,
            encryptAttachments: false,
            encryptCustomMetaData: false,
            removeContentOnCompletion: false,
            removeOnlyFilteredOnCompletion: false,
            removeAttachmentsOnCompletion: false,
            initialState: 'STARTED',
            // Engine ChannelProperties default is true (Swing parity) — attachment
            // handlers only actually keep their extracted attachments when this is on.
            storeAttachments: true,
            // Default custom metadata columns, matching the engine's
            // ServerSettings.defaultMetaDataColumns (SOURCE + TYPE).
            metaDataColumns: {
                metaDataColumn: [
                    { name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' },
                    { name: 'TYPE', type: 'STRING', mappingName: 'mirth_type' }
                ]
            },
            attachmentProperties: { '@version': version, type: 'None', properties: null },
            resourceIds: DEFAULT_RESOURCE
        },
        exportData: {
            metadata: {
                enabled: true,
                pruningSettings: { archiveEnabled: true }
            }
        }
    };
}

/* ---- misc -------------------------------------------------------------------------------- */

/**
 * The destination connectors of a channel, flattened out of whichever XStream
 * shape the engine produced (`{connector: X}`, `{connector: [X]}`, a bare
 * connector, or absent). Always use this instead of reading the field.
 */
export function destinationsOf(channel: WireChannel | OieObject | null | undefined): WireConnector[] {
    if (!channel || !channel.destinationConnectors) return [];
    const list = channel.destinationConnectors.connector ?? channel.destinationConnectors;
    return Array.isArray(list) ? list : (list ? [list] : []);
}

export function setDestinations(channel: OieObject, destinations: OieObject[]): void {
    channel.destinationConnectors = { connector: destinations };
}

/* ---- transformer template base64 codec --------------------------------------
   The engine annotates Transformer.inboundTemplate / outboundTemplate with its
   Base64StringConverter: those two fields are ALWAYS serialized as
   { '@encoding': 'base64', '$': <base64 of the UTF-8 text> } to preserve exact
   bytes — XML normalizes CR, so an HL7 template's '\r' segment separators would
   otherwise be lost (verified: sending plaintext drops the CR). We therefore
   decode these fields to plain strings on read and re-encode on write, so the
   round-trip is byte-faithful and the rest of the app sees ordinary strings.
   Standard base64 via the platform's atob/btoa (UTF-8 through TextEncoder/Decoder). */
const TEMPLATE_KEYS = ['inboundTemplate', 'outboundTemplate'] as const;

function b64DecodeUtf8(b64: unknown): string {
    const bin = atob(String(b64).replace(/\s+/g, ''));
    // Match the engine's UTF-8 string conversion, which preserves a leading U+FEFF.
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function b64EncodeUtf8(str: string): string {
    const bytes = new TextEncoder().encode(String(str));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

function transformersOf(channel: unknown): OieObject[] {
    const ch = (channel && typeof channel === 'object') ? channel as OieObject : null;
    const out: OieObject[] = [];
    if (ch && ch.sourceConnector && ch.sourceConnector.transformer) {
        out.push(ch.sourceConnector.transformer);
    }
    for (const d of destinationsOf(ch)) {
        if (d && d.transformer) out.push(d.transformer);
        if (d && d.responseTransformer) out.push(d.responseTransformer);
    }
    return out;
}

/** Decode the base64-wrapped template fields of every transformer to plain text. */
export function decodeChannelTemplates<T>(channel: T): T {
    for (const t of transformersOf(channel)) {
        for (const k of TEMPLATE_KEYS) {
            const v = t[k];
            if (v && typeof v === 'object' && String(v['@encoding'] || '').toLowerCase() === 'base64') {
                try { t[k] = b64DecodeUtf8(v.$ ?? ''); } catch { t[k] = ''; }
            }
        }
    }
    return channel;
}

/** Re-encode plain-text template fields to the engine's base64 wrapper form. */
export function encodeChannelTemplates<T>(channel: T): T {
    for (const t of transformersOf(channel)) {
        for (const k of TEMPLATE_KEYS) {
            const v = t[k];
            if (typeof v === 'string' && v !== '') {
                t[k] = { '@encoding': 'base64', '$': b64EncodeUtf8(v) };
            }
        }
    }
    return channel;
}

/* Structural validation run before any create/save/deploy so the web admin can
   never persist a channel the engine would fail to deploy (e.g. a connector
   with null properties). Returns an array of human-readable problems; empty
   means OK. A connector's properties must be an object carrying its '@class'
   (the polymorphic type the engine needs to construct the connector). */
function connectorProblems(connector: unknown, label: unknown, problems: string[]): void {
    if (!connector || typeof connector !== 'object') {
        problems.push(`${label} is missing`);
        return;
    }
    const c = connector as OieObject;
    if (!c.transportName) problems.push(`${label} type is not set`);
    const p = c.properties;
    if (!p || typeof p !== 'object' || !p['@class']) {
        problems.push(`${label} has no connector settings (properties are missing)`);
    }
}

// The JSON reader maps a singleton array to one element and an empty array to no element.
function singleXStreamElement(value: unknown): unknown {
    return Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value;
}

/** Read the scalar value of a single XStream element. */
export function xStreamText(value: unknown): unknown {
    const element = singleXStreamElement(value);
    return element !== null && typeof element === 'object' ? (element as OieObject).$ : element;
}

/** Read XStream boolean text from a scalar, wrapped element or singleton array. */
export function isXStreamBooleanTrue(value: unknown): boolean {
    const scalar = xStreamText(value);
    // BooleanConverter compares "true" case-insensitively without trimming.
    return scalar === true || (typeof scalar === 'string' && scalar.toLowerCase() === 'true');
}

/** View supplied connector settings. A scalar (including JSON null) creates an empty settings object. */
export function xStreamConnectorSettings(value: unknown): OieObject | undefined {
    const element = singleXStreamElement(value);
    if (element === undefined || Array.isArray(element)) return undefined;
    if (element === null || typeof element !== 'object') return {};
    const settings = element as OieObject;
    return settings['@class'] === 'null' ? undefined : settings;
}

function assertSingleImportElement(value: unknown, field: string): void {
    if (Array.isArray(value) && (value.length > 1 || Array.isArray(value[0]))) {
        throw new Error(`Expected a single ${field} element in the channel import.`);
    }
}

function normalizeImportedRecord(parent: OieObject | undefined, field: string): OieObject | undefined {
    if (!parent || !Object.hasOwn(parent, field)) return undefined;
    assertSingleImportElement(parent[field], field);
    const record = xStreamConnectorSettings(parent[field]);
    if (record) parent[field] = record;
    else delete parent[field];
    return record;
}

/** Apply import defaults and normalize JSON connector records. */
export function normalizeImportedConnectorProperties(connector: OieObject | undefined, isDestination = false, format: 'json' | 'xml' = 'json'): OieObject | undefined {
    const properties = format === 'json' ? normalizeImportedRecord(connector, 'properties') : connector?.properties;
    if (!isDestination || !connector || typeof connector !== 'object'
        || connector['@reference'] || connector.enabled?.['@reference']) return properties;

    assertSingleImportElement(connector.enabled, 'enabled');
    connector.enabled = isXStreamBooleanTrue(connector.enabled);
    const settings = xStreamConnectorSettings(properties?.destinationConnectorProperties);
    if (!settings || Object.hasOwn(settings, '@reference')) return properties;

    // Before 3.5, the engine adds the reattach flag if the field is absent.
    const [major, minor] = String(settings['@version'] ?? '').split('.').map(Number);
    const reattach = major > 3 || (major === 3 && minor >= 5) ? false : undefined;
    for (const [field, value] of Object.entries({ threadCount: 0, retryIntervalMillis: 0, reattachAttachments: reattach })) {
        const current = settings[field];
        if (current !== undefined && !(Array.isArray(current) && current.length === 0)) continue;
        if (value === undefined) delete settings[field];
        else settings[field] = value;
    }
    if (format === 'xml') return properties;
    for (const field of ['threadCount', 'retryCount', 'retryIntervalMillis', 'queueBufferSize']) {
        const text = xStreamText(settings[field]);
        // XStream's IntegerConverter uses Integer.decode, including octal prefixes.
        if (typeof text === 'string' && /^[+-]?0[0-7]+$/.test(text)) settings[field] = Number.parseInt(text, 8);
    }
    return properties;
}

const MAX_PRUNING_DAYS = 2147483647;

/** Normalize editable export metadata while retaining the other imported fields. */
export function normalizeImportedChannelMetadata(channel: OieObject): void {
    const exportData = normalizeImportedRecord(channel, 'exportData');
    const metadata = normalizeImportedRecord(exportData, 'metadata');
    if (!metadata) return;
    // An existing record has a primitive enabled flag. Only an absent
    // record defaults to enabled.
    assertSingleImportElement(metadata.enabled, 'enabled');
    metadata.enabled = isXStreamBooleanTrue(metadata.enabled);
    const pruning = normalizeImportedRecord(metadata, 'pruningSettings');
    if (!pruning) return;
    for (const field of ['pruneMetaDataDays', 'pruneContentDays']) {
        assertSingleImportElement(pruning[field], field);
        const age = singleXStreamElement(pruning[field]);
        if (age === undefined || (age as OieObject | null)?.['@class'] === 'null') {
            delete pruning[field];
            continue;
        }
        // XStream reads zero-prefixed integers as octal. Keep the decimal
        // value shown in the editor and leave invalid input for validation.
        const text = xStreamText(age) ?? '';
        pruning[field] = typeof text === 'string' && /^0\d+$/.test(text) && Number(text) <= MAX_PRUNING_DAYS
            ? Number(text) : text;
    }
}

/** Align single-record JSON import fields with the model used by editor saves. */
export function normalizeImportedChannelRecords(channel: OieObject): void {
    normalizeImportedRecord(channel, 'properties');
    normalizeImportedChannelMetadata(channel);

    const destinations = channel.destinationConnectors;
    // A wrapper has a connector member. Preserve bare arrays of connectors.
    if (Array.isArray(destinations) && destinations.length === 1
        && destinations[0] && Object.hasOwn(destinations[0], 'connector')) {
        normalizeImportedRecord(channel, 'destinationConnectors');
    }
    normalizeImportedConnectorProperties(channel.sourceConnector);
    for (const destination of destinationsOf(channel)) normalizeImportedConnectorProperties(destination, true);
}

/** Read the effective storage mode without changing the channel's wire representation. */
export function channelMessageStorageMode(channel: OieObject): string | undefined {
    const mode = xStreamText(channel.properties?.messageStorageMode);
    return typeof mode === 'string' ? mode : undefined;
}

/** Match the storage requirements checked by Swing ChannelSetup on save. */
export function validateChannelStorageQueues(channel: OieObject): string[] {
    const mode = channelMessageStorageMode(channel);
    if (mode !== 'RAW' && mode !== 'METADATA' && mode !== 'DISABLED') return [];

    const storage = mode[0] + mode.slice(1).toLowerCase();
    const problems: string[] = [];
    const sourceSettings = xStreamConnectorSettings(channel.sourceConnector?.properties?.sourceConnectorProperties);
    // A supplied settings object leaves omitted primitive booleans false.
    if (mode !== 'RAW' && sourceSettings && !isXStreamBooleanTrue(sourceSettings.respondAfterProcessing)) {
        problems.push(`Disable source connector queueing before using ${storage} message storage.`);
    }

    // Swing checks every configured destination, including disabled ones.
    const queued = destinationsOf(channel).filter(destination => {
        const settings = xStreamConnectorSettings((destination?.properties as OieObject | undefined)?.destinationConnectorProperties);
        return isXStreamBooleanTrue(settings?.queueEnabled);
    });
    if (queued.length) {
        const names = queued.map(destination => destination.name || `Destination ${destination.metaDataId}`);
        problems.push(`Disable destination queueing before using ${storage} message storage (${names.join(', ')}).`);
    }
    return problems;
}

export function validateDestinationQueue(destination: WireConnector): string[] {
    const settings = xStreamConnectorSettings((destination?.properties as OieObject | undefined)?.destinationConnectorProperties);
    if (destination?.enabled === false || (destination?.enabled as unknown) === 'false' || !isXStreamBooleanTrue(settings?.queueEnabled)) return [];

    const name = destination.name || `Destination ${destination.metaDataId}`;
    return [
        Number(xStreamText(settings?.threadCount) ?? 1) <= 0 && 'Queue threads',
        Number(xStreamText(settings?.retryIntervalMillis) ?? 1) <= 0 && 'Retry interval'
    ].filter(Boolean).map(label => `${label} must be greater than zero (${name}).`);
}

/** ChannelSetup validates only the enabled pruning ages before saving. */
export function validateChannelPruning(channel: OieObject): string[] {
    const pruning = channel.exportData?.metadata?.pruningSettings;
    const metadata = pruning?.pruneMetaDataDays;
    const content = pruning?.pruneContentDays;
    const problems: string[] = [];
    for (const [label, age] of [['Metadata', metadata], ['Content', content]]) {
        if (age == null) continue;
        if (age === '') {
            problems.push(`${label} pruning age cannot be blank when enabled.`);
        } else if (!/^\d+$/.test(String(age)) || Number(age) > MAX_PRUNING_DAYS) {
            problems.push(`${label} pruning age must be a whole number of days from 0 to 2147483647.`);
        }
    }
    if (!problems.length && metadata != null && content != null && Number(content) > Number(metadata)) {
        problems.push('Content pruning age cannot be greater than metadata pruning age.');
    }
    return problems;
}

export function validateChannel(channel: OieObject | null | undefined): string[] {
    const problems: string[] = [];
    if (!channel || typeof channel !== 'object') return ['Channel is empty'];
    if (!channel.name || !String(channel.name).trim()) problems.push('Channel name is required');
    problems.push(...validateChannelStorageQueues(channel), ...validateChannelPruning(channel));
    connectorProblems(channel.sourceConnector, 'Source connector', problems);
    const dests = destinationsOf(channel);
    if (!dests.length) problems.push('At least one destination connector is required');
    // Swing never lets a channel reach this state (its disable/delete actions
    // refuse to drop the last enabled destination); catch it at save time too
    // so an imported or previously saved channel can't be persisted this way.
    else if (!dests.some(d => d && d.enabled !== false && (d.enabled as unknown) !== 'false')) {
        problems.push('At least one destination must be enabled');
    }
    problems.push(...dests.flatMap(validateDestinationQueue));
    dests.forEach((d, i) => connectorProblems(d, d && (d.name || `Destination ${d.metaDataId ?? i + 1}`), problems));
    return problems;
}
