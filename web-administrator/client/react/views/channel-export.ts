import { invalidReference, referenceTargets, relativeReference } from '../../core/channel-draft-xml.js';
export { serializeXStreamNode as serializeChannelExport } from '../../core/channel-draft-xml.js';
import { parseMessageDocument } from '../../core/message-xml.js';
import { reservedColumnProblem } from '../../core/oie.js';

const isChannel = (element: Element) => element.tagName === 'channel' || element.tagName.endsWith('.InvalidChannel');

// Validate the entire import before any migration, overwrite or library prompt.
// Follow shared XStream objects without inspecting connector settings or mappings.
export function checkImportedMetaData(root: Element) {
    let targets: Map<Element, Element> | undefined;
    function resolve(element: Element) {
        if (!element.hasAttribute('reference')) return element;
        return (targets ??= referenceTargets(root)).get(element)!;
    }
    const children = (parents: Element[], tag?: string) => parents.flatMap(parent =>
        [...resolve(parent).children].filter(child => !tag || child.tagName === tag));
    const containers = [root, ...children([root], 'channelGroup')];
    const channels = isChannel(root) ? [root] : children(children(containers, 'channels')).filter(isChannel);
    const schemas = children(children(channels, 'properties'), 'metaDataColumns');
    for (const name of children(children(schemas), 'name')) {
        const problem = reservedColumnProblem(resolve(name).textContent);
        if (problem) throw new Error(problem);
    }
}

// InvalidChannel may be named for its concrete class when it appears in a list.
export function channelXmlElements(root: Element): Element[] {
    return (isChannel(root) ? [root] : [...root.children].filter(isChannel)).map(element => {
        if (element.tagName === 'channel') return element;
        const channel = element.ownerDocument.createElement('channel');
        for (const attribute of element.attributes) channel.setAttribute(attribute.name, attribute.value);
        for (const child of element.childNodes) channel.appendChild(child.cloneNode(true));
        return channel;
    });
}

// Re-emit each channel independently, retaining the identity of any repeated
// object in that channel. The first use of shared data gets its settings from
// the original list, even when the owning channel belongs to another group.
function copyObject(source: Element, targets: Map<Element, Element>, owners: Set<Element>, importing: boolean, expandValue = false): Element {
    const written = new Map<Element, string[]>();
    const expanding = new Set<Element>();
    function copy(field: Element, path: string[], expand = false): Element {
        // These fields are removed before the channel is written and consumed as values.
        if (importing && (path.length === 2 || path.length === 3 && path[1] === 'exportData')
            && ['codeTemplateLibraries', 'dependentIds', 'dependencyIds'].includes(field.tagName)) expand = true;
        const owner = targets.get(field) ?? field;
        const output = field.ownerDocument.createElementNS(field.namespaceURI, field.tagName);
        const previous = expand ? undefined : written.get(owner);
        if (previous) {
            if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
            output.setAttribute('reference', relativeReference(path, previous));
            return output;
        }
        if (expand) {
            if (expanding.has(owner)) throw invalidReference();
            expanding.add(owner);
        } else if (owners.has(owner)) written.set(owner, path);
        for (const attribute of owner.attributes) output.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
        if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
        const counts = new Map<string, number>();
        for (const node of owner.childNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
                const child = node as Element;
                const index = (counts.get(child.tagName) ?? 0) + 1;
                counts.set(child.tagName, index);
                output.appendChild(copy(child, [...path, index === 1 ? child.tagName : `${child.tagName}[${index}]`], expand));
            } else output.appendChild(node.cloneNode(true));
        }
        if (expand) expanding.delete(owner);
        return output;
    }
    return copy(source, [source.tagName], expandValue);
}

export function standaloneChannelReader(root: Element, importing = false) {
    const targets = referenceTargets(root);
    if (!targets.size) return channelXmlElements;
    const owners = new Set(targets.values());
    return (container: Element) => {
        const channels = isChannel(container) ? [container] : [...container.children].filter(isChannel);
        return channels.map(channel => {
            const hasReferences = channel.hasAttribute('reference') || channel.querySelector('[reference]');
            return channelXmlElements(hasReferences ? copyObject(channel, targets, owners, importing) : channel)[0];
        });
    };
}

export function readExportChannels(xml: string): Element[] {
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list' && !isChannel(root)) throw new Error('Engine returned invalid channel XML');
    return standaloneChannelReader(root)(root);
}

export function readLibraryDefinitions(xml: string): Element[] {
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list') throw new Error('Engine returned invalid code template library XML');
    const targets = referenceTargets(root);
    return [...root.children].map(library => {
        if (library.tagName !== 'codeTemplateLibrary') throw new Error('Engine returned invalid code template library XML');
        return targets.size ? copyObject(library, targets, new Set(), false, true) : library;
    });
}

export function includeExportLibraries(channels: Element[], libraries: Element[]) {
    const definitions = new Map(libraries.map(lib => [lib.querySelector(':scope > id')?.textContent, lib]));
    // The engine omits this field if it could not load libraries. An empty
    // element means it loaded them and found no explicit memberships. Use the
    // catalog we already read as Swing uses its cache when the field is absent.
    const useCatalogMembership = new Set(channels.filter(channel =>
        !channel.querySelector(':scope > exportData > codeTemplateLibraries')));
    // Prefer the copy from the channel snapshot when another member needs the same library.
    for (const channel of channels) {
        let targets: Map<Element, Element> | undefined;
        for (const lib of channel.querySelectorAll(':scope > exportData > codeTemplateLibraries > codeTemplateLibrary')) {
            const definition = lib.hasAttribute('reference') || lib.querySelector('[reference]')
                ? copyObject(lib, targets ??= referenceTargets(channel), new Set(), false, true) : lib;
            definitions.set(definition.querySelector(':scope > id')?.textContent, definition);
        }
    }
    for (const [id, definition] of definitions) {
        if (!id) continue;
        const includeNew = definition.querySelector(':scope > includeNewChannels')?.textContent === 'true';
        const enabled = new Set([...definition.querySelectorAll(':scope > enabledChannelIds > string')].map(node => node.textContent));
        const disabled = new Set([...definition.querySelectorAll(':scope > disabledChannelIds > string')].map(node => node.textContent));
        for (const channel of channels) {
            const channelId = channel.querySelector(':scope > id')?.textContent;
            if (!channelId || !(useCatalogMembership.has(channel) && enabled.has(channelId) || includeNew && !disabled.has(channelId))) continue;
            const doc = channel.ownerDocument;
            let data = channel.querySelector(':scope > exportData');
            if (!data) channel.appendChild(data = doc.createElement('exportData'));
            let libraries = data.querySelector(':scope > codeTemplateLibraries');
            if (!libraries) data.appendChild(libraries = doc.createElement('codeTemplateLibraries'));
            if (![...libraries.children].some(item => item.querySelector(':scope > id')?.textContent === id)) {
                libraries.appendChild(doc.importNode(definition, true));
            }
        }
    }
}
