export declare function hasXStreamOnlyCharacters(text: string): boolean;
export declare function requiresXStreamCharacterReferences(text: string): boolean;
/** The engine's JSON bridge writes literal whitespace in XML attributes,
    where the XML reader normalizes tabs and line feeds to spaces. */
export declare function needsNativeXStreamXml(value: unknown, field?: string): boolean;
/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export declare function toXStreamXml(root: string, body: unknown, model: string, { allowXStreamCharacterReferences }?: {
    allowXStreamCharacterReferences?: boolean;
}): string;
