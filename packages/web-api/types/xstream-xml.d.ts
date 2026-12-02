export declare function hasXStreamOnlyCharacters(text: string): boolean;
export declare function requiresXStreamCharacterReferences(text: string): boolean;
/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export declare function toXStreamXml(root: string, body: unknown, model: string, { allowXStreamCharacterReferences }?: {
    allowXStreamCharacterReferences?: boolean;
}): string;
