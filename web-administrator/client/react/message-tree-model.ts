/* Shared XML/JSON nodes and field rows for the transformer and message browser. */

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
