/* Shared XML/JSON nodes and field rows for the transformer and message browser. */

import { hl7Header } from '../core/content-highlight.js';

const SEGMENT_NAME = /^[A-Z][A-Z0-9]{2}$/i;
const DELIMITER_ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

function decodeSegmentDelimiter(value: string) {
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) return value.slice(1, -1);
    // OIE's StringUtil.unescape accepts standard escapes and hexadecimal bytes.
    return value.replace(/\\([bfnrt])/g, (_, name: string) => DELIMITER_ESCAPES[name])
        .replace(/0x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function countFramedSegments(text: string, separator: string, delimiter: string) {
    if (!delimiter) return 0;
    // The non-strict OIE reader splits on each character in segmentDelimiter.
    const chars = delimiter.split('').map(char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    const segments = text.split(new RegExp(`[${chars.join('')}]+`)).map(part => part.trimStart()).filter(Boolean);
    const valid = segments.every(segment =>
        SEGMENT_NAME.test(segment.slice(0, 3)) && (segment[3] === separator || segment.length === 3));
    return valid ? segments.length : 0;
}

function mshVersionStart(text: string, separator: string, fieldsStart: number) {
    if (text.slice(0, 3).toUpperCase() !== 'MSH') return fieldsStart;
    // The header parser leaves the cursor at MSH.3. A recognizable MSH.12
    // gives us evidence that earlier values belong to this header.
    let start = fieldsStart;
    for (let field = 3; field < 12; field++) {
        const end = text.indexOf(separator, start);
        if (end < 0) return fieldsStart;
        start = end + 1;
    }
    return /^\d+\.\d+/.test(text.slice(start)) && !/[\r\n]/.test(text.slice(0, start))
        ? start : fieldsStart;
}

export function storedHl7Framing(body: string, configured?: string, convertLineBreaks = false) {
    const text = body.trim();
    const header = hl7Header(text);
    const fallback = { segmentDelimiter: configured, convertLineBreaks, inferred: false };
    // The OIE reader uses the standard field separator for headerless segments.
    if (!header && (!SEGMENT_NAME.test(text.slice(0, 3)) || text[3] !== '|')) return fallback;

    const configuredChars = decodeSegmentDelimiter(configured ?? '\\r');
    const { fieldSeparator: separator, encodingCharacters: encoding, fieldsStart } =
        header ?? { fieldSeparator: '|', encodingCharacters: '^~\\&', fieldsStart: 4 };
    // Match the engine's input normalization when checking the saved settings.
    // Send the original payload to the serializer.
    const normalized = convertLineBreaks ? text.replace(/\r\n?|\n/g, () => configuredChars) : text;
    const configuredSegments = countFramedSegments(normalized, separator, configuredChars);
    // Preserve confirmed line framing even when an ordinary field ends in "-ABC".
    if (configuredSegments > 1 && /^[\r\n]+$/.test(configuredChars)) return fallback;

    const versionStart = header ? mshVersionStart(text, separator, fieldsStart) : fieldsStart;
    const configuredBoundary = (delimiter: string) => configuredChars.includes(delimiter)
        || (convertLineBreaks && (delimiter === '\r' || delimiter === '\n'));
    const observed = new Set<string>();
    // A segment boundary precedes a three-character ID and the header's field
    // separator. Ignore punctuation that HL7 itself uses within fields.
    for (let field = text.indexOf(separator, fieldsStart); field >= 0; field = text.indexOf(separator, field + 1)) {
        const start = field - 3;
        if (start < fieldsStart || !SEGMENT_NAME.test(text.slice(start, field))) continue;
        let delimiter = text[start - 1];
        if (delimiter === '\n' && text[start - 2] === '\r') delimiter = '\r';
        // A headerless single segment has no evidence for an unconfigured
        // printable delimiter. Its values can contain segment-shaped suffixes.
        if (!header && configuredSegments === 1 && !/[\x00-\x1f\x7f]/.test(delimiter)) continue;
        if (delimiter !== separator && !encoding.includes(delimiter)
            && (configuredBoundary(delimiter) || (start > versionStart && /[^A-Z0-9 ]/i.test(delimiter)))) observed.add(delimiter);
    }

    if (configuredSegments > 1) {
        // The current custom delimiter can split an old field into something
        // that also looks like a segment. Refuse to choose between viable splits.
        const competingBoundary = [...observed].some(delimiter =>
            !configuredBoundary(delimiter) && countFramedSegments(text, separator, delimiter) > 1);
        return competingBoundary ? null : fallback;
    }
    if (!observed.size && configuredSegments === 1) return fallback;

    const inferred = [...observed].join('');
    if ((observed.size === 1 || inferred === '\r\n' || inferred === '\n\r')
        && countFramedSegments(text, separator, inferred) > 1) {
        const segmentDelimiter = inferred.replace(/[\x00-\x1f\x7f]/g,
            char => '0x' + char.charCodeAt(0).toString(16).padStart(2, '0'));
        return { segmentDelimiter, convertLineBreaks: false, inferred: true };
    }
    // A stored message does not carry the delimiter configuration it used.
    // Leave the payload in Text when different interpretations fit the wire.
    return null;
}

interface MessageTreeNode {
    label: string;
    name: string;
    desc: string;
    value: string | null;
    accessor: string;
    children: MessageTreeNode[];
    index?: number;
}

export interface MessageTreeRow {
    key: string;
    node: MessageTreeNode;
    source: MessageTreeNode;
    children: MessageTreeRow[];
    field: string;
    desc: string;
    value: string | null;
    joined: boolean;
    empty: boolean;
    group: boolean;
    count?: { filled: number; total: number };
}

interface Hl7Separators {
    component: string;
    subcomponent: string;
}

function escapeKey(key: string) {
    return String(key).replace(/\\/g, '\\\\').replace(/'/g, '\\\'');
}

function xmlElementNode(element: Element, accessor: string, descriptions: Record<string, unknown> | null): MessageTreeNode {
    const children: MessageTreeNode[] = [];
    for (const attr of element.attributes) {
        children.push({
            label: `@${attr.name}`, name: `@${attr.name}`, desc: '', value: attr.value,
            accessor: `${accessor}['@${escapeKey(attr.name)}'].toString()`, children: []
        });
    }
    const childElements = [...element.children];
    const counts: Record<string, number> = Object.create(null);
    for (const child of childElements) counts[child.tagName] = (counts[child.tagName] || 0) + 1;
    const seen: Record<string, number> = Object.create(null);
    for (const child of childElements) {
        const index = seen[child.tagName] || 0;
        seen[child.tagName] = index + 1;
        let childAcc = `${accessor}['${escapeKey(child.tagName)}']`;
        if (counts[child.tagName] > 1) childAcc += `[${index}]`;
        const node = xmlElementNode(child, childAcc, descriptions);
        if (counts[child.tagName] > 1) node.index = index;
        children.push(node);
    }
    const directText = Array.from(element.childNodes)
        .filter(node => node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE)
        .map(node => node.nodeValue).join('');
    const text = childElements.length && !directText.trim() ? null : directText;
    // Overlay the engine vocabulary description on the display label only;
    // the accessor stays the raw node name (matches the Swing tree).
    const description = descriptions && Object.hasOwn(descriptions, element.tagName) ? descriptions[element.tagName] : null;
    const desc = typeof description === 'string' ? description : '';
    const label = desc ? `${element.tagName} (${desc})` : element.tagName;
    return { label, name: element.tagName, desc, value: text, accessor: `${accessor}.toString()`, children };
}

export function xmlTree(text: string, varName: string, meta?: Record<string, unknown> | null) {
    const doc = new DOMParser().parseFromString(text, 'text/xml');
    if (doc.getElementsByTagNameNS('http://www.mozilla.org/newlayout/xml/parsererror.xml', 'parsererror').length
        || doc.getElementsByTagNameNS('http://www.w3.org/1999/xhtml', 'parsererror').length
        || !doc.documentElement) throw new Error('Invalid XML');
    // The E4X root element is the msg/tmp variable itself.
    const descriptions = meta?.descriptions as Record<string, unknown> | undefined;
    const root = xmlElementNode(doc.documentElement, varName, descriptions ?? null);
    // Label the root with the message type/version/description (e.g.
    // "OML-O21 (2.5.1) (Laboratory Order)") while keeping its accessor.
    if (typeof meta?.root === 'string' && meta.root) root.label = meta.root;
    return [root];
}

function jsonValueNode(label: string, value: unknown, accessor: string): MessageTreeNode {
    if (Array.isArray(value)) {
        return {
            label, name: label, desc: '', value: null, accessor,
            children: value.map((item, i) => jsonValueNode(`[${i}]`, item, `${accessor}[${i}]`))
        };
    }
    if (value && typeof value === 'object') {
        return {
            label, name: label, desc: '', value: null, accessor,
            children: Object.entries(value).map(([key, val]) =>
                jsonValueNode(key, val, `${accessor}['${escapeKey(key)}']`))
        };
    }
    return { label, name: label, desc: '', value: value === null ? 'null' : String(value), accessor, children: [] };
}

export function jsonTree(text: string, varName: string) {
    // The row model stores display strings. Keep the original numeric token
    // when the browser supplies it, including identifiers beyond MAX_SAFE_INTEGER.
    const value = JSON.parse(text, (_key, item, context?: { source?: string }) =>
        typeof item === 'number' ? context?.source ?? item : item);
    return [jsonValueNode(varName, value, varName)];
}

function isEmptyNode(node: MessageTreeNode): boolean {
    return (node.value == null || node.value === '') && node.children.every(isEmptyNode);
}

// The component and subcomponent separators from MSH.2 (HL7 v2).
function hl7Separators(root: MessageTreeNode): Hl7Separators {
    const msh = root.children.find(c => c.name === 'MSH');
    const enc = String(msh?.children.find((c: any) => c.name === 'MSH.2')?.value || '^~\\&');
    return { component: enc[0] || '^', subcomponent: enc[3] || '&' };
}

// Children named after their parent (PID.5 → PID.5.1) — the non-strict HL7 v2
// layout. The strict parser names components by data type (XPN.1) instead.
function numberedChildren(node: MessageTreeNode) {
    return node.children.length > 0 && node.children.every(c => c.name.startsWith(`${node.name}.`));
}

// A field or component value joined with the message's own separators.
function joinedValue(node: MessageTreeNode, seps: Hl7Separators | null): string | null {
    const sep = seps && numberedChildren(node) && [null, seps.component, seps.subcomponent][node.name.split('.').length - 1];
    if (!sep) return null;
    const parts: string[] = [];
    let previousPosition = 0;
    for (const child of node.children) {
        const position = Number(child.name.slice(node.name.length + 1));
        // Keep the component rows without rendering a huge gap for arbitrary XML.
        if (!Number.isInteger(position) || position < 1 || position > 10_000) return null;
        const missing = Math.max(0, position - previousPosition - 1);
        const value = child.value ?? joinedValue(child, seps);
        if (value === null && child.children.length) return null;
        parts.push(sep.repeat(missing) + (value ?? ''));
        previousPosition = position;
    }
    return parts.join(sep);
}

// The non-strict HL7 v2 serializer stores every simple field as a lone `.1`
// component. Such a field is one row that reads, drags and maps that component.
// Segments (no dot) and strict-parser components (HD.1) keep their own rows.
function treeRow(node: MessageTreeNode, key: string, seps: Hl7Separators | null, top: boolean): MessageTreeRow {
    const only = seps && node.name.includes('.') && node.children.length === 1 ? node.children[0] : null;
    const source = only && !only.children.length && only.name === `${node.name}.1` ? only : node;
    const children = source === node ? node.children.map((c, i) => treeRow(c, `${key}/${i}`, seps, false)) : [];
    const joined = source.value == null && source.children.length ? joinedValue(source, seps) : null;
    const row: MessageTreeRow = {
        key, node, source, children,
        field: node.index == null ? node.name : `${node.name}[${node.index}]`,
        desc: node.desc || source.desc || '',
        value: joined ?? source.value,
        joined: joined != null,
        empty: isEmptyNode(node),
        group: top && children.length > 0
    };
    if (row.group && seps && numberedChildren(node)) row.count = { filled: children.filter(c => !c.empty).length, total: children.length };
    return row;
}

export function messageRows(root: MessageTreeNode, side: string, hl7: boolean) {
    const seps = hl7 ? hl7Separators(root) : null;
    const nodes = root.children.length && root.value == null ? root.children : [root];
    return nodes.map((node, i) => treeRow(node, `${side}/${i}`, seps, true));
}

export function branchKeys(rows: MessageTreeRow[], out = new Set<string>()) {
    for (const r of rows) {
        if (r.children.length) { out.add(r.key); branchKeys(r.children, out); }
    }
    return out;
}

export function rowText(row: MessageTreeRow) {
    return `${row.field} ${row.desc} ${row.value ?? ''}`.toLowerCase();
}
