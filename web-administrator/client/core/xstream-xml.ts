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

/** The engine's JSON bridge writes literal whitespace in XML attributes,
    where the XML reader normalizes tabs and line feeds to spaces. */
export function needsNativeXStreamXml(value: unknown, field = ''): boolean {
    if (typeof value === 'string') {
        return requiresXStreamCharacterReferences(value) || (field.startsWith('@') && /[\t\n]/.test(value));
    }
    return value != null && typeof value === 'object'
        && Object.entries(value).some(([key, child]) => needsNativeXStreamXml(child, key));
}

/** XStream leaves the first child of a given name unnumbered. */
export function xstreamReferencePath(path: string, reference: string): string | undefined {
    if (!reference) return undefined;
    const parts = reference.startsWith('/') ? [] : path.split('/');
    for (const step of reference.replace(/^\//, '').split('/')) {
        if (step === '..') {
            if (parts.length <= 1) return undefined;
            parts.pop();
        } else if (step !== '.') {
            parts.push(step.replace(/\[1\]$/, ''));
        }
    }
    return parts.join('/');
}

interface WireNode {
    value: unknown;
    path: string;
    parent?: object;
    step: string;
    repeated: boolean;
}
type Bindings = WeakMap<object, WireNode>;
type ReferenceHolder = { '@reference': unknown };

function walkReferences(root: string, model: unknown, reference: (holder: ReferenceHolder, path: string,
    target: WireNode | undefined, objects: Map<object, WireNode>, written: Map<string, WireNode | undefined>) => WireNode | undefined): void {
    function hasReference(value: unknown): boolean {
        return value != null && typeof value === 'object'
            && (Object.hasOwn(value, '@reference') || Object.values(value).some(hasReference));
    }
    if (!hasReference(model)) return;
    const ordered: WireNode[] = [];
    const objects = new Map<object, WireNode>();
    function visit(value: unknown, path: string, parent: object | undefined, step: string, repeated: boolean): void {
        const node = { value, path, parent, step, repeated };
        ordered.push(node);
        if (value == null || typeof value !== 'object' || '@reference' in value) return;
        objects.set(value, node);
        for (const [name, child] of Object.entries(value)) {
            if (name.startsWith('@') || name === '$') continue;
            if (Array.isArray(child)) {
                child.forEach((item, index) => {
                    const field = index ? `${name}[${index + 1}]` : name;
                    visit(item, path + '/' + field, value, field, true);
                });
            } else visit(child, path + '/' + name, value, name, false);
        }
    }
    visit(model, root, undefined, root, false);
    const written = new Map<string, WireNode | undefined>();
    for (const node of ordered) {
        const value = node.value;
        if (value != null && typeof value === 'object' && '@reference' in value) {
            const address = typeof value['@reference'] === 'string' && xstreamReferencePath(node.path, value['@reference']);
            written.set(node.path, reference(value, node.path, address ? written.get(address) : undefined, objects, written));
        } else written.set(node.path, node);
    }
}

/** Index native references against their actual wire positions. XStream can
    reference an ancestor or a previously written value, including an alias. */
export function xstreamReferenceTargets(root: string, model: unknown): Map<object, unknown> {
    const targets = new Map<object, unknown>();
    walkReferences(root, model, (holder, _path, target) => {
        targets.set(holder, target?.value);
        return target;
    });
    return targets;
}

/** Capture native object identity once, including new references brought in by an import or copy. */
export function bindXStreamReferences(root: string, model: unknown, bindings?: Bindings): Bindings | undefined {
    walkReferences(root, model, (holder, _path, target) => {
        const bound = bindings?.get(holder);
        if (bound) return bound;
        if (target) (bindings ??= new WeakMap()).set(holder, target);
        return target;
    });
    return bindings;
}

function relativePath(from: string, to: string): string {
    const start = from.split('/'), end = to.split('/');
    let shared = 0;
    while (shared < start.length && shared < end.length && start[shared] === end[shared]) shared++;
    return [...Array(start.length - shared).fill('..'), ...end.slice(shared)].join('/') || '.';
}

function sameWireValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const entries = Object.entries(a);
    return entries.length === Object.keys(b).length && entries.every(([key, value]) =>
        Object.hasOwn(b, key) && sameWireValue(value, (b as Record<string, unknown>)[key]));
}

/** Stage all path changes before applying them. A valid ordinal can now name
    another connector, and XStream cannot refer to a target written later. */
export function rebaseXStreamReferences(root: string, model: unknown, bindings: Bindings | undefined): void {
    if (!bindings) return;
    const changes = new Map<ReferenceHolder, string>();
    const replacements = new Map<ReferenceHolder, WireNode>();
    walkReferences(root, model, (holder, path, target, objects, written) => {
        const bound = bindings.get(holder);
        if (!bound) return target;
        const object = bound.value != null && typeof bound.value === 'object';
        let current = object ? objects.get(bound.value as object) : undefined;
        if (!current && bound.parent && (!object || !bound.repeated)) {
            // A panel may replace a field by an equivalent wire object. Its
            // owning object and field still distinguish it from another sender.
            const parent = objects.get(bound.parent);
            const replacement = parent && written.get(parent.path + '/' + bound.step);
            if (replacement?.parent === bound.parent && replacement.step === bound.step
                && sameWireValue(bound.value, replacement.value)) current = replacement;
        }
        if (!current || !written.has(current.path)) {
            throw new Error('A referenced channel setting was removed or moved after the setting that uses it. Restore its original owner or move it earlier, then save again.');
        }
        if (current !== target) changes.set(holder, relativePath(path, current.path));
        if (bound.value !== current.value) replacements.set(holder, current);
        return current;
    });
    for (const [holder, path] of changes) holder['@reference'] = path;
    for (const [holder, node] of replacements) bindings.set(holder, node);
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
