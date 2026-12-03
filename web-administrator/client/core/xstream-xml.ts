// XStream's XML reader accepts these numeric references even though standard
// XML parsers reject them. Its writer uses them for stored Java strings.
const xstreamOnlyCharacters = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/gu;
const numericReference = (character: string) => `&#${character.charCodeAt(0)};`;

export function hasXStreamOnlyCharacters(text: string): boolean {
    return text.search(xstreamOnlyCharacters) !== -1;
}

export function requiresXStreamCharacterReferences(text: string): boolean {
    return text.includes('\r') || hasXStreamOnlyCharacters(text);
}

/** JSON-to-XML normalizes carriage returns in model values. Select the native
    writer whenever any nested field needs an engine character reference. */
export function needsNativeXStreamXml(value: unknown): boolean {
    if (typeof value === 'string') return requiresXStreamCharacterReferences(value);
    return value != null && typeof value === 'object' && Object.values(value).some(needsNativeXStreamXml);
}

/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export function toXStreamXml(root: string, body: unknown, model: string,
    { allowXStreamCharacterReferences = false }: { allowXStreamCharacterReferences?: boolean } = {}): string {
    const escape = (value: unknown) => {
        const text = String(value ?? '');
        if (/[\uD800-\uDFFF]/u.test(text) || (!allowXStreamCharacterReferences && hasXStreamOnlyCharacters(text))) {
            throw new Error(`This ${model} contains a character the engine cannot reload.`);
        }
        const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/[\t\n\r]/g, numericReference);
        return allowXStreamCharacterReferences ? escaped.replace(xstreamOnlyCharacters, numericReference) : escaped;
    };
    const name = (key: string) => {
        if (!/^[A-Za-z_][\w.:-]*$/.test(key)) throw new Error(`Invalid ${model} XML field name.`);
        return key;
    };
    const xml = (tag: string, value: unknown): string => {
        if (Array.isArray(value)) return value.map(item => xml(tag, item)).join('');
        const entries = value && typeof value === 'object' ? Object.entries(value) : [];
        const attributes = entries.filter(([key]) => key.startsWith('@')).map(([key, child]) => ` ${name(key.slice(1))}="${escape(child)}"`).join('');
        const text = value && typeof value === 'object'
            ? entries.filter(([key]) => !key.startsWith('@')).map(([key, child]) => key === '$' ? escape(child) : xml(key, child)).join('') : escape(value);
        return `<${name(tag)}${attributes}>${text}</${tag}>`;
    };
    return xml(root, body);
}

export function serializeXStreamNode(node: Node): string {
    // XMLSerializer emits literal carriage returns. A later parse would turn
    // them into line feeds. Restore the engine's numeric references for its
    // additional characters accepted by parseMessageDocument as well.
    return new XMLSerializer().serializeToString(node).replace(/[\x00-\x08\x0b-\x1f\ufffe\uffff]/g,
        character => `&#${character.charCodeAt(0)};`);
}

const invalidReference = () => new Error('The backup contains an unresolved or unsupported XStream reference.');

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

// Library multipart writes and dependency reconciliation consume plain values.
// Expand their references while the owning XML is available. Cycles have no
// value representation here; connector cycles stay in the channel XML below.
export function copyXStreamValue(field: Element, targets: Map<Element, Element>, ancestors: Set<Element>): Element {
    const owner = targets.get(field) ?? field;
    if (ancestors.has(owner)) throw invalidReference();
    ancestors.add(owner);
    const output = copyObjectField(field, owner);
    for (const child of owner.childNodes) {
        output.appendChild(child.nodeType === Node.ELEMENT_NODE
            ? copyXStreamValue(child as Element, targets, ancestors) : child.cloneNode(true));
    }
    ancestors.delete(owner);
    return output;
}

export function copyObjectField(field: Element, owner: Element): Element {
    const output = field.ownerDocument.createElementNS(field.namespaceURI, field.tagName);
    for (const attribute of owner.attributes) output.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
    if (field.hasAttribute('class')) output.setAttribute('class', field.getAttribute('class')!);
    return output;
}

// Standalone value consumers read library and template fields outside of the
// original document. Resolve the entire response before detaching any item.
export function xstreamValueReader(root: Element): (element: Element) => Element {
    const targets = referenceTargets(root);
    return targets.size ? element => copyXStreamValue(element, targets, new Set()) : element => element;
}
