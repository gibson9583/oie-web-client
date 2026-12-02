import type { OieObject } from '../core/wire-types.js';
export type PropertyRow = [string, string];
export type PropertyColumn = 0 | 1;
export type PropertyDraft = {
    name: string;
    column: PropertyColumn;
    text: string;
};
export declare const unsupportedJmsPropertyMap = "The web client cannot read this connection property format. Use the Swing Administrator to edit or copy these properties.";
/** Decode stock XStream Map<String,String> forms, keeping Swing's first position and last value for repeated keys. */
export declare function jmsPropertyRows(map: any): PropertyRow[] | null;
/** Write accepted rows into a resizable map while keeping the wire object that owns any unfinished cell. */
export declare function writeJmsPropertyRows(map: any, rows: PropertyRow[]): any;
export declare const propertyDrafts: WeakMap<object, PropertyDraft>;
export declare function propertyNameKey(name: string): string;
export declare function changedDraftRow(rows: PropertyRow[], draft: PropertyDraft | undefined): PropertyRow | undefined;
/** Selecting a different destination replaces the property table in Swing. */
export declare function discardJmsPropertyDraft(properties: OieObject | undefined): void;
/** True when a connector of the channel has an unfinished property edit, on any editor tab. */
export declare function hasJmsPropertyDraft(channel: OieObject | null | undefined): boolean;
