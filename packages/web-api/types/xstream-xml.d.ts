export declare function hasXStreamOnlyCharacters(text: string): boolean;
export declare function requiresXStreamCharacterReferences(text: string): boolean;
/** The engine's JSON bridge writes literal whitespace in XML attributes,
    where the XML reader normalizes tabs and line feeds to spaces. */
export declare function needsNativeXStreamXml(value: unknown, field?: string): boolean;
/** XStream leaves the first child of a given name unnumbered. */
export declare function xstreamReferencePath(path: string, reference: string): string | undefined;
/** Index native references against their actual wire positions. XStream can
    reference an ancestor or a previously written value, including an alias. */
export declare function xstreamReferenceTargets(root: string, model: unknown): Map<object, unknown>;
/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export declare function toXStreamXml(root: string, body: unknown, model: string, { allowXStreamCharacterReferences }?: {
    allowXStreamCharacterReferences?: boolean;
}): string;
