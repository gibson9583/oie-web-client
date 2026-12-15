import { destinationsOf, isXStreamBooleanTrue, xStreamConnectorSettings, xStreamText } from '../core/oie.js';
import type { OieObject } from '../core/wire-types.js';

function singleImportElement(value: unknown, field: string): unknown {
    if (Array.isArray(value) && (value.length > 1 || Array.isArray(value[0]))) {
        throw new Error(`Expected a single ${field} element in the channel import.`);
    }
    return Array.isArray(value) ? value[0] : value;
}

function normalizeImportedRecord(parent: OieObject | undefined, field: string): OieObject | undefined {
    if (!parent || !Object.hasOwn(parent, field)) return undefined;
    const record = xStreamConnectorSettings(singleImportElement(parent[field], field));
    if (record) parent[field] = record;
    else delete parent[field];
    return record;
}

/** Apply import defaults and normalize JSON connector records. */
export function normalizeImportedConnectorProperties(connector: OieObject | undefined, isDestination = false, format: 'json' | 'xml' = 'json'): OieObject | undefined {
    const properties = format === 'json' ? normalizeImportedRecord(connector, 'properties') : connector?.properties;
    if (!isDestination || !connector || typeof connector !== 'object'
        || connector['@reference'] || connector.enabled?.['@reference']) return properties;

    connector.enabled = isXStreamBooleanTrue(singleImportElement(connector.enabled, 'enabled'));
    const supplied = properties?.destinationConnectorProperties;
    const settings = xStreamConnectorSettings(supplied);
    if (!settings || Object.hasOwn(settings, '@reference')) return properties;
    // A supplied scalar creates an empty settings record.
    if (settings !== (Array.isArray(supplied) ? supplied[0] : supplied)) properties.destinationConnectorProperties = settings;

    // Before 3.5, the engine adds the reattach flag if the field is absent.
    const [major, minor] = String(settings['@version'] ?? '').split('.').map(Number);
    const reattach = major > 3 || (major === 3 && minor >= 5) ? false : undefined;
    for (const [field, value] of Object.entries({ threadCount: 0, retryIntervalMillis: 0, reattachAttachments: reattach })) {
        const current = settings[field];
        if (current !== undefined && !(Array.isArray(current) && current.length === 0)) continue;
        if (value === undefined) delete settings[field];
        else settings[field] = value;
    }
    if (format === 'xml') return properties;
    for (const field of ['threadCount', 'retryCount', 'retryIntervalMillis', 'queueBufferSize']) {
        const text = xStreamText(settings[field]);
        // XStream's IntegerConverter uses Integer.decode, including octal prefixes.
        if (typeof text === 'string' && /^[+-]?0[0-7]+$/.test(text)) settings[field] = Number.parseInt(text, 8);
    }
    return properties;
}

/** Normalize editable export metadata while retaining the other imported fields. */
function normalizeImportedChannelMetadata(channel: OieObject): void {
    const exportData = normalizeImportedRecord(channel, 'exportData');
    const metadata = normalizeImportedRecord(exportData, 'metadata');
    if (!metadata) return;
    // An existing record has a primitive enabled flag. Only an absent
    // record defaults to enabled.
    metadata.enabled = isXStreamBooleanTrue(singleImportElement(metadata.enabled, 'enabled'));
    const pruning = normalizeImportedRecord(metadata, 'pruningSettings');
    if (!pruning || Object.hasOwn(pruning, '@reference')) return;
    for (const field of ['pruneMetaDataDays', 'pruneContentDays']) {
        const age = singleImportElement(pruning[field], field);
        if (age === undefined || (age as OieObject | null)?.['@class'] === 'null') {
            delete pruning[field];
            continue;
        }
        // XStream reads zero-prefixed integers as octal. Keep the decimal
        // value shown in the editor and leave invalid input for validation.
        const text = xStreamText(age) ?? '';
        pruning[field] = typeof text === 'string' && /^0\d+$/.test(text) && Number.isSafeInteger(Number(text))
            ? Number(text) : text;
    }
    const pruneErroredMessages = singleImportElement(pruning.pruneErroredMessages, 'pruneErroredMessages');
    if (pruneErroredMessages === undefined) delete pruning.pruneErroredMessages;
    else pruning.pruneErroredMessages = isXStreamBooleanTrue(pruneErroredMessages);

    const archiveEnabled = singleImportElement(pruning.archiveEnabled, 'archiveEnabled');
    const emptySettings = Object.keys(pruning).every(field => field === 'archiveEnabled' || field === '$' || field.startsWith('@'));
    // An empty record keeps the classic editor's checked default. The engine
    // reads an omitted archive flag in other settings records as false.
    pruning.archiveEnabled = archiveEnabled === undefined ? emptySettings : isXStreamBooleanTrue(archiveEnabled);
}

/** Normalize editable imports without replacing XML records tracked by the draft serializer. */
export function normalizeImportedChannelRecords(channel: OieObject, format: 'json' | 'xml' = 'json'): void {
    if (format === 'json') {
        normalizeImportedRecord(channel, 'properties');
        // Only unwrap a collection wrapper. A bare array is already a list of connectors.
        const destinations = channel.destinationConnectors;
        if (Array.isArray(destinations) && destinations.length === 1 && destinations[0] && Object.hasOwn(destinations[0], 'connector')) {
            normalizeImportedRecord(channel, 'destinationConnectors');
        }
        normalizeImportedConnectorProperties(channel.sourceConnector);
    }
    normalizeImportedChannelMetadata(channel);
    for (const destination of destinationsOf(channel)) normalizeImportedConnectorProperties(destination, true, format);
}

type PruningAge = 'pruneMetaDataDays' | 'pruneContentDays';

// The draft follows the shared working channel across editors. Disabled ages
// remain in the form draft only, since omission on the wire disables pruning.
const drafts = new WeakMap<object, Partial<Record<PruningAge, string>>>();

export function pruningAgeDraft(channel: object, pruning: OieObject) {
    let draft = drafts.get(channel);
    if (!draft) {
        draft = {};
        drafts.set(channel, draft);
    }
    const values = draft;
    const value = (key: PruningAge) => values[key] ?? String(pruning[key] ?? '');
    const setValue = (key: PruningAge, text: string) => {
        values[key] = text;
        // Preserve unfinished input for validation. A valid age stays a Java
        // Integer on the wire even when the user typed leading zeroes.
        const days = Number(text);
        pruning[key] = /^\d+$/.test(text) && Number.isSafeInteger(days) ? days : text;
    };
    const setEnabled = (key: PruningAge, enabled: boolean) => {
        if (enabled) {
            setValue(key, value(key));
        } else {
            values[key] = value(key);
            delete pruning[key];
        }
    };
    return { value, setValue, setEnabled };
}
