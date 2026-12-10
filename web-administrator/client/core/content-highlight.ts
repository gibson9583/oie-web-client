/*
 * Message content highlighting — XML / JSON / HL7 v2 syntax highlighting and
 * pretty-printing for the message browser, rendered as plain DOM (no build
 * step, air-gapped). Ported from oie-browser's React highlighters.
 *
 * HL7 fields carry a `data-tooltip` naming the field (e.g. "PID-5 · Patient
 * Name"). Names come from the engine's serializer sidecar when available (a
 * nodeName→description map, the same one used by the transformer message tree).
 * Without the sidecar the tooltip degrades to the path only (e.g. "PID-5").
 */

/** What the highlighter can render (auto-detected when not told). */
export type ContentKind = 'xml' | 'json' | 'hl7v2' | 'text';

/** HL7 nodeName → field-name map from the engine's serializer sidecar. */
export type Hl7Descriptions = Record<string, string>;

/* ---- helpers ---------------------------------------------------------------- */

export function normalizeLineEndings(s: unknown): string {
    return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

const span = (cls: string, text: string, tooltip?: string): HTMLSpanElement => {
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    if (tooltip) el.setAttribute('data-tooltip', tooltip);
    return el;
};

/* ---- type detection --------------------------------------------------------- */

export function hl7Header(text: string) {
    if (!/^(?:MSH|FHS|BHS)\S/i.test(text)) return null;
    const fieldSeparator = text[3];
    const end = text.indexOf(fieldSeparator, 4);
    if (end < 7 || end > 9) return null;
    const encodingCharacters = text.slice(4, end);
    if (/[\r\n]/.test(encodingCharacters)) return null;
    return { fieldSeparator, encodingCharacters, fieldsStart: end + 1 };
}

export function detectType(text: unknown, dataType?: string | null): ContentKind {
    const dt = String(dataType || '').toUpperCase();
    if (dt.includes('HL7V2') || dt === 'HL7') return 'hl7v2';
    if (dt === 'XML' || dt.includes('HL7V3')) return 'xml';
    if (dt === 'JSON') return 'json';
    const t = normalizeLineEndings(text).trimStart();
    if (!t) return 'text';
    if (t.startsWith('<')) return 'xml';
    if (t.startsWith('{') || t.startsWith('[')) return 'json';
    // ER7: a 3-char segment name followed by a field separator.
    if (hl7Header(t)
        || /^MSH[|^]/.test(t) || /^[A-Z][A-Z0-9]{2}[|\r\n]/.test(t)) return 'hl7v2';
    return 'text';
}

/* ---- pretty-print ----------------------------------------------------------- */

export function prettyPrintXml(xml: string): string {
    let indent = 0;
    return String(xml).replace(/>\s*</g, '>\n<').split('\n').map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '';
        if (trimmed.startsWith('</')) indent = Math.max(0, indent - 1);
        const result = '  '.repeat(indent) + trimmed;
        if (trimmed.startsWith('<') && !trimmed.startsWith('</') && !trimmed.endsWith('/>') && !trimmed.includes('</')) {
            indent++;
        }
        return result;
    }).join('\n');
}

export function prettyPrintJson(json: string): string {
    try { return JSON.stringify(JSON.parse(json), null, 2); } catch { return json; }
}

/* ---- XML highlighter -------------------------------------------------------- */

const XML_RE = /(<!--[\s\S]*?-->)|(<!\[CDATA\[[\s\S]*?\]\]>)|(<\/?)([\w:.!-]+)((?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?>)|([^<]+)/g;
const ATTR_RE = /([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g;

function pushAttrs(out: Node[], attrStr: string): void {
    let last = 0; ATTR_RE.lastIndex = 0; let m: RegExpExecArray | null;
    while ((m = ATTR_RE.exec(attrStr)) !== null) {
        if (m.index > last) out.push(document.createTextNode(attrStr.slice(last, m.index)));
        out.push(span('tok-xml-attr', m[1]));
        out.push(document.createTextNode(m[2]));
        out.push(span('tok-xml-attrval', m[3]));
        last = m.index + m[0].length;
    }
    if (last < attrStr.length) out.push(document.createTextNode(attrStr.slice(last)));
}

function highlightXml(xml: string, out: Node[]): void {
    let last = 0; XML_RE.lastIndex = 0; let m: RegExpExecArray | null;
    while ((m = XML_RE.exec(xml)) !== null) {
        if (m.index > last) out.push(document.createTextNode(xml.slice(last, m.index)));
        const [full, comment, cdata, bracket, tagName, attrs, close, text] = m;
        if (comment) out.push(span('tok-xml-comment', comment));
        else if (cdata) out.push(span('tok-xml-bracket', cdata));
        else if (bracket && tagName) {
            out.push(span('tok-xml-bracket', bracket));
            out.push(span('tok-xml-tag', tagName));
            if (attrs) pushAttrs(out, attrs);
            if (close) out.push(span('tok-xml-bracket', close));
        } else if (text) out.push(document.createTextNode(text));
        else out.push(document.createTextNode(full));
        last = m.index + full.length;
    }
    if (last < xml.length) out.push(document.createTextNode(xml.slice(last)));
}

/* ---- JSON highlighter ------------------------------------------------------- */

const JSON_RE = /("(?:[^"\\]|\\.)*")\s*:|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b|(true|false|null)\b|([{}[\],:])/g;

function highlightJson(json: string, out: Node[]): void {
    const lines = json.split('\n');
    for (let i = 0; i < lines.length; i++) {
        if (i > 0) out.push(document.createTextNode('\n'));
        const line = lines[i];
        let last = 0; JSON_RE.lastIndex = 0; let m: RegExpExecArray | null;
        while ((m = JSON_RE.exec(line)) !== null) {
            if (m.index > last) out.push(document.createTextNode(line.slice(last, m.index)));
            const [full, key, str, num, bool, bracket] = m;
            if (key) { out.push(span('tok-json-key', key)); out.push(document.createTextNode(':')); }
            else if (str) out.push(span('tok-json-string', str));
            else if (num) out.push(span('tok-json-number', num));
            else if (bool) out.push(span('tok-json-bool', bool));
            else if (bracket) out.push(span('tok-json-bracket', bracket));
            else out.push(document.createTextNode(full));
            last = m.index + full.length;
        }
        if (last < line.length) out.push(document.createTextNode(line.slice(last)));
    }
}

/* ---- HL7 v2 highlighter ----------------------------------------------------- */

/** Delimiters in wire order; headers can change them within a batch. */
export function hl7Encoding(line: string, previous = '|^~\\&'): string {
    return /^(MSH|BHS|FHS)/.test(line) && line.length >= 8 ? line.slice(3, 8) : previous;
}

export interface Hl7Token {
    startIndex: number;
    scopes: string;
    field?: string;
}

/** Shared, lossless line tokenizer for the message browser and Monaco. */
export function tokenizeHl7Line(line: string, encoding = '|^~\\&'): Hl7Token[] {
    const [sep, component, repetition, , subcomponent] = encoding;
    if (!/^[A-Z][A-Z\d]{2}/.test(line) || (line.length > 3 && line[3] !== sep)) return [{ startIndex: 0, scopes: '' }];
    const segment = line.slice(0, 3), tokens: Hl7Token[] = [{ startIndex: 0, scopes: 'hl7-seg' }];
    let offset = 3, field = 0, comp = 1;
    if (/^(MSH|BHS|FHS)$/.test(segment) && line.length > 3) {
        tokens.push({ startIndex: 3, scopes: 'hl7-sep' });
        if (line.length > 4) tokens.push({ startIndex: 4, scopes: 'hl7-field', field: `${segment}.2.1` });
        const end = line.indexOf(sep, 4);
        offset = end < 0 ? line.length : end;
        field = 2;
    }
    while (offset < line.length) {
        const char = line[offset];
        if ([sep, component, repetition, subcomponent].includes(char)) {
            tokens.push({ startIndex: offset++, scopes: 'hl7-sep' });
            if (char === sep) { field++; comp = 1; }
            else if (char === component) comp++;
            else if (char === repetition) comp = 1;
        } else {
            tokens.push({ startIndex: offset, scopes: 'hl7-field', field: `${segment}.${field}.${comp}` });
            do offset++;
            while (offset < line.length && ![sep, component, repetition, subcomponent].includes(line[offset]));
        }
    }
    return tokens;
}

export function hl7FieldName(field: string, descriptions?: Hl7Descriptions | null): string | undefined {
    const name = descriptions?.[field] || descriptions?.[field.slice(0, field.lastIndexOf('.'))];
    return typeof name === 'string' ? name : undefined;
}

export function hl7Tooltip(field: string, descriptions?: Hl7Descriptions | null): string {
    const path = field.replace('.', '-').replace(/\.1$/, '');
    const name = hl7FieldName(field, descriptions);
    return name ? `${path} · ${name}` : path;
}

function highlightHl7(hl7: string, descriptions: Hl7Descriptions | null | undefined, out: Node[]): void {
    const lines = hl7.split('\n');
    let encoding = hl7Encoding('');
    for (let i = 0; i < lines.length; i++) {
        if (i > 0) out.push(document.createTextNode('\n'));
        const line = lines[i];
        encoding = hl7Encoding(line, encoding);
        const tokens = tokenizeHl7Line(line, encoding);
        tokens.forEach((token, index) => {
            const text = line.slice(token.startIndex, tokens[index + 1]?.startIndex);
            out.push(token.scopes ? span(`tok-${token.scopes}`, text, token.field ? hl7Tooltip(token.field, descriptions) : undefined) : document.createTextNode(text));
        });
    }
}

/* ---- public render ---------------------------------------------------------- */

/**
 * Highlight `text` into the given <pre> element (cleared first).
 *   type        'xml' | 'json' | 'hl7v2' | 'text' (default: auto-detect)
 *   format      pretty-print XML/JSON before highlighting
 *   descriptions HL7 nodeName → field-name map from the sidecar (optional)
 */
export function renderHighlighted(preEl: HTMLElement, text: unknown, { type, dataType, format = false, descriptions = null }: {
    type?: ContentKind;
    dataType?: string | null;
    format?: boolean;
    descriptions?: Hl7Descriptions | null;
} = {}): ContentKind {
    while (preEl.firstChild) preEl.removeChild(preEl.firstChild);
    let body = normalizeLineEndings(text);
    const kind = type || detectType(body, dataType);
    if (format && kind === 'xml') body = prettyPrintXml(body);
    else if (format && kind === 'json') body = prettyPrintJson(body);

    const out: Node[] = [];
    if (kind === 'xml') highlightXml(body, out);
    else if (kind === 'json') highlightJson(body, out);
    else if (kind === 'hl7v2') highlightHl7(body, descriptions, out);
    else out.push(document.createTextNode(body));

    const frag = document.createDocumentFragment();
    for (const n of out) frag.appendChild(n);
    preEl.appendChild(frag);
    return kind;
}
