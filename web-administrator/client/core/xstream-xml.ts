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

// JSON groups repeated tags, which cannot represent interleaved collection types.
export const orderedXStreamChildren = new WeakMap<object, Array<[string, unknown]>>();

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
        const children = value && typeof value === 'object' ? orderedXStreamChildren.get(value) : undefined;
        const text = value && typeof value === 'object'
            ? (children ?? entries.filter(([key]) => !key.startsWith('@'))).map(([key, child]) => key === '$' ? escape(child) : xml(key, child)).join('') : escape(value);
        return `<${name(tag)}${attributes}>${text}</${tag}>`;
    };
    return xml(root, body);
}
