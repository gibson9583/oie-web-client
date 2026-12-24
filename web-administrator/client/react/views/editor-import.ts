import * as oie from '@oie/web-api';
import { toXStreamXml } from '../../core/xstream-xml.js';

type Model = Record<string, any>;

/** XStream XML without guessing the types of numeric-looking names, scripts or transport fields. */
function xmlObject(element: Element): any {
    const attributes = Object.fromEntries([...element.attributes].map(attribute => [`@${attribute.name}`, attribute.value]));
    if (attributes['@reference']) throw new Error('The export contains an unresolved XML reference');
    if (!element.children.length) {
        const text = element.textContent || '';
        return Object.keys(attributes).length ? { ...attributes, ...(text ? { $: text } : {}) } : text;
    }
    const result: Model = attributes;
    for (const child of [...element.children]) {
        const value = xmlObject(child);
        if (!Object.hasOwn(result, child.tagName)) result[child.tagName] = value;
        else result[child.tagName] = Array.isArray(result[child.tagName]) ? [...result[child.tagName], value] : [result[child.tagName], value];
    }
    return result;
}

/** Convert only fields whose registered model defaults establish a primitive type. */
export function normalizeImportTypes(value: any, defaults: any): any {
    if (typeof defaults === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
    if (typeof defaults === 'number' && typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    if (value && typeof value === 'object' && defaults && typeof defaults === 'object') {
        for (const key of Object.keys(value)) if (Object.hasOwn(defaults, key)) value[key] = normalizeImportTypes(value[key], defaults[key]);
    }
    return value;
}

function parse(text: string, rootName: string): any {
    if (text.trimStart().startsWith('<')) {
        const document = new DOMParser().parseFromString(text, 'text/xml');
        if (document.querySelector('parsererror') || document.documentElement.tagName !== rootName) {
            throw new Error(`Expected a valid <${rootName}> export`);
        }
        return xmlObject(document.documentElement) || {};
    }
    const parsed = JSON.parse(text);
    return parsed?.[rootName] ?? parsed;
}

function normalizeElements(container: Model): void {
    const source = container.elements;
    if (source != null && source !== '' && typeof source !== 'object') throw new Error('Invalid elements collection');
    if (source && typeof source === 'object' && !Array.isArray(source)) {
        for (const [type, value] of Object.entries(source)) {
            if (type.startsWith('@')) continue;
            for (const element of Array.isArray(value) ? value : [value]) {
                if (!element || typeof element !== 'object' || Array.isArray(element)) throw new Error('Invalid filter rule or transformer step');
            }
        }
    }
    const elements = Array.isArray(container.elements) ? container.elements : oie.elementsToArray(container.elements);
    for (const element of elements) {
        if (!element || typeof element !== 'object' || typeof element.__type !== 'string') throw new Error('Invalid filter rule or transformer step');
        if (element.enabled === 'false') element.enabled = false;
        else if (element.enabled === 'true') element.enabled = true;
        if (element.properties?.children && /Iterator(Step|Rule)$/.test(element.__type)) {
            const children = { elements: element.properties.children };
            normalizeElements(children);
            element.properties.children = children.elements;
        }
    }
    container.elements = oie.arrayToElements(elements);
}

export function parseFilterTransformerImport(text: string, isFilter: boolean, version: string, current?: Model): Model {
    const rootName = isFilter ? 'filter' : 'transformer';
    const fromXml = text.trimStart().startsWith('<');
    let parsed = parse(text, rootName);
    if (fromXml && (Object.hasOwn(parsed, 'steps') || Object.hasOwn(parsed, 'rules'))) {
        throw new Error('This legacy export requires engine migration. Import it in Swing and export it again before importing here.');
    }
    if (fromXml && !Object.hasOwn(parsed, 'elements')) parsed.elements = null;
    if (!isFilter && parsed?.responseTransformer) parsed = parsed.responseTransformer;
    if (Array.isArray(parsed)) parsed = { elements: parsed };
    if (!parsed || typeof parsed !== 'object') throw new Error(`Invalid ${rootName} export`);
    if (!Object.hasOwn(parsed, 'elements')) {
        const elements = parsed.steps ?? parsed.rules ?? parsed.responseTransformer?.elements;
        if (elements === undefined) throw new Error(`No ${isFilter ? 'rules' : 'steps'} found in the file`);
        parsed = { ...parsed, elements };
        delete parsed.steps;
        delete parsed.rules;
        delete parsed.responseTransformer;
    }
    if (parsed.elements != null && parsed.elements !== '' && typeof parsed.elements !== 'object') throw new Error('Invalid elements collection');
    // Historical web exports contained only elements. They cannot replace settings
    // that were never exported; full Swing/XML exports always replace the container.
    const elementsOnly = !fromXml && !['inboundDataType', 'outboundDataType', 'inboundTemplate', 'outboundTemplate', 'inboundProperties', 'outboundProperties'].some(key => Object.hasOwn(parsed, key));
    const defaults = elementsOnly && current ? structuredClone(current) : isFilter ? oie.emptyFilter(version) : oie.emptyTransformer(version);
    const result = { ...defaults, ...parsed };
    normalizeElements(result);
    if (!isFilter) decodeImportedTemplates(result);
    return result;
}

export function parseConnectorImport(text: string, mode: 'SOURCE' | 'DESTINATION', version: string): Model {
    const parsed = parse(text, 'connector');
    if (!parsed || typeof parsed !== 'object' || typeof parsed.transportName !== 'string' || !parsed.transportName || !parsed.properties || typeof parsed.properties !== 'object') {
        throw new Error('File is not a connector export');
    }
    if (text.trimStart().startsWith('<') && !['SOURCE', 'DESTINATION'].includes(parsed.mode)) throw new Error('Invalid connector mode');
    if (parsed.mode && parsed.mode !== mode) throw new Error(`You must be on the ${parsed.mode === 'SOURCE' ? 'Source' : 'Destinations'} tab to import this connector`);
    const connector = { '@version': version, enabled: true, waitForPrevious: true, ...parsed, mode };
    if (text.trimStart().startsWith('<') && [connector.filter, connector.transformer, connector.responseTransformer]
        .some(container => container && (Object.hasOwn(container, 'steps') || Object.hasOwn(container, 'rules')))) {
        throw new Error('This legacy connector requires engine migration. Import it in Swing and export it again before importing here.');
    }
    normalizeImportTypes(connector, { metaDataId: 0, enabled: true, waitForPrevious: true });
    connector.filter = { ...oie.emptyFilter(version), ...connector.filter };
    connector.transformer = { ...oie.emptyTransformer(version), ...connector.transformer };
    normalizeElements(connector.filter);
    normalizeElements(connector.transformer);
    decodeImportedTemplates(connector.transformer);
    if (mode === 'DESTINATION') {
        connector.responseTransformer = { ...oie.emptyTransformer(version), ...connector.responseTransformer };
        normalizeElements(connector.responseTransformer);
        decodeImportedTemplates(connector.responseTransformer);
    }
    return connector;
}

export const META_COLUMN_TYPES = ['STRING', 'NUMBER', 'BOOLEAN', 'TIMESTAMP'];

type MetaColumn = { name: string; type: string; mappingName: string };

/** The name becomes a database column name. These are the limits of Swing's table, which the web inputs do not have. */
function checkMetaDataColumns(columns: any[]): MetaColumn[] {
    if (!columns.length) throw new Error('There are no custom metadata columns.');
    const names = new Set<string>();
    return columns.map(column => {
        const text = String(column?.name ?? '');
        if (!text) throw new Error('A custom metadata column has no name.');
        // Checked before upper-casing, which turns letters such as ß into ASCII.
        if (!/^[A-Za-z0-9_]{1,30}$/.test(text)) {
            throw new Error(`The column name "${text}" is not valid. Use only letters, numbers and underscores, up to 30 characters.`);
        }
        const name = text.toUpperCase();
        const reserved = oie.reservedColumnProblem(name);
        if (reserved) throw new Error(reserved);
        if (!META_COLUMN_TYPES.includes(column.type)) throw new Error(`The type of column ${name} must be one of: ${META_COLUMN_TYPES.join(', ')}.`);
        if (column.mappingName && typeof column.mappingName === 'object') throw new Error(`The variable mapping of column ${name} is not valid.`);
        if (names.has(name)) throw new Error(`The column name ${name} is used more than once.`);
        names.add(name);
        return { name, type: column.type, mappingName: String(column.mappingName ?? '') };
    });
}

/** Swing's file: a list of metaDataColumn elements. */
export function metaDataColumnsXml(columns: any[]): string {
    return toXStreamXml('list', { metaDataColumn: checkMetaDataColumns(columns) }, 'custom metadata export');
}

export function parseMetaDataColumnsImport(text: string): MetaColumn[] {
    const list = new DOMParser().parseFromString(text, 'text/xml').documentElement;
    if (list.tagName !== 'list' || [...list.children].some(child => child.tagName !== 'metaDataColumn')) {
        throw new Error('The file is not a valid custom metadata file.');
    }
    return checkMetaDataColumns([...list.children].map(xmlObject));
}

/** Existing columns always stay as they are. Mappings are case-sensitive. */
export function appendMetaDataColumns(existing: any[], imported: MetaColumn[]): { added: MetaColumn[]; different: string[] } {
    const byName = new Map(existing.map(column => [String(column.name ?? '').toUpperCase(), column]));
    return {
        added: imported.filter(column => !byName.has(column.name)),
        different: imported.filter(({ name, type, mappingName }) => {
            const current = byName.get(name);
            return current && (current.type !== type || String(current.mappingName ?? '') !== mappingName);
        }).map(column => column.name)
    };
}

export function alignDestinationTypes(channel: Model, type: string, defaults: (type: string) => Model): void {
    const updates = oie.destinationsOf(channel).filter(destination => destination.transformer?.inboundDataType !== type)
        .map(destination => ({ destination, properties: defaults(type) }));
    for (const { destination, properties } of updates) {
        destination.transformer ||= {};
        destination.transformer.inboundDataType = type;
        destination.transformer.inboundProperties = properties;
    }
}

/** Channel.addDestination assigns a fresh metadata ID; existing destination objects stay untouched. */
export function appendImportedDestination(channel: Model, imported: Model, defaults: (type: string) => Model): number {
    const destinations = oie.destinationsOf(channel);
    const names = new Set(destinations.map(destination => String(destination.name).toLowerCase()));
    if (!imported.name || names.has(String(imported.name).toLowerCase())) {
        let index = 1;
        while (names.has(`destination ${index}`)) index++;
        imported.name = `Destination ${index}`;
    }
    const nextId = Math.max(Number(channel.nextMetaDataId) || 1, ...destinations.map(destination => (Number(destination.metaDataId) || 0) + 1));
    imported.metaDataId = nextId;
    const type = channel.sourceConnector.transformer.outboundDataType;
    if (imported.transformer.inboundDataType !== type) {
        imported.transformer.inboundDataType = type;
        imported.transformer.inboundProperties = defaults(type);
    }
    oie.setDestinations(channel, [...destinations, imported]);
    channel.nextMetaDataId = nextId + 1;
    return nextId;
}

/** Swing changes the automatic DICOM attachment handler along with source input type. */
export function updateImportedAttachmentHandler(channel: Model, type: string): void {
    const properties = channel.properties ||= {};
    const current = properties.attachmentProperties || { '@version': channel['@version'], type: 'None', properties: null };
    if ((!current.type || current.type === 'None') && type === 'DICOM') {
        properties.attachmentProperties = { ...current, type: 'DICOM', className: 'com.mirth.connect.server.attachments.dicom.DICOMAttachmentHandlerProvider', properties: null };
    } else if (current.type === 'DICOM' && type !== 'DICOM') {
        properties.attachmentProperties = { '@version': current['@version'], type: 'None', properties: null };
    }
}

/** Swing updates saved resource names/IDs against this engine's resource catalog. */
export function remapImportedResources(connector: Model, raw: any): void {
    const resources: Model[] = [];
    const collect = (value: any) => {
        if (!value || typeof value !== 'object') return;
        if (value.id != null && value.name != null) resources.push(value);
        else Object.values(value).forEach(collect);
    };
    collect(raw);
    const visit = (value: any) => {
        if (!value || typeof value !== 'object') return;
        for (const [key, child] of Object.entries(value)) {
            if (key !== 'resourceIds') { visit(child); continue; }
            const map: any = child;
            const entries = map?.entry == null ? [] : Array.isArray(map.entry) ? map.entry : [map.entry];
            const ids = new Set(entries.map((entry: any) => String(entry.string?.[0])));
            for (const entry of entries) {
                if (!Array.isArray(entry.string) || entry.string.length !== 2) continue;
                const [id, name] = entry.string;
                const matched = resources.find(resource => String(resource.id) === String(id))
                    || resources.find(resource => String(resource.name) === String(name) && !ids.has(String(resource.id)));
                if (matched) {
                    ids.delete(String(id));
                    ids.add(String(matched.id));
                    entry.string = [String(matched.id), String(matched.name)];
                }
            }
        }
    };
    visit(connector);
}

export function hasImportedResources(connector: Model): boolean {
    return Object.entries(connector).some(([key, value]) => key === 'resourceIds'
        ? !!value && typeof value === 'object' && !!value.entry
        : !!value && typeof value === 'object' && hasImportedResources(value));
}

export function normalizeImportedElementTypes(container: Model, defaults: (type: string) => any): void {
    const elements = oie.elementsToArray(container.elements);
    for (const element of elements) {
        normalizeImportTypes(element, defaults(element.__type));
        if (element.properties?.children && /Iterator(Step|Rule)$/.test(element.__type)) {
            const children = { elements: element.properties.children };
            normalizeImportedElementTypes(children, defaults);
            element.properties.children = children.elements;
        }
    }
    container.elements = oie.arrayToElements(elements);
}

function decodeImportedTemplates(transformer: Model): void {
    for (const key of ['inboundTemplate', 'outboundTemplate']) {
        const value = transformer[key];
        if (value && typeof value === 'object') {
            if (value['@encoding'] !== 'base64') throw new Error(`Unsupported ${key} encoding`);
            const binary = atob(String(value.$ ?? '').replace(/\s+/g, ''));
            transformer[key] = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0)));
        }
    }
}
