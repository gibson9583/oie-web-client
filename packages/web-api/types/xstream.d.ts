type XNode = Record<string, unknown>;
/** Render one XStream-encoded value the way the engine's StringUtil.valueOf does. */
export declare function toDisplayString(v: unknown): string;
/** Unwrap a MapContent value to its <map> node, descending single-key wrappers. */
export declare function mapNode(mc: unknown): unknown;
/** [key, value] pairs from a MapContent value, values rendered Java-toString style. */
export declare function mappingEntries(mc: unknown): Array<[string, string]>;
/** Decode a Map<String, Object> ({entry:[{string:key, <class>:{...}}]}) into a
    null-prototype name -> object record. Accepts the map with or without its
    root key; an empty map ("" / null / {}) decodes to an empty record. */
export declare function mapObjects(raw: unknown): Record<string, XNode>;
/** Keep message IDs exact through links, including values beyond JS's safe integers. */
export declare function messageIdString(value: unknown): string | null;
type SourceMessageReference = {
    channelId: string;
    messageId: string;
};
/** Read only structured source-map references; display strings are not navigation data. */
export declare function sourceMessageReferences(mc: unknown): {
    parent: SourceMessageReference | null;
    ancestors: SourceMessageReference[];
};
/** Parse a serialized <response> envelope -> {status, statusMessage, message}, or null. */
export declare function parseResponse(content: unknown): {
    status: string;
    statusMessage: string;
    message: string;
} | null;
export {};
