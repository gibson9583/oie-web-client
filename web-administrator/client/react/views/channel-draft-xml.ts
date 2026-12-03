import { channelScalar } from '../../core/channel-xml.js';
import { parseMessageDocument, readXStreamElement } from '../../core/message-xml.js';
import { decodeChannelTemplates, encodeChannelTemplates } from '../../core/oie.js';
import { referenceTargets, relativeReference, serializeXStreamNode, toXStreamXml } from '../../core/xstream-xml.js';

type Model = Record<string, any>;

function childValue(parent: Model | undefined, tag: string, index: number) {
    const value = parent?.[tag];
    return Array.isArray(value) ? value[index] : value;
}

function childSlots(element: Element) {
    const counts = new Map<string, number>();
    return [...element.children].map(child => {
        const tag = child.tagName;
        const index = counts.get(tag) ?? 0;
        counts.set(tag, index + 1);
        return { child, tag, index };
    });
}

function childrenByTag(element: Element | undefined) {
    const byTag = new Map<string, Element[]>();
    for (const child of element?.children ?? []) {
        const siblings = byTag.get(child.tagName);
        if (siblings) siblings.push(child);
        else byTag.set(child.tagName, [child]);
    }
    return byTag;
}

/** XStream map entries and custom Java serialization may interleave element
    names. A JS object's key order cannot represent <string/><int/><string/>. */
function restoreChildOrder(element: Element, original: Element) {
    const children = childrenByTag(element);
    const taken = new Set<Element>();
    const order: Node[] = [];
    const directText = (node: Element) => [...node.childNodes].filter(n => n.nodeType === Node.TEXT_NODE || n.nodeType === Node.CDATA_SECTION_NODE)
        .map(n => n.textContent).join('');
    const currentText = directText(element);
    const originalText = directText(original);
    const keepText = currentText === originalText || (!currentText && !originalText.trim());
    if (!keepText && currentText) order.push(element.ownerDocument.createTextNode(currentText));
    const indices = new Map<string, number>();
    for (const originalChild of original.childNodes) {
        if (originalChild.nodeType !== Node.ELEMENT_NODE) {
            if (keepText) order.push(originalChild.cloneNode(true));
            continue;
        }
        const tag = (originalChild as Element).tagName;
        const index = indices.get(tag) ?? 0;
        indices.set(tag, index + 1);
        const child = children.get(tag)?.[index];
        if (child) { order.push(child); taken.add(child); }
    }
    for (const child of element.children) if (!taken.has(child)) order.push(child);
    const fragment = element.ownerDocument.createDocumentFragment();
    for (const node of order) fragment.appendChild(node);
    element.replaceChildren(fragment);
}

/** Keep a native XML backup alongside its editable model. The editor and its
    save baseline accept JSON-shaped state, so only ancestor cycles retain an
    XStream marker. Other references share the same editable object. */
export function importedChannelDraft(element: Element): { model: Model; serialize: (submitted: Model) => string } {
    const root = element.cloneNode(true) as Element;
    const references = referenceTargets(root);
    const sharedOwners = new Set(references.values());
    const sourceOf = new WeakMap<Model, Element>();
    const valueOf = new Map<Element, any>();

    function bind(field: Element, value: any): any {
        const owner = references.get(field);
        if (owner && !owner.contains(field)) {
            const shared = valueOf.get(owner);
            if (field.hasAttribute('class') && shared && typeof shared === 'object' && !shared['@class']) {
                shared['@class'] = field.getAttribute('class');
            }
            return shared;
        }
        valueOf.set(field, value);
        if (value && typeof value === 'object') {
            sourceOf.set(value, field);
            for (const { child, tag, index } of childSlots(field)) {
                const bound = bind(child, childValue(value, tag, index));
                if (Array.isArray(value[tag])) value[tag][index] = bound;
                else value[tag] = bound;
            }
        }
        return value;
    }
    const model = decodeChannelTemplates(bind(root, readXStreamElement(root, channelScalar)));

    function serialize(submitted: Model): string {
        const encoded = encodeChannelTemplates(structuredClone(submitted));
        const xml = toXStreamXml('channel', encoded, 'channel', { allowXStreamCharacterReferences: true });
        const output = parseMessageDocument(xml).documentElement;
        const written = new Map<object, string[]>();

        function visit(node: Element, live: any, hint: Element | undefined, path: string[]) {
            const source = live && typeof live === 'object' ? sourceOf.get(live) : undefined;
            const owner = source && references.get(source);
            const original = owner ?? source ?? hint;
            // The saved snapshot is a clone. The editor objects retain identity
            // through connector reorders, and an ancestor marker names its owner.
            const scalarOwner = hint && (references.get(hint) ?? hint);
            let identity = owner ? valueOf.get(owner) : live;
            if (scalarOwner && sharedOwners.has(scalarOwner) && valueOf.get(scalarOwner) === live
                && (live === null || typeof live !== 'object')) identity = scalarOwner;
            if (identity && typeof identity === 'object') {
                const previous = written.get(identity);
                if (previous) {
                    const roleClass = node.getAttribute('class') ?? hint?.getAttribute('class');
                    for (const attr of [...node.attributes]) node.removeAttributeNode(attr);
                    if (roleClass) node.setAttribute('class', roleClass);
                    node.setAttribute('reference', relativeReference(path, previous));
                    node.replaceChildren();
                    return;
                }
                written.set(identity, path);
            }
            if (node.children.length && original) restoreChildOrder(node, original);
            // The engine's base64 converter also writes an encoding for an empty
            // transformer template. The editor represents that template as ''.
            if (original?.getAttribute('encoding') === 'base64' && !original.textContent && !node.textContent) {
                node.setAttribute('encoding', 'base64');
            }
            const hints = childrenByTag(original);
            for (const { child, tag, index } of childSlots(node)) {
                visit(child, childValue(live, tag, index), hints.get(tag)?.[index], [...path, index ? `${tag}[${index + 1}]` : tag]);
            }
        }
        visit(output, model, root, ['channel']);
        referenceTargets(output);
        return serializeXStreamNode(output);
    }
    return { model, serialize };
}
