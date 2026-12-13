import { channelScalar } from './channel-xml.js';
import { compareVersions } from './import-guard.js';
import { parseMessageDocument, readXStreamElement } from './message-xml.js';
import { decodeChannelTemplates, encodeChannelTemplates } from './oie.js';
import { toXStreamXml } from './xstream-xml.js';

export function serializeXStreamNode(node: Node): string {
    // XMLSerializer emits literal carriage returns. A later parse would turn
    // them into line feeds. Restore the engine's numeric references for its
    // additional characters accepted by parseMessageDocument as well.
    return new XMLSerializer().serializeToString(node).replace(/[\x00-\x08\x0b-\x1f\ufffe\uffff]/g,
        character => `&#${character.charCodeAt(0)};`);
}

export const invalidReference = () => new Error('The channel export contains an unresolved or unsupported XStream reference.');

// Stock XStream uses child names, sibling ordinals, and parent steps. An
// unnumbered name means its first occurrence, including intermediate steps.
export function referenceTargets(root: Element): Map<Element, Element> {
    if (root.hasAttribute('reference')) throw invalidReference();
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
            if (step === '..') node = node === root ? null : node.parentElement;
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

export function relativeReference(path: string[], target: string[]): string {
    let common = 0;
    while (common < target.length && target[common] === path[common]) common++;
    return [...path.slice(common).map(() => '..'), ...target.slice(common)].join('/') || '.';
}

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

// Swing runs FilterTransformerElement.migrate3_7_0 before edits. Record that
// migration on each item so the engine does not append a second enabled field.
function migrateLegacyElementEnabled(channel: Element) {
    function migrateElements(collection: Element) {
        for (const item of collection.children) {
            if (item.tagName === 'null' || item.hasAttribute('reference')) continue;
            if (compareVersions(item.getAttribute('version') ?? '3.0.0', '3.7.0') < 0) {
                if (!item.querySelector(':scope > enabled')) {
                    const enabled = item.ownerDocument.createElement('enabled');
                    enabled.textContent = 'true';
                    item.appendChild(enabled);
                }
                item.setAttribute('version', '3.7.0');
            }
            if (item.tagName === 'com.mirth.connect.model.IteratorRule' || item.tagName === 'com.mirth.connect.model.IteratorStep') {
                const children = item.querySelector(':scope > properties > children');
                if (children) migrateElements(children);
            }
        }
    }
    for (const collection of channel.querySelectorAll(
        ':scope > sourceConnector > :is(filter, transformer, responseTransformer) > elements, ' +
        ':scope > destinationConnectors > connector > :is(filter, transformer, responseTransformer) > elements')) {
        migrateElements(collection);
    }
}

/** Keep native XML provenance alongside the editable channel. Ancestor cycles
    retain their XStream markers so the editor can use JSON-shaped state. */
export function channelDraftFromXml(element: Element): {
    model: Model; serialize: (submitted: Model) => string;
} {
    const root = element.cloneNode(true) as Element;
    migrateLegacyElementEnabled(root);
    const references = referenceTargets(root);
    const sharedOwners = new Set(references.values());
    const sourceOf = new WeakMap<Model, Element>();
    const valueOf = new Map<Element, any>();
    const connectorProperties = new Set(root.querySelectorAll(
        ':scope > destinationConnectors > connector > properties, :scope > sourceConnector > properties'));
    const copiedOwners = new Set<Element>();

    function copySources(original: any, copy: any, seen = new WeakSet<object>()) {
        if (!original || typeof original !== 'object' || seen.has(original)) return;
        seen.add(original);
        const source = sourceOf.get(original);
        if (source) {
            sourceOf.set(copy, source);
            if (sharedOwners.has(source)) copiedOwners.add(source);
        }
        for (const key of Object.keys(original)) copySources(original[key], copy[key], seen);
    }

    function bind(field: Element, value: any): any {
        const owner = references.get(field);
        if (owner && !owner.contains(field)) {
            const shared = valueOf.get(owner);
            if (field.hasAttribute('class') && shared && typeof shared === 'object' && !shared['@class']) {
                shared['@class'] = field.getAttribute('class');
            }
            // Swing replaces the selected connector's properties on form edits.
            // Give each form its own values and retain aliases to equal settings.
            if (connectorProperties.has(field) && shared && typeof shared === 'object') {
                const copy = structuredClone(shared);
                copySources(shared, copy);
                return copy;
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
        const ancestors = new Map<Element, string[]>();
        const writtenCopies = new Map<Element, { value: Element; path: string[] }[]>();

        function writeReference(node: Element, hint: Element | undefined, path: string[], target: string[]) {
            const roleClass = node.getAttribute('class') ?? hint?.getAttribute('class');
            for (const attr of [...node.attributes]) node.removeAttributeNode(attr);
            if (roleClass) node.setAttribute('class', roleClass);
            node.setAttribute('reference', relativeReference(path, target));
            node.replaceChildren();
        }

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
            const ancestor = owner && ancestors.get(owner);
            if (ancestor) {
                writeReference(node, hint, path, ancestor);
                return;
            }
            if (source && copiedOwners.has(source)) {
                const copies = writtenCopies.get(source) ?? [];
                const previous = copies.find(copy => copy.value.isEqualNode(node));
                if (previous) {
                    writeReference(node, hint, path, previous.path);
                    return;
                }
                copies.push({ value: node.cloneNode(true) as Element, path });
                writtenCopies.set(source, copies);
            } else if (identity && typeof identity === 'object') {
                const previous = written.get(identity);
                if (previous) {
                    writeReference(node, hint, path, previous);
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
            if (source) ancestors.set(source, path);
            for (const { child, tag, index } of childSlots(node)) {
                visit(child, childValue(live, tag, index), hints.get(tag)?.[index], [...path, index ? `${tag}[${index + 1}]` : tag]);
            }
            if (source) ancestors.delete(source);
        }
        visit(output, model, root, ['channel']);
        // Newly added items can inherit the archived channel's version.
        migrateLegacyElementEnabled(output);
        referenceTargets(output);
        return serializeXStreamNode(output);
    }
    return { model, serialize };
}
