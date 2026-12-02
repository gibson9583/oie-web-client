import { asList } from './api.js';
import { destinationsOf } from './oie.js';
import { xstreamReferenceTargets } from './xstream-xml.js';

export type PropertyRow = [string, string];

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

export function mutableJmsPropertyMap(map: any): boolean {
    const type = map?.['@class'] ?? '';
    return isProperties(type) || mutableMapClasses.has(type);
}

/** Decode stock string maps, retaining the first position and last value for repeated keys. */
export function jmsPropertyRows(map: any, references?: ReadonlyMap<object, unknown>): PropertyRow[] | null {
    const seen = new Set<object>();
    // Follow the actual backing map only. The mutex in a synchronized wrapper
    // points back to its owner and does not contain entries.
    while (map && typeof map === 'object') {
        if (seen.has(map) || Array.isArray(map)) return null;
        seen.add(map);
        if (map['@reference'] !== undefined) {
            const target = references?.get(map);
            if (!target || typeof target !== 'object') return null;
            map = target;
            continue;
        }
        const wrapper = collectionsWrapper.exec(map['@class'] ?? '');
        if (!wrapper) break;
        map = wrapper[1] === 'Synchronized' ? map['java.util.Collections_-SynchronizedMap']?.default?.m : map.m;
        if (map == null) return null;
    }
    if (map == null || map === '') return [];
    if (typeof map !== 'object') return null;
    const type = map['@class'] ?? '';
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
    const rows = new Map<string, string>();
    if (isProperties(type)) {
        if (children.some(key => key !== 'property')) return null;
        for (const property of asList(map.property)) {
            if (!isText(property?.['@name']) || Object.keys(property).some(key => key !== '@name' && key !== '$')
                || (property.$ != null && !isText(property.$))) return null;
            rows.set(String(property['@name']), String(property.$ ?? ''));
        }
    } else {
        const tree = type === 'tree-map' || type === 'java.util.TreeMap';
        if (children.some(key => key !== 'entry' && !(tree && (key === 'comparator' || key === 'no-comparator')))) return null;
        if (!mutableMapClasses.has(type) && !fixedMapClasses.has(type) && !map.entry) return null;
        for (const entry of asList(map.entry)) {
            if (!Array.isArray(entry?.string) || entry.string.length !== 2
                || Object.keys(entry).length !== 1 || !entry.string.every(isText)) return null;
            rows.set(String(entry.string[0]), String(entry.string[1]));
        }
    }
    return Array.from(rows);
}

/** Detach a shared map in an editable channel before its owner's wrapper can
 * be replaced by a cell edit or a template Load. Full connector references and
 * references confined to one map retain their native XStream representation. */
export function detachSharedJmsMaps(channel: any): boolean {
    const connectors = [channel?.sourceConnector, ...destinationsOf(channel)].filter(connector =>
        (connector?.transportName === 'JMS Listener' || connector?.transportName === 'JMS Sender')
        && connector.properties?.connectionProperties && typeof connector.properties.connectionProperties === 'object');
    if (!connectors.length) return false;
    const targets = xstreamReferenceTargets('channel', channel);
    if (!targets.size) return false;
    let changed = false;
    for (const connector of connectors) {
        const properties = connector.properties;
        const map = properties.connectionProperties;
        const local = new Set<object>();
        function collect(value: unknown) {
            if (value == null || typeof value !== 'object' || local.has(value)) return;
            local.add(value);
            Object.values(value).forEach(collect);
        }
        collect(map);
        const shared = [...local].some(node => {
            const target = targets.get(node);
            return target != null && typeof target === 'object' && !local.has(target);
        });
        if (!shared) continue;
        const rows = jmsPropertyRows(map, targets);
        if (!rows) continue;
        changed = true;
        properties.connectionProperties = rows.length
            ? { '@class': 'linked-hash-map', entry: rows.map(pair => ({ string: pair })) }
            : { '@class': 'linked-hash-map' };
    }
    return changed;
}
