/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export function toXStreamXml(root: string, body: unknown, model: string): string {
    const escape = (value: unknown) => {
        const text = String(value ?? '');
        if (/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/u.test(text)) throw new Error(`This ${model} contains a character the engine cannot reload.`);
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/[\t\n\r]/g, c => `&#${c.charCodeAt(0)};`);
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
