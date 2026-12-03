import { parseMessageDocument } from '../../core/message-xml.js';

const isChannel = (element: Element) => element.tagName === 'channel' || element.tagName.endsWith('.InvalidChannel');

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

export function serializeChannelExport(node: Node): string {
    // XMLSerializer emits literal carriage returns. A later parse would turn
    // them into line feeds. Restore the engine's numeric references for its
    // additional characters accepted by parseMessageDocument as well.
    return new XMLSerializer().serializeToString(node).replace(/[\x00-\x08\x0b-\x1f\ufffe\uffff]/g,
        character => `&#${character.charCodeAt(0)};`);
}

const invalidReference = () => new Error('The channel export contains an unresolved or unsupported XStream reference.');

// Stock XStream uses child names, sibling ordinals, and parent steps. An
// unnumbered name means its first occurrence, including intermediate steps.
function referenceTargets(root: Element): Map<Element, Element> {
    const targets = new Map<Element, Element>();
    for (const holder of root.querySelectorAll('[reference]')) {
        const address = holder.getAttribute('reference')!;
        const steps = address.split('/');
        let node: Element | null = holder;
        if (address.startsWith('/')) {
            steps.shift();
            if (steps.shift() !== root.tagName) throw invalidReference();
            node = root;
        }
        for (const step of steps) {
            if (step === '..') node = node.parentElement;
            else if (step !== '.') {
                const child = /^([\w.-]+)(?:\[([1-9]\d*)\])?$/.exec(step);
                if (!child) throw invalidReference();
                let remaining = Number(child[2] ?? 1);
                const siblings: HTMLCollection = node.children;
                node = null;
                for (const sibling of siblings) {
                    if (sibling.tagName === child[1] && --remaining === 0) {
                        node = sibling;
                        break;
                    }
                }
            }
            if (!node) throw invalidReference();
        }
        // The engine records an object before visiting its children. A
        // reference can point to an ancestor, or to a previously written node.
        if ((node === root && root.tagName === 'list') || !(holder.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING)) throw invalidReference();
        targets.set(holder, targets.get(node) ?? node);
    }
    return targets;
}

// Re-emit each channel independently, retaining the identity of any repeated
// object in that channel. The first use of shared data gets its settings from
// the original list, even when the owning channel belongs to another group.
function copyChannel(source: Element, targets: Map<Element, Element>, owners: Set<Element>): Element {
    const written = new Map<Element, string[]>();
    function copy(field: Element, path: string[]): Element {
        const owner = targets.get(field) ?? field;
        const output = field.ownerDocument.createElementNS(field.namespaceURI, field.tagName);
        const previous = written.get(owner);
        if (previous) {
            if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
            let common = 0;
            while (common < previous.length && previous[common] === path[common]) common++;
            output.setAttribute('reference', [...path.slice(common).map(() => '..'), ...previous.slice(common)].join('/') || '.');
            return output;
        }
        if (owners.has(owner)) written.set(owner, path);
        for (const attribute of owner.attributes) output.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
        if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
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

export function readExportChannels(xml: string): Element[] {
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list' && !isChannel(root)) throw new Error('Engine returned invalid channel XML');
    const targets = referenceTargets(root);
    if (!targets.size) return channelXmlElements(root);
    const owners = new Set(targets.values());
    // Resolve against the original tree before normalizing InvalidChannel roots.
    const channels = isChannel(root) ? [root] : [...root.children].filter(isChannel);
    return channels.map(channel => {
        const hasReferences = channel.hasAttribute('reference') || channel.querySelector('[reference]');
        const standalone = hasReferences ? copyChannel(channel, targets, owners) : channel;
        return channelXmlElements(standalone)[0];
    });
}
