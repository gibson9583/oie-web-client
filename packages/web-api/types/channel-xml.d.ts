import type { WireChannel } from './wire-types.js';
export declare function isInvalidChannelPlaceholder(channel: Element): boolean;
export interface ChannelXmlElement {
    tagName: string;
    parentElement: ChannelXmlElement | null;
    getAttribute(name: string): string | null;
}
export declare function channelScalar(node: ChannelXmlElement, text: string): string | number | boolean | null;
export declare function channelTagElements(container: Element): Element[];
export declare function parseChannelXml(xml: string): WireChannel;
export declare function parseChannelListXml(xml: string): WireChannel[];
