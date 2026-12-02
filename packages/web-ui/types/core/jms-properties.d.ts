export type PropertyRow = [string, string];
export declare function mutableJmsPropertyMap(map: any): boolean;
/** Decode stock string maps, retaining the first position and last value for repeated keys. */
export declare function jmsPropertyRows(map: any, references?: ReadonlyMap<object, unknown>): PropertyRow[] | null;
/** Detach a shared map in an editable channel before its owner's wrapper can
 * be replaced by a cell edit or a template Load. Full connector references and
 * references confined to one map retain their native XStream representation. */
export declare function detachSharedJmsMaps(channel: any): boolean;
