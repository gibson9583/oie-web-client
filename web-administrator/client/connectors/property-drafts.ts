/*
 * JMS connection properties and unfinished table edits. Swing keeps a cell edit open until
 * it is accepted, canceled, or the property table is replaced.
 */

import { mapEntries, writeMapEntries } from './forms.js';
import { asList } from '../core/api.js';
import { destinationsOf } from '../core/oie.js';
import type { OieObject } from '../core/wire-types.js';

export type PropertyRow = [string, string];
export type PropertyColumn = 0 | 1;
export type PropertyDraft = { name: string; column: PropertyColumn; text: string };

const mutableMapClasses = new Set([
    '', 'linked-hash-map', 'map', 'hashtable', 'tree-map', 'concurrent-hash-map',
    'java.util.LinkedHashMap', 'java.util.HashMap', 'java.util.Hashtable', 'java.util.TreeMap',
    'java.util.concurrent.ConcurrentHashMap'
]);
const fixedMapClasses = new Set(['singleton-map', 'empty-map', 'java.util.Collections$SingletonMap', 'java.util.Collections$EmptyMap']);
const collectionsWrapper = /^java\.util\.Collections\$(Checked|Unmodifiable|Synchronized)(?:Sorted|Navigable)?Map$/;
const isProperties = (type: string) => type === 'properties' || type === 'java.util.Properties';
// Older engine JSON exports inferred primitive types from Java string contents.
const isText = (value: unknown) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

export const unsupportedJmsPropertyMap = 'The web client cannot read this connection property format. Use the Swing Administrator to edit or copy these properties.';

/** Decode stock XStream Map<String,String> forms, keeping Swing's first position and last value for repeated keys. */
export function jmsPropertyRows(map: any): PropertyRow[] | null {
    if (map == null || map === '') return [];
    if (typeof map !== 'object' || Array.isArray(map) || map['@reference'] !== undefined) return null;
    const type = map['@class'] ?? '';
    const wrapper = collectionsWrapper.exec(type);
    if (wrapper) {
        // Sorted/navigable wrappers can repeat the backing map or refer back to it.
        // The inherited field m contains the entries in every variant.
        const backing = wrapper[1] === 'Synchronized' ? map['java.util.Collections_-SynchronizedMap']?.default?.m : map.m;
        return backing == null ? null : jmsPropertyRows(backing);
    }

    if (type === 'java.util.IdentityHashMap') {
        // Java serialization writes the entry count followed by alternating keys and values.
        const fields = map[type];
        const strings = asList<unknown>(fields?.string);
        if (fields?.int == null || Object.keys(fields).some(key => !['default', 'int', 'string'].includes(key))) return null;
        if (strings.length % 2 !== 0 || String(fields.int) !== String(strings.length / 2) || !strings.every(isText)) return null;
        const rows = new Map<string, string>();
        for (let i = 0; i < strings.length; i += 2) rows.set(String(strings[i]), String(strings[i + 1]));
        return Array.from(rows);
    }

    const children = Object.keys(map).filter(key => !key.startsWith('@'));
    if (isProperties(type)) {
        if (children.some(key => key !== 'property') || asList(map.property).some(property =>
            !isText(property?.['@name']) || Object.keys(property).some(key => key !== '@name' && key !== '$')
            || (property.$ != null && !isText(property.$)))) return null;
    } else {
        const tree = type === 'tree-map' || type === 'java.util.TreeMap';
        if (children.some(key => key !== 'entry' && !(tree && (key === 'comparator' || key === 'no-comparator')))) return null;
        if (!mutableMapClasses.has(type) && !fixedMapClasses.has(type) && !map.entry) return null;
        if (asList(map.entry).some(entry => !Array.isArray(entry?.string) || entry.string.length !== 2
            || Object.keys(entry).length !== 1 || !entry.string.every(isText))) return null;
    }
    return Array.from(new Map(mapEntries(map)));
}

/** Write accepted rows into a resizable map while keeping the wire object that owns any unfinished cell. */
export function writeJmsPropertyRows(map: any, rows: PropertyRow[]): any {
    const type = map?.['@class'] ?? '';
    if (!isProperties(type) && !mutableMapClasses.has(type)) {
        // Wrappers may contain several references to one backing map. A singleton
        // cannot encode additional rows. Swing replaces these maps on edit.
        if (!jmsPropertyRows(map)) throw new Error(unsupportedJmsPropertyMap);
        for (const key of Object.keys(map)) delete map[key];
    }
    return writeMapEntries(map, rows, 'string', true);
}

export const propertyDrafts = new WeakMap<object, PropertyDraft>();

// Java equalsIgnoreCase folds each code point separately. A Java char mapping
// cannot expand sharp S into "SS", and dotted/dotless I both fold to i.
export function propertyNameKey(name: string): string {
    return Array.from(name, ch => {
        const upper = ch.toUpperCase();
        if (upper === 'İ') return 'i';
        return (Array.from(upper).length === 1 ? upper : ch).toLowerCase();
    }).join('');
}

export function changedDraftRow(rows: PropertyRow[], draft: PropertyDraft | undefined) {
    if (!draft) return undefined;
    const row = rows.find(([name]) => name === draft.name);
    if (!row || row[draft.column] === draft.text) return undefined;
    if (draft.column === 0) {
        // Swing checks all committed names, including this row's original name.
        const key = propertyNameKey(draft.text);
        if (!key || rows.some(([existing]) => propertyNameKey(existing) === key)) return undefined;
    }
    return row;
}

/** Selecting a different destination replaces the property table in Swing. */
export function discardJmsPropertyDraft(properties: OieObject | undefined): void {
    const map = properties?.connectionProperties;
    if (map && typeof map === 'object') propertyDrafts.delete(map);
}

/** True when a connector of the channel has an unfinished property edit, on any editor tab. */
export function hasJmsPropertyDraft(channel: OieObject | null | undefined): boolean {
    if (!channel) return false;
    return [channel.sourceConnector, ...destinationsOf(channel)].some(connector => {
        const map = connector?.properties?.connectionProperties;
        if (!map || typeof map !== 'object') return false;
        const draft = propertyDrafts.get(map);
        const rows = draft && jmsPropertyRows(map);
        return !!rows && !!changedDraftRow(rows, draft);
    });
}
