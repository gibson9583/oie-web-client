import { uuid } from '../../core/oie.js';
import { hasLegacyExportFields } from './channel-export.js';

type Model = Record<string, any>;

const legacyTagColors = [
    [255, 0, 0], [128, 0, 0], [255, 255, 0], [128, 128, 0],
    [0, 255, 0], [0, 128, 0], [0, 255, 255], [0, 128, 128],
    [0, 0, 255], [0, 0, 128], [255, 0, 255], [128, 0, 128]
];
let nextLegacyTagColor = 0;

/** Channel.migrate3_1_0, migrate3_3_0 and migrate3_5_0 move the fields
 * Swing needs before it reviews libraries, dependencies and the editable
 * draft. Legacy tags belong to the channel identity chosen for this import.
 * Nested migratable objects keep their own versions for the engine. */
export function migrateChannelExportFields(channel: Element, channelId: string): void {
    if (!hasLegacyExportFields(channel)) return;
    const minor = Number(channel.getAttribute('version')!.split('.')[1]);
    const child = (parent: Element, tag: string) => [...parent.children].find(el => el.tagName === tag);
    const append = (parent: Element, tag: string, text?: string | null) => {
        const element = channel.ownerDocument.createElement(tag);
        if (text != null) element.textContent = text;
        parent.appendChild(element);
        return element;
    };
    const take = (parent: Element, tag: string) => {
        const element = child(parent, tag);
        element?.remove();
        return element;
    };
    if (minor < 1) {
        const script = take(channel, 'shutdownScript');
        if (script) append(channel, 'undeployScript', script.textContent);
    }
    if (minor < 3) append(channel, 'codeTemplateLibraries');
    const enabled = take(channel, 'enabled');
    const lastModified = take(channel, 'lastModified');
    const bundles = ['codeTemplateLibraries', 'dependentIds', 'dependencyIds'].map(tag => take(channel, tag));
    // Channel stubs in old groups have no properties or export metadata.
    const properties = child(channel, 'properties');
    if (properties) {
        const data = append(channel, 'exportData');
        const metadata = append(data, 'metadata');
        if (enabled) metadata.appendChild(enabled);
        if (lastModified) metadata.appendChild(lastModified);
        const pruning = append(metadata, 'pruningSettings');
        for (const key of ['pruneMetaDataDays', 'pruneContentDays', 'archiveEnabled']) {
            const field = take(properties, key);
            if (field) pruning.appendChild(field);
        }
        // XStream leaves an absent primitive false. Materialize that value so
        // the editor does not substitute its defaults for a new channel.
        if (!child(pruning, 'archiveEnabled')) append(pruning, 'archiveEnabled', 'false');
        if (!enabled) append(metadata, 'enabled', 'false');
        const tags = take(properties, 'tags');
        if (tags) {
            const migrated = append(data, 'channelTags');
            migrated.setAttribute('class', 'list');
            const names = new Set([...tags.children].map(el => el.textContent || ''));
            for (const original of names) {
                const tag = append(migrated, 'channelTag');
                append(tag, 'id', uuid());
                const name = original.replace(/[^a-zA-Z_0-9\- \t\r\n\f\v]/g, '').slice(0, 24);
                append(tag, 'name', name.trim() ? name : '_');
                const [red, green, blue] = legacyTagColors[nextLegacyTagColor++ % legacyTagColors.length];
                const color = append(tag, 'backgroundColor');
                for (const [key, value] of Object.entries({ red, blue, green, alpha: 255 })) append(color, key, String(value));
                append(append(tag, 'channelIds'), 'string', channelId);
            }
        }
        for (const field of bundles) if (field) data.appendChild(field);
    }
    channel.setAttribute('version', '3.5.0');
}

function list(value: any, key: string): any[] {
    const items = Array.isArray(value) ? value : value?.[key];
    return items == null || items === '' ? [] : Array.isArray(items) ? items : [items];
}

/** Swing consolidates channel exports before presenting the library import dialog.
 * Its Set.add returns whether an ID was new; JavaScript's Set.add does not. */
export function consolidateBundledLibraries(bundles: { libraries: Model[]; channelId: string }[]): Model[] {
    const libraries = new Map<string | symbol, Model>();
    const seenTemplates = new Set<string>();
    for (const { libraries: imported, channelId } of bundles) {
        for (const source of imported) {
            if (!source || typeof source !== 'object') continue;
            // Legacy web backups may omit IDs. Only entries with a shared ID
            // represent the same model across channels.
            const key = source.id || Symbol();
            const previous = libraries.get(key);
            const library = previous || { ...structuredClone(source), codeTemplates: null };
            const templates = list(library.codeTemplates, 'codeTemplate');
            for (const template of list(source.codeTemplates, 'codeTemplate')) {
                if (!template || typeof template !== 'object' || (template.id && seenTemplates.has(template.id))) continue;
                if (template.id) seenTemplates.add(template.id);
                templates.push(structuredClone(template));
            }
            library.codeTemplates = templates.length ? { codeTemplate: templates } : null;
            const enabled = new Set([...list(library.enabledChannelIds, 'string'), ...list(source.enabledChannelIds, 'string'), channelId].filter(Boolean).map(String));
            const disabled = new Set([...list(library.disabledChannelIds, 'string'), ...list(source.disabledChannelIds, 'string')].map(String));
            for (const id of enabled) disabled.delete(id);
            library.enabledChannelIds = enabled.size ? { string: [...enabled] } : '';
            library.disabledChannelIds = disabled.size ? { string: [...disabled] } : '';
            libraries.set(key, library);
        }
    }
    return [...libraries.values()];
}

export interface GroupImportCallbacks {
    overwrite(name: string): Promise<boolean>;
    rename(name: string): Promise<string | null>;
    newId(): string;
}

/** Group names are case-sensitive in Swing (unlike channel names). */
export async function resolveGroupImport(current: Model[], imported: Model, callbacks: GroupImportCallbacks): Promise<{ group: Model; replacedId?: string } | null> {
    const group = structuredClone(imported);
    const freshId = () => {
        for (let attempt = 0; attempt < 100; attempt++) {
            const id = callbacks.newId();
            if (id && id !== 'Default Group' && !current.some(candidate => candidate.id === id)) return id;
        }
        throw new Error('Could not allocate an unused channel group ID.');
    };
    const match = current.find(candidate => candidate.name === group.name);
    if (match) {
        if (await callbacks.overwrite(group.name)) {
            // Keep the imported identity, like ChannelPanel, replacing the named
            // group. A second unrelated ID collision needs a new identity.
            if (current.some(candidate => candidate.id === group.id && candidate.id !== match.id)) group.id = freshId();
            group.revision = group.id === match.id ? match.revision : 0;
            return { group, replacedId: match.id };
        }
        let name = group.name;
        do {
            name = await callbacks.rename(name);
            if (name == null) return null;
        } while (name === '[Default Group]' || current.some(candidate => candidate.name === name));
        group.name = name;
        group.id = freshId();
    } else if (!group.id || current.some(candidate => candidate.id === group.id)) {
        group.id = freshId();
    }
    group.revision = 0;
    return { group };
}

/** Preserve unrelated groups while applying the identities reviewed during import. */
export function applyGroupImports(current: Model[], imports: { group: Model; replacedId?: string }[]): { groups: Model[]; removedIds: string[] } {
    let groups = structuredClone(current);
    const removedIds = new Set<string>();
    for (const { group, replacedId } of imports) {
        if (groups.some(candidate => candidate.id !== replacedId && (candidate.id === group.id || candidate.name === group.name))) {
            throw new Error('A group with this name or ID was created or renamed during import. Import again to review the latest groups.');
        }
        if (replacedId && replacedId !== group.id) removedIds.add(replacedId);
        const members = new Set(list(group.channels, 'channel').map(channel => channel.id));
        const replacement = structuredClone(group);
        if (replacedId === group.id) replacement.revision = groups.find(candidate => candidate.id === replacedId)?.revision ?? group.revision;
        groups = groups.filter(candidate => candidate.id !== group.id && candidate.id !== replacedId).map(candidate => {
            const channels = list(candidate.channels, 'channel').filter(channel => !members.has(channel.id));
            return { ...candidate, channels: channels.length ? { channel: channels } : null };
        });
        groups.push(replacement);
    }
    for (const group of groups) removedIds.delete(group.id);
    return { groups, removedIds: [...removedIds] };
}

export function bundledLibrarySaveError(result: any): { message: string; cause?: string } | null {
    if (String(result?.overrideNeeded) === 'true') return { message: 'Unable to save code templates or libraries.' };
    if (String(result?.librariesSuccess) !== 'true') {
        const cause = result?.librariesCause?.detailMessage;
        return cause ? { message: 'Unable to save code template libraries: ' + cause, cause } : { message: 'Unable to save code template libraries.' };
    }
    let failed = 0;
    let firstCause: string | undefined;
    function countFailures(value: any) {
        if (!value || typeof value !== 'object') return;
        if (value.success != null) {
            if (String(value.success) === 'false') {
                failed++;
                firstCause ||= value.cause?.detailMessage;
            }
        } else {
            for (const child of Object.values(value)) countFailures(child);
        }
    }
    countFailures(result.codeTemplateResults);
    if (!failed) return null;
    const message = failed + ' code templates failed to be updated or removed.';
    return firstCause ? { message: message + ' First cause: ' + firstCause, cause: firstCause } : { message };
}
