import type { OieObject, WireChannel, WireConnector, XStreamElements } from './wire-types.js';
export declare function isJavaBlank(text: string | null | undefined): boolean;
/** A polymorphic filter rule / transformer step, tagged with its Java `__type`. */
export interface Element {
    __type: string;
    [key: string]: any;
}
export declare function uuid(): string;
export declare function isIteratorType(type: unknown): boolean;
export declare function iteratorName(element: OieObject, target?: string): string;
/**
 * Flatten a class-keyed element map into an ordered array, tagging each entry
 * with `__type` (its Java class) and sorting by `sequenceNumber`. Accepts `''`
 * because that is what an EMPTY collection looks like on the wire.
 */
export declare function elementsToArray(elements: XStreamElements | OieObject | '' | null | undefined): Element[];
export declare function arrayToElements(items: Element[]): OieObject | null;
export declare const CHANNEL_STATES: string[];
export declare function statePip(state: string): 'ok' | 'warn' | 'err' | 'busy' | '';
export declare function stateLabel(state: string | null | undefined): string;
export declare const MESSAGE_STATUSES: string[];
export declare function messageStatusTag(status: string): 'accent' | 'red' | 'blue' | 'amber' | '';
export declare const STEP_TYPES: Record<string, {
    label: string;
}>;
export declare const RULE_TYPES: Record<string, {
    label: string;
}>;
export declare function elementTypeLabel(type: string): string;
export declare function emptyTransformer(version: string): OieObject;
export declare function emptyFilter(version: string): OieObject;
export declare function defaultSourceConnector(version: string): OieObject;
export declare function defaultDestinationConnector(version: string, metaDataId?: number, name?: string): OieObject;
export declare function newChannel(name: string, version: string): OieObject;
/**
 * The destination connectors of a channel, flattened out of whichever XStream
 * shape the engine produced (`{connector: X}`, `{connector: [X]}`, a bare
 * connector, or absent). Always use this instead of reading the field.
 */
export declare function destinationsOf(channel: WireChannel | OieObject | null | undefined): WireConnector[];
export declare function setDestinations(channel: OieObject, destinations: OieObject[]): void;
/** Decode the base64-wrapped template fields of every transformer to plain text. */
export declare function decodeChannelTemplates<T>(channel: T): T;
/** Re-encode plain-text template fields to the engine's base64 wrapper form. */
export declare function encodeChannelTemplates<T>(channel: T): T;
/** Read the scalar value of a single XStream element. */
export declare function xStreamText(value: unknown): unknown;
/** Read XStream boolean text from a scalar, wrapped element or singleton array. */
export declare function isXStreamBooleanTrue(value: unknown): boolean;
/** View supplied connector settings. A scalar (including JSON null) creates an empty settings object. */
export declare function xStreamConnectorSettings(value: unknown): OieObject | undefined;
/** Apply import defaults and normalize JSON connector records. */
export declare function normalizeImportedConnectorProperties(connector: OieObject | undefined, isDestination?: boolean, format?: 'json' | 'xml'): OieObject | undefined;
/** Normalize editable export metadata while retaining the other imported fields. */
export declare function normalizeImportedChannelMetadata(channel: OieObject): void;
/** Align single-record JSON import fields with the model used by editor saves. */
export declare function normalizeImportedChannelRecords(channel: OieObject): void;
/** Read the effective storage mode without changing the channel's wire representation. */
export declare function channelMessageStorageMode(channel: OieObject): string | undefined;
/** Match the storage requirements checked by Swing ChannelSetup on save. */
export declare function validateChannelStorageQueues(channel: OieObject): string[];
export declare function validateDestinationQueue(destination: WireConnector): string[];
/** ChannelSetup validates only the enabled pruning ages before saving. */
export declare function validateChannelPruning(channel: OieObject): string[];
export declare function validateChannel(channel: OieObject | null | undefined): string[];
