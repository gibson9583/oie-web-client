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
            if (!parts.length) return undefined;
            parts.pop();
        } else if (step !== '.') {
            parts.push(step.replace(/\[1\]$/, ''));
        }
    }
    return parts.join('/');
}

/** Index native references against their actual wire positions. XStream can
    reference an ancestor or a previously written value, including an alias. */
export function xstreamReferenceTargets(root: string, model: unknown): Map<object, unknown> {
    const targets = new Map<object, unknown>();
    function hasReference(value: unknown): boolean {
        return value != null && typeof value === 'object'
            && (Object.hasOwn(value, '@reference') || Object.values(value).some(hasReference));
    }
    if (!hasReference(model)) return targets;
    const written = new Map<string, unknown>();
    function visit(value: unknown, path: string): void {
        if (value != null && typeof value === 'object' && '@reference' in value) {
            const address = typeof value['@reference'] === 'string' && xstreamReferencePath(path, value['@reference']);
            const target = address ? written.get(address) : undefined;
            targets.set(value, target);
            written.set(path, target);
            return;
        }
        written.set(path, value);
        if (value == null || typeof value !== 'object') return;
        for (const [name, child] of Object.entries(value)) {
            if (name.startsWith('@') || name === '$') continue;
            const childPath = path + '/' + name;
            if (Array.isArray(child)) {
                child.forEach((item, index) => visit(item, index ? `${childPath}[${index + 1}]` : childPath));
            } else visit(child, childPath);
        }
    }
    visit(model, root);
    return targets;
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
