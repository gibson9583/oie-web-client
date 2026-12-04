import type { ChannelGroup, WireChannel } from './wire-types.js';
export interface ChannelXmlElement {
    tagName: string;
    parentElement: ChannelXmlElement | null;
    getAttribute(name: string): string | null;
}
export declare function channelScalar(node: ChannelXmlElement, text: string): string | number | boolean | null;
export declare function channelTagElements(container: Element): Element[];
export declare function parseChannelXml(xml: string): WireChannel;
/** Response names must be reloadable even when the channel is written as native XML. */
export declare function assertReloadableChannelResponseNames(channel: unknown): void;
export declare function parseChannelListXml(xml: string): WireChannel[];
/** Group backups and live inventories use the same XStream document. Validate
    every member before it can be used in a whole-inventory update. */
export declare function readChannelGroupDocument(xml: string): {
    doc: XMLDocument;
    groups: Element[];
};
export declare function parseChannelGroupListXml(xml: string): ChannelGroup[];
