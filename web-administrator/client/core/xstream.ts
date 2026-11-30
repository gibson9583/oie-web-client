/*
 * XStream-JSON decoding for engine REST data.
 *
 * The engine's REST API serializes Java objects with XStream and converts the
 * XML to JSON (Staxon). What the browser receives is therefore a *structural*
 * encoding of Java objects — typed scalar wrappers ({int:5}), collections
 * ({list:{string:[...]}}), maps ({entry:[...]} or custom-serialized forms),
 * @class/@reference attributes — not clean domain JSON.
 *
 * This module is the single place that turns those shapes into the values and
 * display strings the Swing client shows. `toDisplayString` is a faithful port
 * of the engine's StringUtil.valueOf (server/.../util/StringUtil.java):
 *   - Object[]                -> "[a, b, c]"   (Arrays.toString)
 *   - Map                     -> "{k=v, k=v}"  (recursive valueOf)
 *   - Response                -> "STATUS: statusMessage"
 *   - everything else         -> String.valueOf
 *
 * Add new XStream quirks HERE (with a fixture in xstream.test.js) rather than in
 * any individual view, so every screen benefits at once.
 */

/* An XStream-encoded node as it reaches the browser: shapes are only knowable
   by inspection, so everything here narrows from `unknown` at the boundary. */
import { parseMessageDocument } from './message-xml.js';

type XNode = Record<string, unknown>;

const XSTREAM_SCALARS = new Set(['string', 'int', 'long', 'short', 'byte', 'double', 'float', 'boolean', 'char', 'date', 'null', 'big-decimal', 'big-int']);
const XSTREAM_COLLECTIONS = new Set(['list', 'linked-list', 'array-list', 'set', 'linked-hash-set', 'sorted-set', 'tree-set']);
const XSTREAM_MAPS = new Set(['map', 'linked-hash-map', 'hash-map', 'tree-map', 'sorted-map', 'concurrent-hash-map', 'properties']);

// Coerce a single-or-array XStream child into an array (no key unwrapping).
const asList = (v: unknown): unknown[] => (v === null || v === undefined || v === '') ? [] : (Array.isArray(v) ? v : [v]);
const toArray = (x: unknown): unknown[] => x === undefined ? [] : (Array.isArray(x) ? x : [x]);

// Expand a collection's inner node ({string:[a,b]} / {string:a} / "") into an
// array of element nodes that toDisplayString can render.
function collItems(inner: unknown): unknown[] {
    if (inner === '' || inner === null || inner === undefined) return [];
    if (Array.isArray(inner)) return inner;
    if (typeof inner === 'object') {
        const node = inner as XNode;
        const ks = Object.keys(node).filter(k => !k.startsWith('@'));
        if (ks.length === 1) {
            const val = node[ks[0]];
            return Array.isArray(val) ? val.map(x => ({ [ks[0]]: x })) : [{ [ks[0]]: val }];
        }
    }
    return [inner];
}

/* Custom-serialized map (Java writeObject form, e.g. a CaseInsensitiveMap of
   response headers). XStream emits the serialization stream's values grouped by
   type, so for a Map<String,List<...>> the keys land in `string[]` and the
   values in `list[]` (parallel); a Map<String,String> interleaves key,value in
   `string[]`. Rendered "{k=v, ...}" like the map's toString. */
function formatCustomMap(inner: unknown): string | null {
    if (!inner || typeof inner !== 'object') return null;
    const node = inner as XNode;
    const strings = toArray(node.string);
    const lists = toArray(node.list);
    const ints = toArray(node.int);
    const size = ints.length ? Number(ints[ints.length - 1]) : null;
    let parts: unknown[];
    if (lists.length && strings.length === lists.length) {
        parts = strings.map((k, i) => `${k}=${toDisplayString({ list: lists[i] })}`);
    } else if (size != null && strings.length === size * 2) {
        parts = [];
        for (let i = 0; i + 1 < strings.length; i += 2) parts.push(`${strings[i]}=${strings[i + 1]}`);
    } else if (strings.length && !lists.length) {
        parts = strings.slice();
    } else {
        return null;
    }
    return '{' + parts.join(', ') + '}';
}

// "key=value, ..." for an XStream <map> node ({entry:[...]}), Java toString style.
function formatEntryMap(node: unknown): string {
    if (!node || typeof node !== 'object' || (node as XNode).entry === undefined) return '{}';
    const parts: string[] = [];
    for (const entry of asList((node as XNode).entry)) {
        if (!entry || typeof entry !== 'object') continue;
        const pair = parseMapEntry(entry as XNode);
        if (pair) parts.push(`${pair[0]}=${pair[1]}`);
    }
    return '{' + parts.join(', ') + '}';
}

/** Render one XStream-encoded value the way the engine's StringUtil.valueOf does. */
export function toDisplayString(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'object') return String(v);
    const node = v as XNode;
    // Custom-serialized map (response headers etc.) -> "{k=v, ...}".
    const cls = node['@class'];
    if (node['@serialization'] === 'custom' && typeof cls === 'string' && /map/i.test(cls) && node[cls]) {
        const m = formatCustomMap(node[cls]);
        if (m != null) return m;
    }
    const keys = Object.keys(node).filter(k => !k.startsWith('@'));
    if (!keys.length) return '';
    // Response object: rendered like its toString — "STATUS: statusMessage".
    if (keys.includes('status') && (keys.includes('statusMessage') || keys.includes('message'))) {
        const sm = node.statusMessage;
        return String(node.status ?? '') + (sm ? ': ' + String(sm) : '');
    }
    if (keys.length === 1) {
        const type = keys[0];
        const inner = node[type];
        if (type === 'entry') return formatEntryMap(node);
        if (XSTREAM_SCALARS.has(type)) return inner == null ? '' : String(inner);
        if (XSTREAM_COLLECTIONS.has(type)) return '[' + collItems(inner).map(toDisplayString).join(', ') + ']';
        if (XSTREAM_MAPS.has(type)) return formatEntryMap(inner);
        // Object-type wrapper (e.g. <response>, a fully-qualified class) -> recurse.
        if (inner && typeof inner === 'object') return toDisplayString(inner);
        return inner == null ? '' : String(inner);
    }
    if (keys.includes('entry')) return formatEntryMap(node);
    try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
}

/** Unwrap a MapContent value to its <map> node, descending single-key wrappers. */
export function mapNode(mc: unknown): unknown {
    let cur: unknown = (mc && typeof mc === 'object' && (mc as XNode).content !== undefined) ? (mc as XNode).content : mc;
    for (let i = 0; i < 5 && cur && typeof cur === 'object' && (cur as XNode).entry === undefined; i++) {
        const keys = Object.keys(cur).filter(k => !k.startsWith('@'));
        if (keys.length !== 1) break;
        cur = (cur as XNode)[keys[0]];
    }
    return cur;
}

// One entry node -> [key, value] (value rendered Java-toString style).
function parseMapEntry(entry: XNode): [string, string] | null {
    const pairs = Object.entries(entry).filter(([k]) => !k.startsWith('@'));
    if (!pairs.length) return null;
    // Two strings collapse to {string:[key,value]}.
    if (pairs.length === 1 && pairs[0][0] === 'string' && Array.isArray(pairs[0][1])) {
        return [String(pairs[0][1][0] ?? ''), toDisplayString(pairs[0][1][1])];
    }
    // First child is the key; the second (with its type wrapper) is the value.
    const k0 = pairs[0];
    const key = (k0[1] && typeof k0[1] === 'object') ? toDisplayString({ [k0[0]]: k0[1] }) : String(k0[1] ?? '');
    const value = pairs.length >= 2 ? toDisplayString({ [pairs[1][0]]: pairs[1][1] }) : '';
    return [key, value];
}

/** [key, value] pairs from a MapContent value, values rendered Java-toString style. */
export function mappingEntries(mc: unknown): Array<[string, string]> {
    const node = mapNode(mc);
    if (!node || typeof node !== 'object' || (node as XNode).entry === undefined) return [];
    const out: Array<[string, string]> = [];
    for (const entry of asList((node as XNode).entry)) {
        if (!entry || typeof entry !== 'object') continue;
        const pair = parseMapEntry(entry as XNode);
        if (pair) out.push(pair);
    }
    return out;
}

/** Decode a Map<String, Object> ({entry:[{string:key, <class>:{...}}]}) into a
    null-prototype name -> object record. Accepts the map with or without its
    root key; an empty map ("" / null / {}) decodes to an empty record. */
export function mapObjects(raw: unknown): Record<string, XNode> {
    const out: Record<string, XNode> = Object.create(null);
    const node = mapNode(raw);
    if (!node || typeof node !== 'object') return out;
    for (const item of asList((node as XNode).entry)) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const entry = item as XNode;
        const key = entry.string;
        if (typeof key !== 'string' && typeof key !== 'number' && typeof key !== 'boolean') continue;
        const value = Object.entries(entry).find(([k, v]) => k !== 'string' && !k.startsWith('@')
            && v && typeof v === 'object' && !Array.isArray(v));
        if (value) out[String(key)] = value[1] as XNode;
    }
    return out;
}

/** Keep message IDs exact through links, including values beyond JS's safe integers. */
export function messageIdString(value: unknown): string | null {
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const id = String(value);
    return /^[1-9]\d*$/.test(id) && (id.length < 19 || (id.length === 19 && id <= '9223372036854775807')) ? id : null;
}

type SourceMessageReference = { channelId: string; messageId: string };

function referenceScalar(value: unknown, types: string[]): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const keys = Object.keys(value).filter(k => !k.startsWith('@'));
    return keys.length === 1 && types.includes(keys[0]) && !('@reference' in value) ? (value as XNode)[keys[0]] : null;
}

function sourceReference(channel: unknown, message: unknown): SourceMessageReference | null {
    const channelId = referenceScalar(channel, ['string']);
    const messageId = messageIdString(referenceScalar(message, ['long', 'int', 'string']));
    return typeof channelId === 'string' && channelId !== '' && channelId.trim() === channelId && messageId
        ? { channelId, messageId } : null;
}

function referenceList(value: unknown): unknown[] | null {
    const inner = referenceScalar(value, ['list', 'array-list', 'linked-list', 'string-array', 'long-array', 'object-array']);
    if (inner === '') return [];
    if (!inner || typeof inner !== 'object' || Array.isArray(inner) || '@reference' in inner) return null;
    const keys = Object.keys(inner).filter(k => !k.startsWith('@'));
    // Mixed child types lose their relative positions in XStream JSON. Never guess pairs.
    if (keys.length !== 1) return null;
    return toArray((inner as XNode)[keys[0]]).map(item => ({ [keys[0]]: item }));
}

/** Read only structured source-map references; display strings are not navigation data. */
export function sourceMessageReferences(mc: unknown): { parent: SourceMessageReference | null; ancestors: SourceMessageReference[] } {
    const node = mapNode(mc);
    const fields = new Map<string, unknown>();
    if (node && typeof node === 'object') for (const entry of asList((node as XNode).entry)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const pairs = Object.entries(entry).filter(([key]) => !key.startsWith('@'));
        let key: unknown, value: unknown;
        if (pairs.length === 1 && pairs[0][0] === 'string' && Array.isArray(pairs[0][1]) && pairs[0][1].length === 2) {
            [key, value] = pairs[0][1];
            value = { string: value };
        } else if (pairs.length === 2 && pairs[0][0] === 'string') {
            key = pairs[0][1];
            value = { [pairs[1][0]]: pairs[1][1] };
        }
        if (typeof key === 'string') fields.set(key, fields.has(key) ? null : value);
    }
    const parent = sourceReference(fields.get('sourceChannelId'), fields.get('sourceMessageId'));
    const channels = referenceList(fields.get('sourceChannelIds'));
    const messages = referenceList(fields.get('sourceMessageIds'));
    const ancestors: SourceMessageReference[] = [];
    if (channels && messages && channels.length === messages.length) {
        for (let i = 0; i < channels.length; i++) {
            const reference = sourceReference(channels[i], messages[i]);
            if (!reference) return { parent, ancestors: [] };
            ancestors.push(reference);
        }
    }
    return { parent, ancestors };
}

/* ---- serialized Response envelope (browser-only; uses DOMParser) -------------
   The Response/Processed-Response content stages store a serialized Response
   object. The Swing browser deserializes it, shows status+statusMessage in the
   banner and Response.getMessage() as the body. */
function directChildText(root: Element, tag: string): string {
    for (const node of root.childNodes) {
        if (node.nodeType === 1 && node.nodeName === tag) return node.textContent || '';
    }
    return '';
}

/** Parse a serialized <response> envelope -> {status, statusMessage, message}, or null. */
export function parseResponse(content: unknown): { status: string; statusMessage: string; message: string } | null {
    if (typeof content !== 'string' || !/^\s*</.test(content)) return null;
    try {
        const doc = parseMessageDocument(content);
        const root = doc.documentElement;
        if (!root || doc.querySelector('parsererror') || root.nodeName !== 'response') return null;
        return {
            status: directChildText(root, 'status'),
            statusMessage: directChildText(root, 'statusMessage'),
            message: directChildText(root, 'message')
        };
    } catch { return null; }
}
