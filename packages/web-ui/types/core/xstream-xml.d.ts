export declare function hasXStreamOnlyCharacters(text: string): boolean;
export declare function requiresXStreamCharacterReferences(text: string): boolean;
/** JSON-to-XML normalizes carriage returns in model values. Select the native
    writer whenever any nested field needs an engine character reference. */
export declare function needsNativeXStreamXml(value: unknown): boolean;
/** Encode XStream attributes, repeated elements and text without normalizing line endings. */
export declare function toXStreamXml(root: string, body: unknown, model: string, { allowXStreamCharacterReferences }?: {
    allowXStreamCharacterReferences?: boolean;
}): string;
export declare function serializeXStreamNode(node: Node): string;
export declare function referenceTargets(root: Element): Map<Element, Element>;
export declare function relativeReference(path: string[], target: string[]): string;
export declare function copyXStreamValue(field: Element, targets: Map<Element, Element>, ancestors: Set<Element>): Element;
export declare function copyObjectField(field: Element, owner: Element): Element;
export declare function xstreamValueReader(root: Element): (element: Element) => Element;
