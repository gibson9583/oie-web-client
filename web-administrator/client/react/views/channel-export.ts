import { parseMessageDocument } from '../../core/message-xml.js';
import { copyObjectField, copyXStreamValue, referenceTargets, relativeReference, xstreamValueReader } from '../../core/xstream-xml.js';
export { serializeXStreamNode as serializeChannelExport } from '../../core/xstream-xml.js';

const isChannel = (element: Element) => element.tagName === 'channel' || element.tagName.endsWith('.InvalidChannel');

function channelsIn(root: Element): Element[] {
    return isChannel(root) ? [root] : [...root.children].filter(isChannel);
}

// InvalidChannel may be named for its concrete class when it appears in a list.
function normalizeChannel(element: Element): Element {
    if (element.tagName === 'channel') return element;
    const channel = element.ownerDocument.createElement('channel');
    for (const attribute of element.attributes) channel.setAttribute(attribute.name, attribute.value);
    for (const child of element.childNodes) channel.appendChild(child.cloneNode(true));
    return channel;
}

export function channelXmlElements(root: Element): Element[] {
    return channelsIn(root).map(normalizeChannel);
}

const extractedFields = new Set(['codeTemplateLibraries', 'dependentIds', 'dependencyIds']);

export function hasLegacyExportFields(channel: Element): boolean {
    return /^3\.[0-4](?:\.|$)/.test(channel.getAttribute('version') ?? '');
}

// Re-emit each channel independently, retaining the identity of any repeated
// object in the XML sent to XStream. The first use of shared data gets its
// settings from the original list or Swing group.
function copyChannel(source: Element, targets: Map<Element, Element>, owners: Set<Element>, importing: boolean): Element {
    const written = new Map<Element, string[]>();
    const legacy = importing && hasLegacyExportFields(targets.get(source) ?? source);
    function copy(field: Element, path: string[]): Element {
        const exported = path.length === 3 && path[1] === 'exportData' && extractedFields.has(field.tagName);
        const migrated = legacy && ((path.length === 2 && (extractedFields.has(field.tagName) || field.tagName === 'lastModified'))
            || (path.length === 3 && path[1] === 'properties' && field.tagName === 'tags'));
        if (importing && (exported || migrated)) {
            return copyXStreamValue(field, targets, new Set());
        }
        const owner = targets.get(field) ?? field;
        const previous = written.get(owner);
        if (previous) {
            const output = field.ownerDocument.createElementNS(field.namespaceURI, field.tagName);
            if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
            output.setAttribute('reference', relativeReference(path, previous));
            return output;
        }
        if (owners.has(owner)) written.set(owner, path);
        const output = copyObjectField(field, owner);
        const counts = new Map<string, number>();
        for (const node of owner.childNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
                const child = node as Element;
                const index = (counts.get(child.tagName) ?? 0) + 1;
                counts.set(child.tagName, index);
                output.appendChild(copy(child, [...path, index === 1 ? child.tagName : `${child.tagName}[${index}]`]));
            } else output.appendChild(node.cloneNode(true));
        }
        return output;
    }
    return copy(source, ['channel']);
}

export function standaloneChannelReader(root: Element, mode: 'export' | 'import'): (container: Element) => Element[] {
    const targets = referenceTargets(root);
    if (!targets.size) return channelXmlElements;
    const owners = new Set(targets.values());
    return container => channelsIn(container).map(channel => {
        const hasReferences = channel.hasAttribute('reference') || channel.querySelector('[reference]');
        return normalizeChannel(hasReferences ? copyChannel(channel, targets, owners, mode === 'import') : channel);
    });
}

export function readLibraryExportElements(root: Element): Element[] {
    const libraryTag = 'codeTemplateLibrary';
    if (root.tagName !== 'list' && root.tagName !== libraryTag) throw new Error('Engine returned invalid library XML');
    const elements = root.tagName === libraryTag ? [root] : [...root.children];
    if (elements.some(element => element.tagName !== libraryTag)) throw new Error('Engine returned invalid library XML');
    return elements.map(xstreamValueReader(root));
}

export function readExportChannels(xml: string): Element[] {
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list' && !isChannel(root)) throw new Error('Engine returned invalid channel XML');
    return standaloneChannelReader(root, 'export')(root);
}

export { importedChannelDraft } from './channel-draft-xml.js';
