/*
 * Unfinished JMS property-table cell edits. Swing keeps a cell edit open until
 * it is accepted, canceled, or the property table is replaced.
 */

import { mapEntries } from './forms.js';
import { destinationsOf } from '../core/oie.js';
import type { OieObject } from '../core/wire-types.js';

export type PropertyRow = [string, string];
export type PropertyColumn = 0 | 1;
export type PropertyDraft = { name: string; column: PropertyColumn; text: string };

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
        return !!draft && !!changedDraftRow(Array.from(new Map(mapEntries(map))), draft);
    });
}
