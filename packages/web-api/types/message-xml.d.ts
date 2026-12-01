import type { Message } from './wire-types.js';
type Value = string | number | boolean | null | ObjectValue;
interface ObjectValue {
    [key: string]: Value | Value[];
}
/** Shield XStream's XML-forbidden character references for DOMParser. Literal
    marker characters (including numeric references to them) are escaped first,
    and restoration is one pass, so literal entity spellings and payloads that
    resemble our markers cannot be mistaken for encoded control characters. */
export declare function protectMessageXml(text: string): {
    xml: string;
    restore: (value: string) => string;
};
/** Also used for serialized Response and Sent-property envelopes inside a
    content stage. Restore text only after the browser has validated the XML. */
export declare function parseMessageDocument(text: string): XMLDocument;
export declare function readXStreamElement(node: Element, readScalar?: (node: Element, text: string) => Value): Value;
/** XStream Map<String, Object> in server order, with exact Java String keys and fields and nullable values. */
export declare function parseStringObjectMapXml(text: string, expectedRoot?: string): Map<string, Record<string, unknown> | null>;
export declare function parseMessageXml(text: string): Message;
export declare function parseMessageListXml(text: string): Message[];
export {};
