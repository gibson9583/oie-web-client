import { describeTargets } from '../action-targets.js';
import { loadErrorMessage } from '../load-error.js';
/*
 * Channels view (React port of the LIST half of views/channels.js). The Swing
 * channel panel is a GROUPED TREE-TABLE — channels listed under their channel
 * group (or a synthetic "[Default Group]"), with twisty expand/collapse, indented
 * channel rows carrying tag chips, drag-channel-onto-group to re-group,
 * click-empty-to-clear, and a bottom counts bar. That hierarchy is now the
 * declarative <TreeTable> (parent group rows + channel child rows), driven by the
 * working list/selection/filter/collapsed state kept in refs — group/channel
 * rows, twisties, the column manager (resizable/hideable/reorderable/persisted),
 * per-row + header context menus, and drag-to-regroup are all owned by TreeTable.
 *
 * Two flat task panes — Channel Tasks / Group Tasks — render as React
 * <TaskButton>s gated on the selection state. Selection, collapse, filter and
 * the loaded data are all React state; menu/task actions take EXPLICIT
 * rows/groups computed where they are offered, so a context menu can never act
 * on a stale selection. New Channel seeds store.editingChannel and navigates to
 * the channel editor — a React view registered at /channels/:channelId/edit.
 *
 * The filter bar carries Swing's two display toggles, shared with the Dashboard
 * (views/channel-display.jsx): Group view / Channel view (a flat channel list —
 * no group rows, no Group Tasks pane, no drag-to-regroup) and Tags as
 * names / icons / off.
 */

import { useEffect, useRef, useState } from 'react';
import { h, icon, toast, confirmDialog, promptDialog, contextMenu, modal, errorModal, select, field, textInput, saveFile, fmtDate } from '@oie/web-ui';
import api, { newChannel, uuid } from '@oie/web-api';
import * as store from '../../core/store.js';
import { captureEngineSession } from '../../core/engine-fetch.js';
import { registerUnsavedCheck } from '../../core/unsaved.js';
import { alertError, alertWarning, alertInformation, optionYesNo, confirmGroupOverwrite, alertGroupSaveFailure, channelValidationError } from '../channel-dialogs.js';
import { withEditorSave } from '../save-lock.js';
import { validateChannelForms } from '../channel-validation.js';
import { destinationsOf } from '../../core/oie.js';
import { queryClient } from '../queries.js';
import { checkTask } from '../../core/authorization.js';
import { pickLocalFiles } from '../../core/file-picker.js';
import { beginImportedChannelEdit, channelEditState, InvalidImportedChannelError, savedChannelXml, updateChannelWithConflict } from '../../core/channel-save.js';
import { channelDraftFromXml } from '../../core/channel-draft-xml.js';
import { normalizeChannelDataTypeArrays } from '../../core/datatype-arrays.js';
import { confirmChannelOverwrite, confirmLibraryOverwrite } from '../channel-persistence.js';
import * as router from '../../core/router.js';
import { getPref, setPrefs } from '../../core/prefs.js';
import { alertThrowable } from '../channel-transfer-error.js';
import { checkImportVersionFromDoc } from '../../core/import-guard.js';
import { parseMessageDocument, readXStreamElement } from '../../core/message-xml.js';
import { getChannelListXml, getChannelSummaryXml } from '../../core/api.js';
import { channelScalar, readChannelGroupDocument } from '../../core/channel-xml.js';
import { createZip } from '../../core/zip.js';
import { mutateChannelGroups } from '../../core/channel-groups.js';
import { channelDependencyState, saveDependencyChanges } from '../../core/channel-dependencies.js';
import { ViewTasks } from '../mount.jsx';
import { RailPane, TaskButton, SegPill } from '../ui.jsx';
import { TreeTable } from '../tree-table.jsx';
import { Icon } from '../bridges.jsx';
import { platform } from '@oie/web-shell';
import { readLibraryImport, validateImported } from './code-template-import.js';
import { prepareBundledLibraryImport } from './bundled-library-selection.js';
import { applyGroupImports, bundledLibrarySaveError, consolidateBundledLibraries, migrateChannelExportFields, resolveGroupImport } from './channel-import.js';
import { invalidate as invalidateCompletions } from '../../core/script-completions.js';
import { channelXmlElements, readExportChannels, readLibraryExportElements, serializeChannelExport, standaloneChannelReader } from './channel-export.js';
import { prepareLegacyChannelDraft } from './legacy-channel-draft.js';
import { runLifecycle } from './channel-lifecycle.js';
import { usePaletteContext } from '../palette-context.js';
import { useListState } from '../list-state.js';
import { cacheChannelListDisplay, readChannelListDisplay, retainChannelListDisplay } from '../channel-list-cache.js';
import {
    loadViewMode, saveViewMode, loadTagMode, saveTagMode,
    VIEW_MODE_OPTIONS, TAG_MODE_OPTIONS, tagRgb, tagIcon
} from './channel-display.jsx';
import type { ViewMode, TagMode } from './channel-display.jsx';


// Canonical data columns (the Name column carries the tree twisty/indent), with
// default widths. Order/visibility/widths are persisted by TreeTable's column
// manager under the same 'channels' key the legacy grid used.
const CHANNEL_COLUMNS = [
    { key: 'status', label: 'Status', width: 140 },   // tree column: carries the depth indent + twisty spacer + pip, so needs room for "Disabled"/"Invalid"
    { key: 'dataType', label: 'Data Type', width: 95 },
    { key: 'name', label: 'Name', width: 280 },
    { key: 'id', label: 'Id', width: 250 },
    { key: 'description', label: 'Description', width: 240 },
    { key: 'revDelta', label: 'Rev Δ', width: 60 },
    { key: 'lastDeployed', label: 'Last Deployed', width: 150 },
    { key: 'lastModified', label: 'Last Modified', width: 150 }
];
const CHANNEL_COL_WIDTHS = Object.fromEntries(CHANNEL_COLUMNS.map(c => [c.key, c.width]));

const DEFAULT_GROUP_ID = '__default__';
const ENGINE_DEFAULT_GROUP_ID = 'Default Group';
const ENGINE_DEFAULT_GROUP_NAME = '[Default Group]';

/* ---- code template library bundling (Swing "import/export libraries with channels") ----
   Export uses the engine (includeCodeTemplateLibraries) to bundle libraries into the
   channel XML. Import must merge those libraries itself — the engine doesn't auto-import
   exportData.codeTemplateLibraries on channel create (ChannelPanel does it client-side). */

// "Channel/Group X has code template libraries included — import them?" — Yes/No/Cancel
// with an "always" checkbox that persists the importLibrariesWithChannels pref.
// Returns 'yes' | 'no' | 'cancel'.
function promptImportLibraries(objectName: string, objectType = 'Channel') {
    const pref = getPref('importLibrariesWithChannels');
    if (pref === 'yes') return Promise.resolve('yes');
    if (pref === 'no') return Promise.resolve('no');
    return new Promise(resolve => {
        const always = h('input', { type: 'checkbox' });
        const remember = (choice: any) => { if ((always as any).checked) setPrefs({ importLibrariesWithChannels: choice }); return choice; };
        modal({
            title: 'Select an Option',
            defaultButton: 'Yes',
            body: h('div',
                h('div', { class: 'mb-2.5' },
                    `${objectType} "${objectName}" has code template libraries included with it. Would you like to import them?`),
                h('label', { class: 'flex items-center gap-1.5 text-[11px]' },
                    always, 'Always choose this option by default in the future (may be changed in the Administrator settings)')),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Yes', primary: true, onClick: () => resolve(remember('yes')) },
                { label: 'No', onClick: () => resolve(remember('no')) },
                { label: 'Cancel', onClick: () => resolve('cancel') }
            ]
        });
    });
}

type ExportLibrary = { element: Element; enabled: Set<string>; disabled: Set<string>; includeNew: boolean };
type LibrarySource = 'none' | 'channels' | ExportLibrary[];
type BackupFile = { name: string; content: string; doc?: XMLDocument; xmlError?: Error };
type ImportKind = 'channel' | 'group' | 'drop';

function invalidFileMessage(kind: ImportKind, error: unknown) {
    const type = kind === 'group' ? 'channel group' : kind === 'drop' ? 'channel or group' : 'channel';
    return `Invalid ${type} file:\n${error instanceof Error ? error.message : String(error)}`;
}

async function readBackupFile(file: File): Promise<BackupFile> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Swing reads XML as UTF-8. Some browsers sniff UTF-16 in File.text().
    // The web-only JSON format can still use its byte-order mark.
    const littleEndian = bytes[0] === 0xff && bytes[1] === 0xfe;
    const bigEndian = bytes[0] === 0xfe && bytes[1] === 0xff;
    const encoding = littleEndian ? 'utf-16le' : bigEndian ? 'utf-16be' : 'utf-8';
    const content = new TextDecoder(encoding).decode(bytes);
    if (encoding !== 'utf-8' && content.trimStart().startsWith('<')) {
        return { name: file.name, content, xmlError: new Error('This XML backup is encoded as UTF-16. Save it as UTF-8 and import it again.') };
    }
    return { name: file.name, content };
}

function appliesToChannel(id: string, enabled: Set<string>, disabled: Set<string>, includeNew: boolean) {
    return enabled.has(id) || (includeNew && !disabled.has(id));
}

// Only a closed file handle confirms the write. A browser-managed download
// exposes neither its final path nor whether the operator completed the save.
function backupWriteFeedback(subject: 'Channel' | 'Channel group' | number) {
    return {
        written(name: string) {
            void alertInformation(typeof subject === 'number'
                ? `${subject} files were written successfully to ${name}.`
                : `${subject} was written to ${name}.`);
        },
        failed() { void alertError('File could not be written.'); }
    };
}

// Swing lists linked library names only for the single-channel action.
function promptExportLibraries(names?: string[]) {
    return new Promise<'yes' | 'no' | 'cancel'>(resolve => {
        const always = h('input', { type: 'checkbox' }) as HTMLInputElement;
        const choose = (choice: 'yes' | 'no') => {
            if (always.checked) setPrefs({ exportLibrariesWithChannels: choice });
            resolve(choice);
        };
        modal({
            title: 'Select an Option',
            defaultButton: 'Yes',
            body: h('div',
                names ? h('div',
                    h('div', { class: 'mb-1.5' }, 'The following code template libraries are linked to this channel:'),
                    h('ul', { class: 'border border-line rounded-[4px] bg-bg1 py-1.5 pl-6 max-h-[126px] overflow-auto' },
                        names.map(name => h('li', name))),
                    h('div', { class: 'mt-2.5 mb-2' }, 'Do you wish to include these libraries in the channel export?'))
                    : h('div', { class: 'mb-2' }, 'One or more channels has code template libraries linked to them.', h('br'),
                        'Do you wish to include these libraries in each respective channel export?'),
                h('label', { class: 'flex items-center gap-1.5 text-[11px]' },
                    always, 'Always choose this option by default in the future (may be changed in the Administrator settings)')),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Yes', primary: true, onClick: () => choose('yes') },
                { label: 'No', onClick: () => choose('no') },
                { label: 'Cancel', onClick: () => resolve('cancel') }
            ]
        });
    });
}

// Library access is independent of channel export permission. Only the user
// can decide whether a backup with missing libraries is acceptable.
async function readExportLibraries<T>(read: () => Promise<T[]>, failure: string, assertSession: () => void): Promise<T[] | 'none' | null> {
    for (;;) {
        assertSession();
        try {
            const result = await read();
            assertSession();
            return result;
        } catch (error) {
            assertSession();
            const choice = await new Promise<'retry' | 'none' | null>(resolve => modal({
                title: 'Code template libraries unavailable',
                body: h('div', { class: 'whitespace-pre-line' },
                    failure + ' A channel that depends on a missing template may fail after import.\n\n'
                    + loadErrorMessage(error, 'code template libraries', 'code templates')),
                onClose: () => resolve(null),
                buttons: [
                    { label: 'Cancel', onClick: () => resolve(null) },
                    { label: 'Export without libraries', onClick: () => resolve('none') },
                    { label: 'Retry', primary: true, onClick: () => resolve('retry') }
                ]
            }));
            assertSession();
            if (choice !== 'retry') return choice;
        }
    }
}

function readExportDefinitions(assertSession: () => void) {
    return readExportLibraries(async () => {
        const xml = await api.getXml('/codeTemplateLibraries', { includeCodeTemplates: true }, { timeoutMs: null });
        return readLibraryExportElements(parseMessageDocument(xml).documentElement).map(element => {
            const ids = (tag: string) => new Set([...element.querySelectorAll(`:scope > ${tag} > string`)].map(node => node.textContent || ''));
            return { element, enabled: ids('enabledChannelIds'), disabled: ids('disabledChannelIds'),
                includeNew: element.querySelector(':scope > includeNewChannels')?.textContent === 'true' };
        });
    }, 'Could not load the library definitions.', assertSession);
}

async function chooseExportLibraries(channelIds: string[], assertSession: () => void, action: 'single' | 'editor' | 'batch'): Promise<LibrarySource | null> {
    assertSession();
    const pref = getPref('exportLibrariesWithChannels');
    const needDefinitions = action === 'editor';
    if (pref === 'no' || !channelIds.length) return 'none';
    if (pref === 'yes' && needDefinitions) return readExportDefinitions(assertSession);
    const libraries = await readExportLibraries(() => api.codeTemplates.libraries(false),
        'Could not check which libraries are linked to the selected channels.', assertSession);
    if (!Array.isArray(libraries)) return libraries;
    if (pref !== 'yes') {
        const names: string[] = [];
        for (const library of libraries) {
            const enabled = new Set(api.asList(library.enabledChannelIds, 'string').map(String));
            const disabled = new Set(api.asList(library.disabledChannelIds, 'string').map(String));
            if (channelIds.some(id => appliesToChannel(id, enabled, disabled, library.includeNewChannels === true))) {
                names.push(String(library.name ?? ''));
            }
        }
        if (!names.length) return 'none';
        const choice = await promptExportLibraries(action === 'batch' ? undefined : names);
        assertSession();
        if (choice !== 'yes') return choice === 'cancel' ? null : 'none';
    }
    // ChannelServlet only bundles explicitly enabled libraries. Swing also
    // includes default-enabled libraries for channels outside the disabled set.
    // With those libraries present, take all definitions from one library read.
    if (!needDefinitions && !libraries.some(library => library.includeNewChannels === true)) return 'channels';
    return readExportDefinitions(assertSession);
}

function exportFileName(name: any, fallback: string, used: Set<string>) {
    const base = String(name || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || fallback;
    let candidate = `${base}.xml`;
    for (let suffix = 2; used.has(candidate.toLowerCase()); suffix++) candidate = `${base} (${suffix}).xml`;
    used.add(candidate.toLowerCase());
    return candidate;
}

// ChannelPanel removes punctuation from group file names before opening the chooser.
function groupExportName(name: string | null | undefined, id: string) {
    return name?.replace(/[^A-Za-z_0-9\- \t\n\x0B\f\r]/g, '').trim() || id;
}

const CHANNEL_NAME_RE = /^[a-zA-Z_0-9\-\s]*$/;

/* Resolve a name/id collision on channel import, mirroring Swing's
   ChannelPanel.importChannel + Frame.checkChannelName: warn that the channel
   exists, then offer overwrite (reuse the existing id + revision) or create-new
   (prompt for a free name, fresh id). Returns { id, name, revision, overwrite }
   to apply to the imported channel, or null to abort. `existing` is the current
   channel list (for collision). */
async function resolveImportName(name: any, id: any, existing: any, assertSession: () => void, importIds?: Map<string, string>) {
    assertSession();
    let tempId = uuid();
    if (importIds) {
        let suffix = 0;
        let key = `channel:${id}:${suffix}`;
        while (importIds.has(key) && existing.some((channel: any) => channel.id === importIds.get(key))) key = `channel:${id}:${++suffix}`;
        if (!importIds.has(key)) importIds.set(key, tempId);
        tempId = importIds.get(key)!;
    }
    const nameClash = (n: any, candidateId: any) => existing.some((c: any) =>
        String(c.name || '').toLowerCase() === String(n).toLowerCase() && c.id !== candidateId);

    async function checkName(n: any, candidateId: any) {
        if (!n) { await alertWarning('Channel name cannot be empty.'); assertSession(); return false; }
        if (n.length > 40) { await alertWarning('Channel name cannot be longer than 40 characters.'); assertSession(); return false; }
        if (!CHANNEL_NAME_RE.test(n)) { await alertWarning('Channel name cannot have special characters besides hyphen, underscore, and space.'); assertSession(); return false; }
        if (nameClash(n, candidateId)) { await alertWarning(`Channel "${n}" already exists.`); assertSession(); return false; }
        return true;
    }

    const validName = await checkName(name, tempId);
    assertSession();
    if (!validName) {
        const overwrite = await optionYesNo('Select an Option', "Would you like to overwrite the existing channel?  Choose 'No' to create a new channel.");
        assertSession();
        if (!overwrite) {
            let newName = name;
            do {
                newName = await promptDialog('Input', 'Please enter a new name for the channel.', newName, { preserveInitialValue: true, okFirst: true });
                assertSession();
                if (newName == null) return null;             // Cancel → abort
            } while (!(await checkName(newName, tempId)));
            return { id: tempId, name: newName, revision: 0, overwrite: false };
        }
        const match = existing.find((c: any) => String(c.name || '').toLowerCase() === String(name).toLowerCase());
        return { id: match ? match.id : id, name, revision: match ? (Number(match.revision) || 0) : 0, overwrite: true };
    }
    // No name collision — make sure the id is free too.
    const idClash = existing.some((c: any) => c.id === id);
    return { id: idClash ? tempId : id, name, revision: 0, overwrite: false };
}

function bundledLibrariesFromXml(elements: Element[]) {
    const version = store.getState('serverVersion') || '4.5.2';
    // Validate each channel's full bundle before shared libraries are
    // consolidated across the channels of a group.
    const imported = elements.flatMap(element => readLibraryImport(element, version));
    validateImported(imported);
    return imported;
}

async function importLibraryElementsXml(bundledEls: Element[], channelId: string, assertSession: () => void, ids: Map<string, string>) {
    const imported = bundledLibrariesFromXml(bundledEls);
    return importLibraryObjectsJson(consolidateBundledLibraries([{ libraries: imported, channelId }]), assertSession, ids);
}

type ResourceName = { id: string; name: string };

async function readResourceNames(): Promise<ResourceName[]> {
    // JSON coerces valid Java strings such as "1.00" to numbers. Swing reads
    // ResourceProperties.getName() verbatim for both refresh and name matching.
    const xml = await api.getXml('/server/resources');
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list') throw new Error('Engine returned invalid resource XML.');
    return [...root.children].flatMap(resource => {
        const id = resource.querySelector(':scope > id')?.textContent;
        const name = resource.querySelector(':scope > name')?.textContent;
        return id && name != null ? [{ id, name }] : [];
    });
}

function remapResourceIds(channelEl: Element, resources: ResourceName[]) {
    const byId = new Map(resources.map(resource => [resource.id, resource]));
    for (const mapEl of [...channelEl.querySelectorAll('resourceIds')]
        .filter(el => !el.closest('exportData'))) {
        const entries = [...mapEl.children].filter(el => el.tagName === 'entry');
        const currentIds = new Set(entries.map(entry =>
            [...entry.children].find(el => el.tagName === 'string')?.textContent || ''));
        for (const entry of entries) {
            const strings = [...entry.children].filter(el => el.tagName === 'string');
            if (strings.length < 2) continue;
            const oldId = strings[0].textContent || '';
            const oldName = strings[1].textContent || '';
            const exact = byId.get(oldId);
            if (exact) {
                strings[1].textContent = exact.name;
                continue;
            }
            const nameMatch = oldName.trim() && resources.find(resource => resource.name === oldName && !currentIds.has(resource.id));
            if (nameMatch) {
                currentIds.delete(oldId);
                currentIds.add(nameMatch.id);
                strings[0].textContent = nameMatch.id;
                strings[1].textContent = nameMatch.name;
            }
        }
    }
}

function hasResourceAssignments(channel: Element) {
    return [...channel.querySelectorAll('resourceIds')].some(element => !element.closest('exportData') && element.children.length > 0);
}

async function refreshResourceNames(channels: Element[], assertSession: () => void) {
    if (!channels.some(hasResourceAssignments)) return;
    // Like Swing without its resource cache, keep the names already in the
    // channel if the independently authorized resource catalog is unavailable.
    const resources = await readResourceNames().catch(() => null);
    assertSession();
    if (resources) for (const channel of channels) remapResourceIds(channel, resources);
}

// Stock GET /channels clones InvalidChannel as a plain Channel. Its empty
// source and fixed diagnostic replace the connector XML needed for recovery.
function isInvalidChannelPlaceholder(channel: Element): boolean {
    const source = channel.querySelector(':scope > sourceConnector');
    return channel.querySelector(':scope > description')?.textContent === 'This channel is invalid. Verify all required extensions are loaded correctly.'
        && channel.querySelector(':scope > nextMetaDataId')?.textContent === '1'
        && channel.querySelector(':scope > destinationConnectors')?.childElementCount === 0
        && !!source && !source.querySelector(':scope > properties, :scope > transportName, :scope > name');
}

async function originalInvalidChannels(placeholders: Element[], assertSession: () => void): Promise<Map<Element, Element>> {
    const matches = new Map<Element, Element>();
    if (!placeholders.length) return matches;
    const incomplete = () => new Error('The original invalid channel definition could not be recovered. Refresh and export again.');
    const byId = new Map<string, Element>();
    for (const channel of placeholders) {
        const id = channel.querySelector(':scope > id')?.textContent;
        if (!id || byId.has(id) || !channel.querySelector(':scope > revision')?.textContent) throw incomplete();
        byId.set(id, channel);
    }
    const xml = await getChannelSummaryXml([...byId.keys()]);
    assertSession();
    const root = parseMessageDocument(xml).documentElement;
    if (root.tagName !== 'list') throw incomplete();
    for (const summary of root.children) {
        const id = summary.querySelector(':scope > channelId')?.textContent;
        const placeholder = id && byId.get(id);
        const source = summary.querySelector(':scope > channelStatus > channel');
        if (summary.tagName !== 'channelSummary' || !placeholder || !source || matches.has(placeholder)
            || summary.querySelector(':scope > deleted')?.textContent === 'true'
            || source.querySelector(':scope > id')?.textContent !== id
            || ['revision', 'name'].some(tag => source.querySelector(':scope > ' + tag)?.textContent !== placeholder.querySelector(':scope > ' + tag)?.textContent)) throw incomplete();
        matches.set(placeholder, source);
    }
    if (matches.size !== placeholders.length) throw incomplete();
    return matches;
}

async function fetchBackupChannels(path: string, ids: string[] | undefined, source: LibrarySource, assertSession: () => void) {
    const params = { includeCodeTemplateLibraries: source === 'channels' ? true : undefined };
    const xml = path === '/channels' ? await getChannelListXml(ids, params, { timeoutMs: null })
        : await api.getXml(path, params, { timeoutMs: null });
    assertSession();
    const entries = readExportChannels(xml);
    const originals = await originalInvalidChannels(entries.filter(isInvalidChannelPlaceholder), assertSession);
    assertSession();
    // Swing's InvalidChannel converter writes the original XML verbatim, so
    // metadata and resource remapping apply only to ordinary channel models.
    const channels = entries.filter(channel => !originals.has(channel));
    if (Array.isArray(source)) for (const channel of channels) attachExportLibraries(channel, source);
    await refreshResourceNames(channels, assertSession);
    return entries.map(channel => originals.get(channel) ?? channel);
}

function attachExportLibraries(channel: Element, libraries: ExportLibrary[]) {
    const id = channel.querySelector(':scope > id')?.textContent || '';
    const linked = libraries.filter(lib => appliesToChannel(id, lib.enabled, lib.disabled, lib.includeNew));
    if (!linked.length) return;
    const doc = channel.ownerDocument;
    let data = channel.querySelector(':scope > exportData');
    if (!data) channel.appendChild(data = doc.createElement('exportData'));
    let container = data.querySelector(':scope > codeTemplateLibraries');
    if (!container) data.appendChild(container = doc.createElement('codeTemplateLibraries'));
    container.replaceChildren(...linked.map(lib => doc.importNode(lib.element, true)));
}

async function exportSavedChannel(channel: { id: string; name?: string }, assertSession: () => void) {
    const source = await chooseExportLibraries([channel.id], assertSession, 'single');
    assertSession();
    if (source == null) return;
    await saveFile(`${channel.name || channel.id}.xml`, 'application/xml', async () => {
        const [element] = await fetchBackupChannels(`/channels/${encodeURIComponent(channel.id)}`, undefined, source, assertSession);
        if (!element || element.querySelector(':scope > id')?.textContent !== channel.id) {
            throw new Error('The selected channel was not returned by the engine');
        }
        return serializeChannelExport(element);
    }, assertSession, backupWriteFeedback('Channel'));
}

export async function exportEditorChannel(channel: { id: string; revision?: number }, assertSession: () => void) {
    const [element] = readExportChannels(savedChannelXml(channel));
    if (!element || element.querySelector(':scope > id')?.textContent !== channel.id) {
        throw new Error('The saved channel definition could not be exported. Reopen the channel from Channels.');
    }
    const name = element.querySelector(':scope > name')?.textContent || channel.id;
    if (isInvalidChannelPlaceholder(element)) {
        const originals = await originalInvalidChannels([element], assertSession);
        await saveFile(`${name}.xml`, 'application/xml', serializeChannelExport(originals.get(element)!), assertSession, backupWriteFeedback('Channel'));
        return;
    }
    const revision = element.querySelector(':scope > revision');
    if (revision && channel.revision != null) revision.textContent = String(channel.revision);
    element.querySelector(':scope > exportData > codeTemplateLibraries')?.remove();
    // The separate dependency write can finish after the channel save receipt.
    // Its acknowledged graph is the editor's latest view, as in Swing.
    const edges = channelDependencyState(channel).dependencies.current?.initial;
    if (edges) {
        let data = element.querySelector(':scope > exportData');
        if (!data) element.appendChild(data = element.ownerDocument.createElement('exportData'));
        for (const [tag, from, to] of [['dependentIds', 'dependencyId', 'dependentId'], ['dependencyIds', 'dependentId', 'dependencyId']]) {
            let field = data.querySelector(':scope > ' + tag);
            if (!field) data.appendChild(field = element.ownerDocument.createElement(tag));
            field.replaceChildren();
            for (const edge of edges) if (edge[from] === channel.id) {
                const id = element.ownerDocument.createElement('string');
                id.textContent = edge[to];
                field.appendChild(id);
            }
        }
    }
    const source = await chooseExportLibraries([channel.id], assertSession, 'editor');
    assertSession();
    if (source == null) return;
    if (Array.isArray(source)) attachExportLibraries(element, source);
    await refreshResourceNames([element], assertSession);
    await saveFile(`${name}.xml`, 'application/xml', serializeChannelExport(element), assertSession, backupWriteFeedback('Channel'));
}

function parseImportDocument(xml: string, invalidFileMessage: string): XMLDocument {
    try {
        return parseMessageDocument(xml);
    } catch {
        throw new Error(invalidFileMessage);
    }
}

// Import a channel XML export: resolve a name/id collision (warn + overwrite or
// rename), handle bundled libraries, then create or overwrite. Returns the final
// channel identity (which may change during collision resolution), or false if the
// user cancelled. `existing` is the current channel list (for collision). Migration confirmation applies to the enclosing file.
async function importChannelElement(channelEl: Element, existing: any, { importLibraries = true, openEditor = false, assertSession = captureEngineSession(), importIds = new Map<string, string>(), resolvedIdentity }: any = {}) {
    assertSession();
    if (channelEl.tagName !== 'channel') {
        throw new Error('Not a valid channel XML file');
    }
    const directChild = (tag: any) => [...channelEl.children].find(c => c.tagName === tag);
    const setChild = (tag: any, value: any) => {
        let el = directChild(tag);
        if (!el) { el = channelEl.ownerDocument.createElement(tag); channelEl.appendChild(el!); }
        el!.textContent = value;
    };

    const name = directChild('name')?.textContent || '';
    const id = directChild('id')?.textContent || '';

    const resolved = resolvedIdentity || await resolveImportName(name, id, existing, assertSession, importIds);
    assertSession();
    if (!resolved) return false;

    let nativeMigration = false;
    if (openEditor && !resolved.overwrite && !channelEl.getAttribute('class')?.endsWith('.InvalidChannel')) {
        const prepared = prepareLegacyChannelDraft(channelEl, store.getState('serverVersion') || '4.5.2', resolved.id);
        if (prepared) channelEl = prepared;
        else {
            // Stock has no read-only migration endpoint. Keep the original
            // channel unsaved until the operator explicitly authorizes creation.
            const save = await confirmDialog('Convert Legacy Channel',
                `The engine must convert the connector settings in "${resolved.name}" before they can be edited. Save this channel and open its converted settings?`,
                { okLabel: 'Save and Open' });
            assertSession();
            if (!save) return false;
            nativeMigration = true;
        }
    }
    migrateChannelExportFields(channelEl, resolved.id);
    const doc = channelEl.ownerDocument;
    if (resolved.id !== id) {
        // Re-point bundled libraries from the old channel id to the new one.
        for (const enabled of channelEl.querySelectorAll('exportData > codeTemplateLibraries > codeTemplateLibrary > enabledChannelIds')) {
            [...enabled.children].forEach(s => { if (s.tagName === 'string' && s.textContent === id) s.remove(); });
            const s = doc.createElement('string'); s.textContent = resolved.id; enabled.appendChild(s);
        }
        setChild('id', resolved.id);
    }
    if (resolved.name !== name) setChild('name', resolved.name);
    setChild('revision', String(resolved.revision));

    const libsContainer = channelEl.querySelector('exportData > codeTemplateLibraries');
    const bundled = libsContainer ? [...libsContainer.children].filter(c => c.tagName === 'codeTemplateLibrary') : [];
    if (bundled.length && importLibraries) {
        const choice = await promptImportLibraries(resolved.name);
        assertSession();
        if (choice === 'cancel') return false;
        if (choice === 'yes' && await importLibraryElementsXml(bundled, resolved.id, assertSession, importIds) === false) return false;
        assertSession();
    }
    // The engine ignores bundled libraries on create; strip them from the channel.
    if (libsContainer && libsContainer.parentNode) libsContainer.parentNode.removeChild(libsContainer);

    const exportData = directChild('exportData');
    const dependentIdsEl = exportData && [...exportData.children].find(c => c.tagName === 'dependentIds');
    const dependencyIdsEl = exportData && [...exportData.children].find(c => c.tagName === 'dependencyIds');
    const strings = (el: any) => el ? [...el.children]
        .filter(c => c.tagName === 'string')
        .map(c => String(c.textContent || '').trim())
        .filter(Boolean) : [];
    const dependentIds = strings(dependentIdsEl);
    const dependencyIds = strings(dependencyIdsEl);
    if (dependentIds.length || dependencyIds.length) {
        const dependencies = new Map<string, any>();
        const add = (dependentId: any, dependencyId: any) => {
            dependentId = String(dependentId || '').trim();
            dependencyId = String(dependencyId || '').trim();
            if (!dependentId || !dependencyId || dependentId === dependencyId) return;
            dependencies.set(`${dependentId}>${dependencyId}`, { dependentId, dependencyId });
        };
        for (const dependentId of dependentIds) add(dependentId, resolved.id);
        for (const dependencyId of dependencyIds) add(resolved.id, dependencyId);
        try {
            // Merge imported edges into a fresh graph using Swing's core setter.
            assertSession();
            await saveDependencyChanges([...dependencies.values()], []);
            assertSession();
        } catch (e: any) {
            assertSession();
            // Swing reports this failure but still allows the channel import to
            // continue, so retain that partial-completion behavior explicitly.
            await alertThrowable(e, 'Unable to save channel dependencies.');
            assertSession();
        }
    }
    dependentIdsEl?.remove();
    dependencyIdsEl?.remove();

    // Resource IDs are server-specific. Swing first refreshes names for IDs that
    // still exist, then falls back to a same-name resource when an ID is stale.
    // Do not make an unrelated resource API failure block channels that have no
    // resource assignments to remap.
    await refreshResourceNames([channelEl], assertSession);
    assertSession();

    return finishChannelImport(resolved, channelEl, openEditor, assertSession, nativeMigration);
}

async function finishChannelImport(resolved: any, channel: any, openEditor: boolean, assertSession: () => void, nativeMigration = false) {
    const xml = channel instanceof Element;
    const invalid = xml ? channel.getAttribute('class')?.endsWith('.InvalidChannel') : isInvalid(channel);
    const newDraft = openEditor && !resolved.overwrite && !invalid && !nativeMigration;
    const path = `/channels/${encodeURIComponent(resolved.id)}`;
    // Editor preflights continue after the originating Channels view unmounts.
    const editorSession = captureEngineSession();
    const readDraft = async (captureXml?: (xml: string) => void) => {
        editorSession();
        const text = await api.getXml(path);
        editorSession();
        if (!text) return null;
        const element = parseImportDocument(text, 'Engine returned invalid channel XML').documentElement;
        if (isInvalidChannelPlaceholder(element)) {
            throw new InvalidImportedChannelError(`Channel "${resolved.name}" is invalid. Verify all required extensions are loaded correctly.`);
        }
        const draft = channelDraftFromXml(element);
        if (draft.model.id !== resolved.id) throw new Error('The engine returned a different channel. Reopen the channel list before saving.');
        captureXml?.(text);
        return draft;
    };
    if (!newDraft && !resolved.overwrite) {
        // Stock POST can update an existing ID. Recheck immediately before creation.
        const current = await api.getXml(path).catch((error: any) => {
            if (error.status !== 404) throw error;
            return '';
        });
        assertSession();
        if (current) throw new Error('A channel with this ID now exists. Import again to review it before saving.');
        const accepted = await api.channels.create(xml ? serializeChannelExport(channel) : channel);
        assertSession();
        if (String(accepted) !== 'true') throw new Error(nativeMigration ? 'The engine did not confirm the conversion. Check Channels before retrying.'
            : 'The engine did not confirm the channel save. Check Channels before retrying.');
    } else if (!newDraft) {
        const body = xml ? serializeChannelExport(channel) : channel;
        const saved = await updateChannelWithConflict(resolved.id,
            override => api.channels.update(resolved.id, body, override),
            { userId: store.getState('user')?.id, confirmConflict: confirmChannelOverwrite, assertSession });
        if (!saved) return false;
    }
    if (openEditor) {
        let savedSnapshot: string | undefined;
        const draft = newDraft ? xml ? channelDraftFromXml(channel) : { model: channel, serialize: undefined } : await readDraft(text => { savedSnapshot = text; });
        assertSession();
        if (!draft) throw new Error('The channel was saved, but the engine could not return it for editing.');
        beginImportedChannelEdit(draft.model, newDraft, { serialize: draft.serialize, read: async capture => (await readDraft(capture))?.model ?? null }, savedSnapshot);
        store.setState('editingChannel', draft.model);
        store.setState('editingChannelDirty', newDraft);
        router.navigate(`${path}/edit${newDraft ? '?new=1' : ''}`);
    }
    return { ...resolved, newDraft };
}

async function importLibraryObjectsJson(imported: any[], assertSession: () => void, ids: Map<string, string>) {
    if (!imported.length) return;
    while (true) {
        assertSession();
        const existing = await api.codeTemplates.libraries(true);
        assertSession();
        const version = store.getState('serverVersion') || '4.5.2';
        const payload = await prepareBundledLibraryImport(existing, imported, version, ids, assertSession);
        assertSession();
        // The selection dialog confirms continuing without the bundled models.
        if (!payload) return true;
        let result;
        try {
            result = await api.codeTemplates.bulkUpdate(payload.libraries, payload.templates, [], [], false);
        } catch (error) {
            assertSession();
            invalidateCompletions();
            await alertThrowable(error, 'Unable to save code templates or libraries: ' + (error instanceof Error ? error.message : String(error)));
            return false;
        }
        assertSession();
        if (String(result?.overrideNeeded) === 'true') {
            if (!await confirmLibraryOverwrite()) return false;
            assertSession();
            continue;
        }
        invalidateCompletions();
        const failure = bundledLibrarySaveError(result);
        if (failure) {
            // A library can already be committed when one of its templates fails.
            try { await api.codeTemplates.libraries(true); } catch { /* Report the original failure. */ }
            assertSession();
            if (failure.cause) await alertThrowable(new Error(failure.cause), failure.message);
            else await alertError(failure.message);
            return false;
        }
        return true;
    }
}

/* Enabled flag lives at channel.exportData.metadata.enabled (ChannelMetadata,
   defaults true). Be defensive: InvalidChannel instances may lack exportData. */
function isEnabled(channel: any) {
    return channel?.exportData?.metadata?.enabled !== false;
}

function isInvalid(channel: any) {
    return String(channel?.['@class'] || '').includes('InvalidChannel');
}

function firstLine(text: any) {
    return String(text || '').split('\n')[0].trim();
}

export function ChannelsView() {
    /* Server data + UI state — React state driving the declarative <TreeTable>,
       the task panes, and the filter bar. Loaded by refresh() (an explicit
       command: mount, manual Refresh, post-action, and the channels:changed
       plugin event). A session-scoped display snapshot survives navigation;
       every mount revalidates it before allowing model-dependent row actions.
       Once loaded, full models remain usable during this mount's refreshes.
       Menu/task actions take EXPLICIT rows/ids computed where they are offered,
       so a context menu can never act on a stale selection. */
    const [data, setData] = useState(readChannelListDisplay);
    const dataRef = useRef(data);
    const { channels, tags, statusById, hasChannels } = data;
    // Keep unsaved removals out of the shared display cache. Dropping the group
    // rows also moves their children into the synthetic Default Group.
    const [removedGroups, setRemovedGroups] = useState(() => new Map<string, any>());
    const removedGroupsRef = useRef(removedGroups);
    const groupGuardRef = useRef<(() => Promise<boolean>) | null>(null);
    const groupChangesPending = removedGroups.size > 0;
    const groups = data.groups.filter(group => !removedGroups.has(group.id));
    const [refreshing, setRefreshing] = useState(true);
    const [actionsReady, setActionsReady] = useState(false);
    const actionsReadyRef = useRef(false);
    const [groupsReady, setGroupsReady] = useState(false);
    const groupsReadyRef = useRef(false);
    // Cache entries are display projections. Only successful reads in this
    // mounted view establish full models; refresh progress does not revoke them.
    const liveModelsRef = useRef({ channels: false, groups: false });
    const mountedRef = useRef(false);
    const importBusyRef = useRef(false);
    const pendingImportRef = useRef<{ content: string; ids: Map<string, string> } | null>(null);
    function importIdsFor(content: string) {
        if (pendingImportRef.current?.content !== content) pendingImportRef.current = { content, ids: new Map() };
        return pendingImportRef.current.ids;
    }
    const [loadError, setLoadError] = useState<string | null>(null);
    const [staleResources, setStaleResources] = useState(() => new Set<string>());
    const refreshGenRef = useRef(0);
    const [selected, setSelected] = useListState('channels:selected', () => new Set());   // channel ids
    const lastClickedRef = useRef<any>(null);                     // shift-range anchor (interaction-only)
    const [selectedGroupIds, setSelectedGroupIds] = useListState('channels:selected-groups', () => new Set<string>());
    const [collapsedGroups, setCollapsedGroups] = useState(() => new Set());   // group ids (default expanded)
    const [filterText, setFilterText] = useListState('channels:filter', () => '');
    // Groups/Channels arrangement + tag display: Swing's filter-bar toggles,
    // one preference shared with the Dashboard.
    const [viewMode, setViewModeState] = useState<ViewMode>(loadViewMode);
    const [tagMode, setTagModeState] = useState<TagMode>(loadTagMode);
    const groupView = viewMode === 'group';
    const groupImportAllowed = useRef(false);
    groupImportAllowed.current = groupView && !filterText.trim() && !groupChangesPending;

    useEffect(() => {
        if (!groupView) setSelectedGroupIds(new Set());
    }, [groupView, setSelectedGroupIds]);

    async function setViewMode(mode: ViewMode) {
        if (mode !== viewMode && removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        setViewModeState(mode);
        saveViewMode(mode);
        // Channel view has no group rows, so a group selection cannot survive it.
        if (mode === 'channel') setSelectedGroupIds(new Set());
    }

    function setTagMode(mode: TagMode) {
        setTagModeState(mode);
        saveTagMode(mode);
    }

    /* ---- grouping --------------------------------------------------------- */

    /* Returns [{ id, name, description, group?, channels: [...] }] — every
       real group plus the synthetic default group for unreferenced channels. */
    function groupedChannels() {
        const byId = new Map(channels.map(c => [c.id, c]));
        const claimed = new Set();
        const rows: any[] = [];
        for (const group of groups) {
            const members: any[] = [];
            for (const ref of api.asList(group.channels, 'channel')) {
                if (!ref || !ref.id) continue;
                claimed.add(ref.id);
                const channel = byId.get(ref.id);
                if (channel) members.push(channel);
            }
            rows.push({ id: group.id, name: group.name, description: group.description || '', group, channels: members });
        }
        rows.push({
            id: DEFAULT_GROUP_ID,
            name: 'Default Group',
            description: 'Channels not part of a group will appear here.',
            channels: channels.filter(c => !claimed.has(c.id))
        });
        return rows;
    }

    function channelTags(channel: any) {
        return tags.filter(t => api.asList(t.channelIds, 'string').includes(channel.id));
    }

    function channelMatchesText(channel: any, text: string) {
        const needle = text.trim().toLowerCase();
        if (!needle) return true;
        if (String(channel.name || '').toLowerCase().includes(needle)) return true;
        return channelTags(channel).some(t => String(t.name || '').toLowerCase().includes(needle));
    }

    function matchesFilter(channel: any) {
        return channelMatchesText(channel, filterText);
    }

    function changeFilter(text: string) {
        setFilterText(text);
        if (!text.trim()) return;
        // Swing restores selection by ID on the filtered tree. Rows removed
        // by a filter stay deselected when the filter is later cleared.
        const visible = (channel: any) => channelMatchesText(channel, text);
        if (selected.size) setSelected(new Set(channels.filter(c => selected.has(c.id) && visible(c)).map(c => c.id)));
        if (selectedGroupIds.size && channels.some(c => !visible(c))) setSelectedGroupIds(new Set(grouped
            .filter(group => selectedGroupIds.has(group.id) && group.channels.some(visible)).map(group => group.id)));
    }

    /* ---- table (Swing channel group tree-table, the declarative <TreeTable>) -- */

    function descriptionCell(text: any) {
        return (
            <span className="inline-block max-w-[288px] truncate align-bottom">
                {firstLine(text)}
            </span>
        );
    }

    function statusCell(channel: any) {
        if (isInvalid(channel)) return <span className="status-cell"><span className="pip err" />Invalid</span>;
        return isEnabled(channel)
            ? <span className="status-cell"><span className="pip ok" />Enabled</span>
            : <span className="status-cell"><span className="pip" /><span className="text-text-dim">Disabled</span></span>;
    }

    // Channel name + tag chips (names, icons, or none per the Tags toggle). The
    // depth indent + twisty are supplied by the TreeTable tree column, so (unlike
    // the legacy) no manual paddingLeft here.
    function nameCell(channel: any) {
        const chips = tagMode === 'off' ? [] : channelTags(channel);
        // Single line, never wrapping: the name always shows in full; extra tags
        // run out to the edge of the (fixed-layout) Name column and clip there via
        // the cell's own overflow:hidden — no premature inner width cap.
        return (
            <span className="inline-flex items-center gap-1.5 flex-nowrap align-middle">
                <span className="shrink-0">{channel.name || ''}</span>
                {chips.length
                    ? <span className="inline-flex gap-1.5 flex-nowrap">
                        {chips.map((tag: any) => {
                            if (tagMode === 'icons') return tagIcon(tag, tag.name);
                            const color = tagRgb(tag, 0.26);
                            return <span key={tag.name} className="tag shrink-0" style={color ? { background: color } : {}}>{tag.name}</span>;
                        })}
                    </span>
                    : null}
            </span>
        );
    }

    // The revision-delta cell: a flagged badge when out of sync, '--' when there
    // is no status, '0' otherwise (Swing parity).
    function revDeltaCell(channel: any) {
        const status = statusById[channel.id];
        const delta = status ? Number(status.deployedRevisionDelta) || 0 : null;
        // A channel is out of sync (needs redeploy) when its saved revision is
        // ahead of the deployed one OR its code templates changed since deploy —
        // so the delta can read 0 yet still be flagged (matches the engine).
        const ctChanged = !!status && (status.codeTemplatesChanged === true || status.codeTemplatesChanged === 'true');
        const outOfSync = delta! > 0 || ctChanged;
        if (delta === null) return '--';
        if (!outOfSync) return '0';
        const revTitle = delta > 0 && ctChanged ? 'Channel and code templates changed since last deployment'
            : delta > 0 ? 'Channel changed since last deployment'
                : 'Code templates changed since last deployment';
        return <span className="cell-flag cell-flag-rev" title={revTitle}>{String(delta)}</span>;
    }

    /* Cell CONTENT for each column, for both group rows and channel rows. The
       TreeTable supplies the <td> (with mono/align), the depth indent, and the
       twisty on the tree column. The leading Status column carries the twisty +
       indent (mirroring the legacy's dedicated leftmost twisty column), which
       keeps the Name cell text clean ('[Default Group]' / the channel name). */
    function treeColumns() {
        return CHANNEL_COLUMNS.map((c: any) => ({
            key: c.key, label: c.label, align: c.key === 'revDelta' ? 'right' : undefined,
            mono: c.key === 'id', tree: c.key === 'status',
            // Raw comparable per column (mirrors render's displayed value). Group rows
            // return null for columns they leave blank/'--' so those sort last.
            sortValue: (n: any) => {
                const isGroup = n.kind === 'group';
                switch (c.key) {
                    case 'status': {
                        if (isGroup) return null;
                        const ch = n.channel;
                        return isInvalid(ch) ? 'invalid' : (isEnabled(ch) ? 'enabled' : 'disabled');
                    }
                    case 'dataType': return isGroup ? null
                        : String(n.channel.sourceConnector?.transformer?.inboundDataType || '').toLowerCase();
                    case 'name': return isGroup
                        ? String(n.group.name || '').toLowerCase()
                        : String(n.channel.name || '').toLowerCase();
                    case 'id': return isGroup
                        ? String(n.group.id === DEFAULT_GROUP_ID ? 'Default Group' : (n.group.id || '')).toLowerCase()
                        : String(n.channel.id || '').toLowerCase();
                    case 'description': return isGroup
                        ? String(firstLine(n.group.description) || '').toLowerCase()
                        : String(firstLine(n.channel.description) || '').toLowerCase();
                    case 'revDelta': {
                        if (isGroup) return null;
                        const status = statusById[n.channel.id];
                        return status ? Number(status.deployedRevisionDelta) || 0 : null;
                    }
                    case 'lastDeployed': {
                        if (isGroup) return null;
                        const status = statusById[n.channel.id];
                        return status ? (status.deployedDate?.time ?? 0) : null;
                    }
                    case 'lastModified': return isGroup ? null
                        : (n.channel.exportData?.metadata?.lastModified?.time ?? 0);
                    default: return null;
                }
            },
            render: (n: any) => {
                const isGroup = n.kind === 'group';
                switch (c.key) {
                    case 'status': return isGroup ? '' : statusCell(n.channel);
                    case 'dataType': return isGroup ? '' : (n.channel.sourceConnector?.transformer?.inboundDataType || '');
                    case 'name': return isGroup
                        ? <span className="font-bold">{`[${n.group.name}]`}</span>
                        : nameCell(n.channel);
                    case 'id': return isGroup
                        ? <span className="text-text-faint">{n.group.id === DEFAULT_GROUP_ID ? 'Default Group' : (n.group.id || '--')}</span>
                        : <span className="text-text-faint">{n.channel.id || ''}</span>;
                    case 'description': return isGroup
                        ? <span className="text-text-dim">{descriptionCell(n.group.description)}</span>
                        : descriptionCell(n.channel.description);
                    case 'revDelta': return isGroup ? '--' : revDeltaCell(n.channel);
                    case 'lastDeployed': return isGroup ? '--'
                        : (statusById[n.channel.id] ? fmtDate(statusById[n.channel.id].deployedDate) : '--');
                    case 'lastModified': return isGroup ? '--' : fmtDate(n.channel.exportData?.metadata?.lastModified);
                    default: return '';
                }
            }
        }));
    }

    function onRowSelect(node: any, e: any, visibleRows: { key: string }[] = []) {
        if (!actionsReadyRef.current || (node.kind === 'group' && !groupsReadyRef.current)) return;
        const key = node.kind === 'group' ? 'grp:' + node.id : 'ch:' + node.channel.id;
        let keys = new Set<string>([key]);
        if (e.shiftKey && lastClickedRef.current) {
            const start = visibleRows.findIndex(row => row.key === lastClickedRef.current);
            const end = visibleRows.findIndex(row => row.key === key);
            if (start >= 0 && end >= 0) {
                keys = new Set(visibleRows.slice(Math.min(start, end), Math.max(start, end) + 1).map(row => row.key));
            }
        } else if (e.metaKey || e.ctrlKey) {
            keys = new Set(selectedRowKeys);
            if (keys.has(key)) keys.delete(key);
            else keys.add(key);
        }
        if (!e.shiftKey || !lastClickedRef.current) lastClickedRef.current = key;
        const groupIds = new Set<string>();
        const channelIds = new Set<string>();
        for (const item of keys) {
            if (item.startsWith('grp:')) groupIds.add(item.slice(4));
            else channelIds.add(item.slice(3));
        }
        setSelectedGroupIds(groupIds);
        setSelected(channelIds);
    }

    function toggleGroupCollapse(groupId: any) {
        setCollapsedGroups(prev => {
            const next = new Set(prev);
            next.has(groupId) ? next.delete(groupId) : next.add(groupId);
            return next;
        });
    }

    function onRowActivate(node: any) {
        // Double-click: a group toggles its collapse; a channel opens the editor.
        // Editor navigation needs only the ID, never a cached channel model.
        if (node.kind === 'group') {
            if (!groupsReadyRef.current) return;
            toggleGroupCollapse(node.group.id);
        } else router.navigate(`/channels/${node.channel.id}/edit`);
    }

    // Right-click on blank space (empty list, or below the rows): clear any
    // selection and offer the channel-panel background actions — the Swing
    // MirthTree background popup, so New Channel is reachable when the list is empty.
    function onEmptyMenu(e: any, clearSelection = true) {
        e.preventDefault();
        if (clearSelection && (selected.size || selectedGroupIds.size)) {
            setSelected(new Set());
            lastClickedRef.current = null;
            setSelectedGroupIds(new Set());
        }
        // Group tasks exist only in Group view (Swing drops the Group Tasks pane
        // in channel mode).
        contextMenu(e.clientX, e.clientY, [
            { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: refreshTask },
            '-',
            { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() },
            { label: 'Import Channel', icon: 'import', task: 'doImportChannel', group: 'channel', onClick: () => importFiles('channel') },
            { label: 'Export All Channels', icon: 'export', task: 'doExportAllChannels', group: 'channel', disabled: !actionsReady, onClick: () => exportAllTask() },
            ...(groupView ? [
                '-' as const,
                saveGroupsMenuItem,
                { label: 'New Group', icon: 'plus', task: 'doNewGroup', group: 'channelGroup', onClick: () => newGroupTask() },
                { label: 'Import Group', icon: 'import', task: 'doImportGroup', group: 'channelGroup', hidden: hasFilter || groupChangesPending, onClick: () => importFiles('group') },
                { label: 'Export All Groups', icon: 'export', task: 'doExportAllGroups', group: 'channelGroup', hidden: groupChangesPending, disabled: !groupsReady, onClick: () => exportGroupsTask() }
            ] : [])
        ]);
    }

    function onRowMenu(node: any, e: any) {
        e.preventDefault();
        if (!actionsReadyRef.current) return;
        // A mixed selection has no single-channel or single-group backup action.
        // Keep its selection when opening the common menu on a selected row.
        if (mixedSelection && (node.kind === 'group' ? selectedGroupIds.has(node.id) : selected.has(node.channel.id))) {
            onEmptyMenu(e, false);
            return;
        }
        if (node.kind === 'group') {
            if (!groupsReadyRef.current) return;
            const rows = selectedGroupIds.has(node.id) ? selectedGroupRows : [node.group];
            if (!selectedGroupIds.has(node.id)) onRowSelect(node, {});
            const isRealGroup = rows.length === 1 && node.group.id !== DEFAULT_GROUP_ID;
            const group = node.group.group || node.group;   // the raw engine group object
            contextMenu(e.clientX, e.clientY, [
                { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: refreshTask },
                '-',
                saveGroupsMenuItem,
                { label: 'New Group', icon: 'plus', task: 'doNewGroup', group: 'channelGroup', onClick: () => newGroupTask() },
                { label: 'Edit Group Details', icon: 'edit', task: 'doEditGroupDetails', group: 'channelGroup', hidden: !isRealGroup || hasFilter, onClick: () => editGroupTask(group) },
                { label: 'Delete Group', icon: 'trash', danger: true, task: 'doDeleteGroup', group: 'channelGroup', hidden: !canDeleteGroups(rows), onClick: () => deleteGroupTask(rows) },
                '-',
                { label: 'Import Group', icon: 'import', task: 'doImportGroup', group: 'channelGroup', hidden: hasFilter || groupChangesPending, onClick: () => importFiles('group') },
                { label: 'Export Group', icon: 'export', task: 'doExportGroup', group: 'channelGroup', hidden: groupChangesPending, onClick: () => exportGroupsTask(rows) },
                { label: 'Export All Groups', icon: 'export', task: 'doExportAllGroups', group: 'channelGroup', hidden: groupChangesPending, onClick: () => exportGroupsTask() },
                '-',
                { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() }
            ]);
            return;
        }
        const channel = node.channel;
        // The menu acts on the selection that includes this row, else on just this
        // row (which also becomes the selection) — computed HERE so the menu items
        // can never read a stale selection after the setState.
        const rows = selected.has(channel.id)
            ? selectedChannelRows
            : [channel];
        if (!selected.has(channel.id)) {
            lastClickedRef.current = 'ch:' + channel.id;
            setSelected(new Set([channel.id]));
            setSelectedGroupIds(new Set());
        }
        // Plugin-contributed per-channel actions (platform.registerChannelAction),
        // e.g. "View History". Shown for a single-channel selection unless the
        // action supplies its own isEnabled. Mirrors Swing's ChannelPanelPlugin tasks.
        const actionCtx = { platform, channel, selectedIds: new Set(rows.map(c => c.id)) };
        const singleSel = rows.length === 1;
        const pluginItems = platform.channelActions()
            .filter((a: any) => (a.isEnabled ? a.isEnabled(actionCtx) : singleSel))
            .map((a: any): any => ({
                label: a.label, icon: a.icon, task: a.task, group: a.group || 'channel',
                onClick: () => { if (actionsReadyRef.current) a.onInvoke(channel, actionCtx); }
            }));
        // Full Swing channelPopupMenu (ChannelPanel) — the whole Channel Tasks
        // list, with Swing's visibility rules: Deploy needs at least one enabled
        // channel in the selection (disabled channels are never deployed), Enable
        // needs a disabled one, Disable an enabled one, and Move to Group exists
        // only in Group view.
        const anyEnabled = rows.some(isEnabled);
        const anyDisabled = rows.some((c: any) => !isEnabled(c));
        contextMenu(e.clientX, e.clientY, [
            { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: refreshTask },
            { label: 'Redeploy All', icon: 'deploy', task: 'doRedeployAll', group: 'channel', onClick: () => redeployAllTask() },
            '-',
            { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() },
            { label: 'Import Channel', icon: 'import', task: 'doImportChannel', group: 'channel', onClick: () => importFiles('channel') },
            { label: 'Export All Channels', icon: 'export', task: 'doExportAllChannels', group: 'channel', onClick: () => exportAllTask() },
            '-',
            { label: 'Edit Channel', icon: 'edit', task: 'doEditChannel', group: 'channel', onClick: () => router.navigate(`/channels/${channel.id}/edit`) },
            { label: 'View Messages', icon: 'messages', task: 'doViewMessages', group: 'channel', onClick: () => messagesTask(rows) },
            '-',
            { label: 'Deploy Channel', icon: 'deploy', task: 'doDeployChannel', group: 'channel', hidden: !anyEnabled, onClick: () => deployTask(rows) },
            { label: 'Enable Channel', icon: 'check', task: 'doEnableChannel', group: 'channel', hidden: !anyDisabled, onClick: () => setEnabledTask(true, rows) },
            { label: 'Disable Channel', icon: 'x', task: 'doDisableChannel', group: 'channel', hidden: !anyEnabled, onClick: () => setEnabledTask(false, rows) },
            '-',
            { label: 'Clone Channel', icon: 'copy', task: 'doCloneChannel', group: 'channel', onClick: () => cloneTask(rows) },
            { label: 'Export Channel', icon: 'export', task: 'doExportChannel', group: 'channel', onClick: () => exportTask(rows) },
            { label: 'Move to Group…', icon: 'folder', task: 'doAssignChannelToGroup', group: 'channelGroup', hidden: !groupView || !groupsReady, onClick: () => moveToGroupTask(rows) },
            ...(pluginItems.length ? ['-', ...pluginItems] : []),
            '-',
            { label: 'Delete Channel', icon: 'trash', danger: true, task: 'doDeleteChannel', group: 'channel', onClick: () => deleteTask(rows) }
        ]);
    }

    // Drop a dragged channel onto a group row to re-group it. The whole current
    // channel selection moves when the dragged channel is part of it (legacy
    // dragstart behavior); otherwise just the dragged channel.
    async function onRowDrop(fromKey: any, toNode: any) {
        if (!groupsReadyRef.current) return;
        if (toNode.kind !== 'group') return;
        const id = String(fromKey || '').replace(/^ch:/, '');
        if (!id) return;
        const ids = selected.has(id) ? new Set(selected) : new Set([id]);
        const targets = [...ids].map(id => channels.find(c => c.id === id) || { id });
        if (await confirmDialog('Move to Group',
            `Move ${describeTargets('channel', targets)} to group "${toNode.group.name}"?`,
            { okLabel: 'Move' })) {
            await moveChannelsToGroup(ids, toNode.group.id);
        }
    }

    const byName = (a: any, b: any) => String(a.name || '').localeCompare(String(b.name || ''));

    /* ---- data --------------------------------------------------------------- */

    /* Mutable data is read through refs so the mount's plugin listener always
       merges into the latest snapshot. Departed/superseded requests cannot
       repopulate the shared cache or change the new view's state. */
    async function refreshTask() {
        if (await resolveGroupChanges(true, false)) await refresh();
    }

    async function refresh() {
        if (!mountedRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const gen = ++refreshGenRef.current;
        setRefreshing(true);
        const results: any[] = await Promise.allSettled([
            api.channels.list(),
            api.channelGroups.list(),
            api.server.channelTags(),
            api.status.list()
        ]);
        try { assertSession(); } catch { return; }
        if (!mountedRef.current || gen !== refreshGenRef.current) return;
        const [channelResult, groupResult, tagResult, statusResult] = results;
        const next = { ...dataRef.current };
        const denied = (result: any) => result.status === 'rejected' && [401, 403].includes(result.reason?.status);
        if (denied(channelResult)) { next.channels = []; next.hasChannels = false; setSelected(new Set()); }
        if (denied(groupResult)) { next.groups = []; setSelectedGroupIds(new Set()); }
        if (denied(tagResult)) next.tags = [];
        if (denied(statusResult)) next.statusById = {};
        const reads: [string, any][] = [
            ['channels', channelResult],
            ['groups', groupResult],
            ['tags', tagResult],
            ['statuses', statusResult]
        ];
        const failures = reads.filter(([, result]) => result.status === 'rejected')
            .map(([label, result]: any) => `${label}: ${loadErrorMessage(result.reason, label)}`);
        setStaleResources(new Set(reads
            .filter(([, result]) => result.status === 'rejected' && !denied(result))
            .map(([label]) => label)));

        if (channelResult.status === 'fulfilled') {
            const channelList = channelResult.value;
            const nextChannels = channelList.filter((c: any) => c && c.id);
            next.channels = nextChannels;
            next.hasChannels = true;
            // Prune only when the authoritative channel request succeeded.
            const ids = new Set(nextChannels.map((c: any) => c.id));
            setSelected(prev => {
                const next = new Set([...prev].filter((id: any) => ids.has(id)));
                return next.size === prev.size ? prev : next;
            });
        }
        if (groupResult.status === 'fulfilled') {
            const nextGroups = groupResult.value.filter((g: any) => g && g.id);
            next.groups = nextGroups;
            const ids = new Set(nextGroups.map((group: any) => group.id));
            setSelectedGroupIds(prev => new Set([...prev].filter(id => id === DEFAULT_GROUP_ID || ids.has(id))));
        }
        if (tagResult.status === 'fulfilled') next.tags = tagResult.value;
        if (statusResult.status === 'fulfilled') {
            const byId: any = {};
            for (const st of statusResult.value) {
                if (st && st.channelId) byId[st.channelId] = st;
            }
            next.statusById = byId;
        }

        dataRef.current = next;
        setData(next);
        cacheChannelListDisplay(next);
        // Preserve the last full models through transient failures, as during
        // ordinary refreshes before navigation caching. Denials revoke them;
        // successful empty/subset responses above still replace and prune rows.
        // Groups have independent permission/provenance and may finish loading
        // on a different refresh from channels. Summaries never grant readiness.
        for (const [resource, result] of [['channels', channelResult], ['groups', groupResult]] as const) {
            if (result.status === 'fulfilled') liveModelsRef.current[resource] = true;
            else if (denied(result)) liveModelsRef.current[resource] = false;
        }
        actionsReadyRef.current = liveModelsRef.current.channels;
        groupsReadyRef.current = actionsReadyRef.current && liveModelsRef.current.groups;
        setActionsReady(actionsReadyRef.current);
        setGroupsReady(groupsReadyRef.current);
        setRefreshing(false);

        if (failures.length) {
            const message = failures.join('; ');
            setLoadError(message);
            toast(`Failed to load ${message}`, 'error');
        } else {
            setLoadError(null);
        }
    }

    /* ---- selection helpers ---------------------------------------------------- */

    const hasFilter = !!filterText.trim();
    const shownChannels = hasFilter ? channels.filter(matchesFilter) : channels;
    const reducedByFilter = shownChannels.length !== channels.length;
    const shownIds = new Set(shownChannels.map(channel => channel.id));
    const grouped = hasChannels && (channels.length || groups.length) ? groupedChannels() : [];
    const shownGroups = grouped.map(group => ({
        group,
        channels: reducedByFilter ? group.channels.filter((channel: any) => shownIds.has(channel.id)) : group.channels
    })).filter(row => !reducedByFilter || row.channels.length > 0);
    const selectedGroups = groupView && groupsReady ? shownGroups.filter(row => selectedGroupIds.has(row.group.id)) : [];
    const selectedGroupRows = selectedGroups.map(row => row.group);
    const selectedChannelRows = actionsReady ? shownChannels.filter(channel => selected.has(channel.id)) : [];

    // Swing expands selected groups from the filtered tree even when collapsed.
    // A mixed selection can contain both a group and one of its visible children.
    const targets = new Map(selectedChannelRows.map(channel => [channel.id, channel]));
    for (const row of selectedGroups) {
        for (const channel of row.channels) targets.set(channel.id, channel);
    }
    const operationalChannels = [...targets.values()];
    usePaletteContext({
        kind: 'channel', surface: 'channels',
        channelIds: operationalChannels.map(channel => channel.id),
        channels: operationalChannels
    });

    const requireSingle = (rows: any) => {
        if (!actionsReadyRef.current) return null;
        if (rows.length !== 1) { toast('Select a single channel', 'warn'); return null; }
        return rows[0];
    };

    const requireAny = (rows: any) => {
        if (!actionsReadyRef.current) return null;
        if (!rows.length) { toast('Select a channel first', 'warn'); return null; }
        return rows;
    };

    /* ---- channel tasks ----------------------------------------------------------- */

    async function redeployAllTask() {
        if (!await confirmDialog('Redeploy All', 'Undeploy and redeploy all channels?', { okLabel: 'Redeploy' })) return;
        try {
            await api.engine.redeployAll();
            toast('Redeploying all channels');
            router.navigate('/dashboard');
        } catch (e: any) {
            errorModal('Redeploy Failed', e);
        }
    }

    // Classic path: seed a blank channel and open the tabbed editor on the Summary
    // tab with the Name field focused (the editor focuses it when isNew).
    function startClassicChannel() {
        const channel = newChannel('', store.getState('serverVersion') || '4.5.2');
        channelEditState(channel, true);
        store.setState('editingChannel', channel);
        router.navigate(`/channels/${channel.id}/edit?new=1`);
    }

    const startGuidedChannel = () => router.navigate('/channels/new/guided?fresh=1');

    // New Channel: honor the saved default builder (Settings → Administrator), or
    // show a chooser when the default is "Ask each time". The chooser's "Remember
    // my choice" writes the picked builder to that default so it stops asking.
    async function newTask() {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        const pref = getPref('newChannelDefault');
        if (pref === 'classic') return startClassicChannel();
        if (pref === 'guided') return startGuidedChannel();
        openNewChannelChooser();
    }

    function openNewChannelChooser() {
        let remember = false;
        const card = (mode: any, iconName: any, title: any, desc: any) => h('button', {
            class: 'panel !mt-0 appearance-none text-[var(--text)] text-left p-3 flex gap-3 items-start cursor-pointer w-full hover:border-accent',
            style: { font: 'inherit' },
            onClick: () => {
                if (remember) setPrefs({ newChannelDefault: mode });
                m.close();
                if (mode === 'guided') startGuidedChannel(); else startClassicChannel();
            }
        }, icon(iconName, 20),
            h('div', h('div', { class: 'font-semibold' }, title), h('div.hint', desc)));
        const m = modal({
            title: 'New Channel',
            body: h('div', { class: 'flex flex-col gap-2.5 min-w-[396px]' },
                card('classic', 'edit', 'Classic editor', 'The full tabbed editor — every option on one screen.'),
                card('guided', 'wand', 'Wizard', 'A step-by-step guided builder: dependencies, options, source, destinations, filters and transforms.'),
                h('label', { class: 'flex items-center gap-2 mt-2 text-text-dim' },
                    h('input', { type: 'checkbox', onChange: (e: any) => { remember = e.target.checked; } }),
                    'Remember my choice (set as default)')),
            buttons: [{ label: 'Cancel' }]
        });
    }

    async function importTask(file: BackupFile, openEditor: boolean, kind: ImportKind, assertSession: () => void) {
        try {
            assertSession();
            const content = String(file.content || '').trim();
            const importIds = importIdsFor(content);
            let channel: Element | undefined;
            let obj;
            try {
                if (file.doc) {
                    const root = file.doc.documentElement;
                    if (root.tagName !== 'channel') throw new Error('Not a valid channel XML file');
                    [channel] = standaloneChannelReader(root, 'import')(root);
                } else {
                    obj = JSON.parse(content);
                    if (obj && typeof obj === 'object' && obj.channel) obj = obj.channel;
                    normalizeChannelDataTypeArrays(obj);
                }
            } catch (error) {
                if (openEditor) await alertThrowable(error, invalidFileMessage(kind, error));
                return;
            }
            const existingChannels = await api.channels.list();
            assertSession();
            let result;
            if (channel) {
                result = await importChannelElement(channel, existingChannels, { assertSession, importIds, openEditor });
            } else {
                const resolved = await resolveImportName(obj.name || '', obj.id || '', existingChannels, assertSession, importIds);
                assertSession();
                if (!resolved) return;
                const bundled = api.asList(obj.exportData && obj.exportData.codeTemplateLibraries, 'codeTemplateLibrary')
                    .filter(l => l && typeof l === 'object');
                if (resolved.id !== obj.id) {
                    for (const lib of bundled) {
                        const ids = new Set(api.asList(lib.enabledChannelIds, 'string').map(String));
                        ids.delete(String(obj.id)); ids.add(resolved.id);
                        lib.enabledChannelIds = { string: [...ids] };
                    }
                    obj.id = resolved.id;
                }
                obj.name = resolved.name;
                obj.revision = resolved.revision;
                if (bundled.length) {
                    const choice = await promptImportLibraries(resolved.name);
                    assertSession();
                    if (choice === 'cancel') return;
                    if (choice === 'yes') {
                        validateImported(bundled);
                        if (await importLibraryObjectsJson(consolidateBundledLibraries([{ libraries: bundled, channelId: obj.id }]), assertSession, importIds) === false) return;
                    }
                }
                if (obj.exportData) delete obj.exportData.codeTemplateLibraries;
                assertSession();
                result = await finishChannelImport(resolved, obj, openEditor, assertSession);
            }
            if (!result) return;
            pendingImportRef.current = null;
            if (!openEditor) await refresh();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            await alertThrowable(e);
            await refresh();
        }
    }

    /* Exports use the engine's own XStream XML (Accept: application/xml) so the
       files are interchangeable with the Swing Administrator. The engine bundles
       the channel's code template libraries into exportData when asked
       (includeCodeTemplateLibraries) — same format the Swing client produces. */
    async function exportTask(rows: any) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        if (!requireAny(rows)) return;
        if (rows.length > 1) return exportChannelZip(rows);
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        try {
            await exportSavedChannel(rows[0], assertSession);
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    async function exportAllTask() {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        return exportChannelZip(channels);
    }

    async function exportChannelZip(rows: typeof channels) {
        if (!actionsReadyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        if (!rows.length) return;
        try {
            const ids = rows.map(channel => String(channel.id));
            const selectedIds = new Set(ids);
            const includeLibs = await chooseExportLibraries(ids, assertSession, 'batch');
            assertSession();
            if (includeLibs == null) return;
            await saveFile('channels.zip', 'application/zip', async () => {
                const fetched = await fetchBackupChannels('/channels', ids, includeLibs, assertSession);
                // Swing fixes the roster when the action begins, including Export All.
                const elements = fetched.filter(element => selectedIds.has(element.querySelector(':scope > id')?.textContent || ''));
                const returnedIds = new Set(elements.map(element =>
                    [...element.children].find(c => c.tagName === 'id')?.textContent).filter(Boolean));
                const missing = ids.filter(id => !returnedIds.has(id));
                if (missing.length) throw new Error(`The engine omitted ${missing.length} channel${missing.length === 1 ? '' : 's'} from the export`);
                const zip = createZip();
                const used = new Set<string>();
                for (const element of elements) {
                    const direct = (tag: string) => [...element.children].find(c => c.tagName === tag)?.textContent;
                    zip.add(exportFileName(direct('name'), direct('id') || 'channel', used), serializeChannelExport(element));
                }
                return zip.blob();
            }, assertSession, backupWriteFeedback(ids.length));
            assertSession();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    async function cloneTask(rows: any) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        const channel = requireSingle(rows);
        if (!channel) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        try {
            const current = await api.channels.get(channel.id);
            assertSession();
            if (!current || current.id !== channel.id) throw new Error('Channel is no longer available. Refresh and try again.');
            const copy = structuredClone(current);
            normalizeChannelDataTypeArrays(copy);
            copy.id = uuid();
            copy.name = `${current.name} copy`;
            copy.revision = 0;
            await api.channels.create(copy);
            assertSession();
            toast(`Cloned ${current.name}`);
            refresh();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    async function deleteTask(selRows: any) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        const rows = requireAny(selRows);
        if (!rows) return;
        if (!await confirmDialog('Delete channels', `Permanently delete ${describeTargets('channel', rows)}? This cannot be undone.`, { danger: true, okLabel: 'Delete' })) return;
        for (const channel of rows) {
            try { await api.channels.remove(channel.id); } catch (e: any) { toast(e.message, 'error'); }
        }
        refresh();
    }

    async function setEnabledTask(enabled: boolean, rows: any[]) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        if (!actionsReadyRef.current || !checkTask('channel', enabled ? 'doEnableChannel' : 'doDisableChannel')) return;
        const selected = new Set(rows.map(channel => channel.id));
        const targets = dataRef.current.channels.filter(channel => selected.has(channel.id));
        if (!targets.length) { await alertWarning('Channel no longer exists.'); return; }
        const assertSession = captureEngineSession();
        await withEditorSave(async () => {
            try {
                const ids: string[] = [];
                const failed: { id: string; name: string; reason: string; invalid: boolean }[] = [];
                const models = new Map<string, any>();
                if (enabled) {
                    const xml = await getChannelListXml(targets.map(channel => channel.id));
                    assertSession();
                    for (const element of readExportChannels(xml)) {
                        const id = element.querySelector(':scope > id')?.textContent;
                        if (id && selected.has(id)) {
                            const model = element.querySelector('[reference]') ? channelDraftFromXml(element).model
                                : readXStreamElement(element, channelScalar);
                            models.set(id, model);
                        }
                    }
                }
                for (const target of targets) {
                    const channel = enabled ? models.get(target.id) : target;
                    if (!channel) {
                        failed.push({ id: target.id, name: target.name, reason: 'Channel no longer exists.', invalid: true });
                        continue;
                    }
                    const invalid = isInvalid(channel) || (channel.description === 'This channel is invalid. Verify all required extensions are loaded correctly.'
                        && String(channel.nextMetaDataId) === '1' && !!channel.sourceConnector && !channel.sourceConnector.transportName
                        && !channel.sourceConnector.properties && !channel.sourceConnector.name && !destinationsOf(channel).length);
                    if (invalid) {
                        if (enabled) failed.push({ id: channel.id, name: channel.name, reason: channel.description, invalid: true });
                        continue;
                    }
                    const reason = enabled ? await validateChannelForms(channel, assertSession) : '';
                    if (reason) failed.push({ id: channel.id, name: channel.name, reason, invalid: false });
                    else ids.push(channel.id);
                }
                assertSession();
                let writeError: unknown;
                if (ids.length) {
                    try {
                        if (!checkTask('channel', enabled ? 'doEnableChannel' : 'doDisableChannel')) throw Object.assign(new Error('Forbidden'), { status: 403 });
                        await api.channels.setEnabledMany(ids, enabled);
                    } catch (e) { writeError = e; }
                    assertSession();
                }
                if (failed.length > 1) {
                    await alertError('The following channels are invalid or not configured properly:\n\n'
                        + failed.map(channel => `    ${channel.name} (${channel.id})\n`).join(''));
                } else if (failed.length) {
                    const channel = failed[0];
                    if (channel.invalid) {
                        await alertThrowable(new Error(channel.reason || 'This channel is invalid. Verify all required extensions are loaded correctly.'),
                            `Channel "${channel.name}" is invalid and cannot be enabled.`);
                    } else {
                        await channelValidationError('enable', channel.reason);
                    }
                }
                if (writeError) throw writeError;
            } catch (e) {
                try { assertSession(); } catch { return; }
                if (mountedRef.current) await alertThrowable(e);
            }
            if (mountedRef.current) await refresh();
        }, enabled ? 'Enabling channel...' : 'Disabling channels...');
    }

    async function deployTask(rows: any) {
        if (!actionsReadyRef.current || !checkTask('channel', 'doDeployChannel')) return;
        if (!rows.length) { await alertWarning('Channel no longer exists.'); return; }
        const assertSession = captureEngineSession();
        let progress: { close(): void } | undefined;
        try {
            await runLifecycle('deploy', rows.map((c: any) => c.id), async ids => {
                if (await resolveGroupChanges(true)) router.navigate('/dashboard');
                assertSession();
                progress = toast(ids.length > 1 ? 'Deploying channels...' : 'Deploying channel...', 'info', Infinity);
            });
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            progress?.close();
            await alertThrowable(e);
        } finally {
            if (progress) {
                progress.close();
                void queryClient.invalidateQueries({ queryKey: ['statuses'] });
            }
        }
    }

    function messagesTask(rows: any) {
        const channel = requireSingle(rows);
        if (!channel) return;
        router.navigate(`/messages/${channel.id}`);
    }

    async function saveGroupChanges(change: (groups: any[]) => any[], removedIds: string[] = [], expectedGroups: any[] = []) {
        try {
            return await mutateChannelGroups(change, removedIds, { expectedGroups, confirmOverwrite: confirmGroupOverwrite });
        } catch (e) {
            if (mountedRef.current) await alertGroupSaveFailure(e);
            return false;
        }
    }

    /* Move channels between groups (used by the modal task and drag/drop).
       targetId DEFAULT_GROUP_ID means "remove from all groups". */
    async function moveChannelsToGroup(ids: any, targetId: any) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return false;
        try {
            if (!await saveGroupChanges((updated: any[]) => {
                if (targetId !== DEFAULT_GROUP_ID && !updated.some(g => g.id === targetId)) {
                    throw new Error('The destination group was removed. Refresh and choose another group.');
                }
                for (const group of updated) {
                    let members = api.asList(group.channels, 'channel').filter(m => m && m.id && !ids.has(m.id));
                    if (group.id === targetId) members = members.concat([...ids].map(id => ({ id })));
                    group.channels = members.length ? { channel: members } : null;
                }
                return updated;
            })) return false;
            toast('Channels moved');
            refresh();
            return true;
        } catch (e: any) {
            toast(e.message, 'error');
            return false;
        }
    }

    function moveToGroupTask(selRows: any) {
        if (!groupsReadyRef.current) return;
        const rows = requireAny(selRows);
        if (!rows) return;
        const ids = new Set(rows.map((c: any) => c.id));
        const picker = select(
            [{ value: DEFAULT_GROUP_ID, label: '[Default Group]' },
             ...groups.map(g => ({ value: g.id, label: g.name }))],
            DEFAULT_GROUP_ID);
        modal({
            title: 'Move to Group',
            body: h('div.field',
                h('label', { style: { overflowWrap: 'anywhere' } }, `Move ${describeTargets('channel', rows)} to:`), picker),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Move', primary: true,
                    onClick: async () => !(await moveChannelsToGroup(ids, picker.value)) && false
                }
            ]
        });
    }

    /* ---- group tasks --------------------------------------------------------------- */

    async function newGroupTask() {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        const name = await promptDialog('New Group', 'Group name');
        if (name === null || !name.trim()) return;
        try {
            const created = { id: uuid(), name: name.trim(), revision: 0, description: '', channels: null };
            if (!await saveGroupChanges((updated: any[]) => [...updated, created])) return;
            toast(`Created group ${name.trim()}`);
            refresh();
        } catch (e: any) {
            toast(e.message, 'error');
        }
    }

    /* Group tasks take the target group explicitly (the task pane passes the
       render-resolved current group; the context menu passes its row's group).
       The synthetic Default Group never reaches them — its items are hidden. */
    const requireGroup = (group: any) => {
        if (!groupsReadyRef.current) return null;
        if (!group || group.id === DEFAULT_GROUP_ID) { toast('Select a group row first', 'warn'); return null; }
        return group;
    };

    function updateRemovedGroups(next: Map<string, any>) {
        removedGroupsRef.current = next;
        setRemovedGroups(next);
        if (next.size && !groupGuardRef.current) {
            groupGuardRef.current = () => resolveGroupChanges(true);
            store.setState('navGuard', groupGuardRef.current);
        } else if (!next.size && store.getState('navGuard') === groupGuardRef.current) {
            store.setState('navGuard', null);
            groupGuardRef.current = null;
        }
    }

    function canDeleteGroups(rows: any[]) {
        return !hasFilter && rows.length > 0 && rows.every(row => row.id !== DEFAULT_GROUP_ID);
    }

    function deleteGroupTask(rows: any[]) {
        if (!groupsReadyRef.current || !canDeleteGroups(rows) || !checkTask('channelGroup', 'doDeleteGroup')) return;
        const next = new Map(removedGroupsRef.current);
        for (const row of rows) next.set(row.id, row.group);
        updateRemovedGroups(next);
        setSelectedGroupIds(new Set());
    }

    async function saveRemovedGroups(refreshAfterSave = true) {
        const checkSavePermission = () => {
            if (!checkTask('channelGroup', 'doSaveGroups')) throw Object.assign(new Error('Forbidden'), { status: 403 });
        };
        try { checkSavePermission(); }
        catch (e) { await alertGroupSaveFailure(e); return false; }
        if (!groupsReadyRef.current) { await alertError('Unable to save channel groups.'); return false; }
        return withEditorSave(async () => {
            const removed = removedGroupsRef.current;
            const keepGroups = (list: any[]) => list.filter(group => !removed.has(group.id));
            try {
                if (!await saveGroupChanges(list => {
                    checkSavePermission();
                    if (!groupsReadyRef.current) throw new Error('Channel groups are unavailable.');
                    return keepGroups(list);
                }, [...removed.keys()], [...removed.values()])) return false;
                if (!mountedRef.current) return false;
                const next = { ...dataRef.current, groups: keepGroups(dataRef.current.groups) };
                dataRef.current = next;
                setData(next);
                cacheChannelListDisplay(next);
                updateRemovedGroups(new Map());
                if (refreshAfterSave) await refresh();
                return true;
            } catch (e: any) {
                if (mountedRef.current) toast(e.message, 'error');
                return false;
            }
        }, 'Saving channel groups...');
    }

    async function resolveGroupChanges(allowDiscard: boolean, refreshAfterSave = true) {
        if (!removedGroupsRef.current.size) return true;
        const navigation = router.navigationToken();
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return false; }
        const choice = await new Promise<'save' | 'discard' | 'cancel'>(resolve => modal({
            title: 'Select an Option', defaultButton: 'Yes',
            body: h('div', allowDiscard ? 'Would you like to save the channel groups?'
                : 'You must save the channel group changes before continuing. Would you like to save now?'),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Yes', primary: true, onClick: () => resolve('save') },
                { label: 'No', onClick: () => resolve(allowDiscard ? 'discard' : 'cancel') },
                { label: 'Cancel', onClick: () => resolve('cancel') }
            ]
        }));
        try { assertSession(); } catch { return false; }
        if (!mountedRef.current || router.navigationToken() !== navigation || choice === 'cancel') return false;
        if (choice === 'save') return saveRemovedGroups(refreshAfterSave);
        updateRemovedGroups(new Map());
        return true;
    }

    async function editGroupTask(g: any) {
        if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
        const group = requireGroup(g);
        if (!group) return;
        const nameInput = textInput(group.name || '');
        const descArea = h('textarea', { rows: 4 });
        (descArea as any).value = group.description || '';
        modal({
            title: 'Edit Group Details',
            body: h('div', field('Name', nameInput), field('Description', descArea)),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Save', primary: true,
                    onClick: async () => {
                        const name = nameInput.value.trim();
                        if (!name) { toast('Group name is required', 'warn'); return false; }
                        try {
                            if (!await saveGroupChanges((updated: any[]) => {
                                const target = updated.find(current => current.id === group.id);
                                target.name = name;
                                target.description = (descArea as any).value;
                                return updated;
                            }, [], [group])) return false;
                            toast(`Group "${name}" updated`);
                            refresh();
                        } catch (e: any) {
                            toast(e.message, 'error');
                            return false;
                        }
                    }
                }
            ]
        });
    }

    /* The engine has no direct group import endpoint (only the multipart
       _bulkUpdate), so Swing-format group XML is parsed client-side. Swing group
       exports embed complete <channel> objects; keep those objects available for
       import instead of reducing them to group membership references. */
    function readImportGroups(root: Element) {
        const els = root.tagName === 'channelGroup'
            ? [root]
            : [...root.querySelectorAll(':scope > channelGroup')];
        if (!els.length) throw new Error('No <channelGroup> elements found in the file');
        const readChannels = standaloneChannelReader(root, 'import');
        return els.map(el => {
            const childText = (tag: any) => {
                const child = [...el.children].find(c => c.tagName === tag);
                return child ? child.textContent : '';
            };
            const channelContainer = [...el.children].find(child => child.tagName === 'channels');
            const embeddedChannels = (channelContainer ? readChannels(channelContainer) : [])
                .map(channelEl => {
                    const child = (tag: any) => [...channelEl.children].find(x => x.tagName === tag);
                    return {
                        id: child('id')?.textContent || '',
                        // Group records returned by the engine can contain id-only
                        // references. A Swing export has a direct <name> and the
                        // rest of the complete channel definition.
                        isDefinition: Boolean(child('name')),
                        element: channelEl
                    };
                })
                .filter(channel => channel.id);
            const group: any = {
                id: childText('id') || uuid(),
                name: childText('name') || 'Imported Group',
                revision: 0,
                description: childText('description'),
                channels: null
            };
            return { group, embeddedChannels };
        });
    }

    async function importFiles(kind: ImportKind, dropped?: File[]) {
        if (importBusyRef.current) return;
        let session: () => void;
        try { session = captureEngineSession(); } catch { return; }
        const navigation = router.navigationToken();
        const assertCurrent = () => {
            session();
            if (!mountedRef.current || navigation !== router.navigationToken()) throw new Error('Left Channels during import.');
        };
        importBusyRef.current = true;
        try {
            if (removedGroupsRef.current.size && !await resolveGroupChanges(false)) return;
            assertCurrent();
            const files = dropped ?? await pickLocalFiles(kind === 'group' ? '.xml' : '.xml,.json', kind === 'channel');
            for (const source of files) {
                assertCurrent();
                let file: BackupFile;
                try {
                    file = await readBackupFile(source);
                } catch {
                    assertCurrent();
                    await alertError('Unable to read file.');
                    continue;
                }
                assertCurrent();
                const single = files.length === 1;
                const content = file.content.trim();
                // Frame.readFileToString decrypts this envelope before migration
                // detection. Only Swing has the engine's configured JCE decryptor.
                if (content.startsWith('{enc}')) {
                    const error = new Error('The web client cannot decrypt this backup. Import it with the Swing Administrator connected to the engine that encrypted it.');
                    await alertThrowable(error, invalidFileMessage(kind, error));
                    continue;
                }
                const xml = kind === 'group' || content.startsWith('<') || (!content.startsWith('{') && !content.startsWith('[') && !/\.json$/i.test(file.name));
                if (xml && !file.xmlError) {
                    try { file.doc = parseImportDocument(content, 'Not a valid XML file'); }
                    catch (error) { file.xmlError = error as Error; }
                }
                const root = file.doc?.documentElement;
                const group = kind === 'group' || (kind === 'drop' && (root?.tagName === 'channelGroup' ||
                    (root?.tagName === 'list' && !!root.querySelector(':scope > channelGroup'))));
                if (group ? !groupImportAllowed.current || !checkTask('channelGroup', 'doImportGroup') : !checkTask('channel', 'doImportChannel')) continue;
                if (single && xml) {
                    const verdict = checkImportVersionFromDoc(file.doc, kind === 'drop' ? 'channel or group' : kind);
                    if (verdict.action === 'block') { await alertInformation(verdict.message!); continue; }
                    if (verdict.action === 'confirm' && !await optionYesNo('Select an Option', verdict.message!)) continue;
                    assertCurrent();
                }
                if (file.xmlError) {
                    if (single) await alertThrowable(file.xmlError, invalidFileMessage(kind, file.xmlError));
                    continue;
                }
                if (group) await importGroupFile(file, single, kind, assertCurrent);
                else await importTask(file, single, kind, assertCurrent);
            }
        } catch (error) {
            try { assertCurrent(); } catch { return; }
            await alertThrowable(error);
        } finally {
            importBusyRef.current = false;
        }
    }

    function onFileDrag(event: React.DragEvent, drop: boolean) {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
        if (drop) void importFiles('drop', Array.from(event.dataTransfer.files));
    }

    async function importGroupFile(file: BackupFile, showAlerts: boolean, kind: ImportKind, assertSession: () => void) {
        try {
            const importIds = importIdsFor(file.content.trim());
            let parsed: ReturnType<typeof readImportGroups>;
            try {
                parsed = readImportGroups(file.doc!.documentElement);
            } catch (error) {
                if (showAlerts) await alertThrowable(error, invalidFileMessage(kind, error));
                return;
            }
            // All prerequisite reads finish before any library or channel write.
            const [baselineGroups, knownChannels] = await Promise.all([api.channelGroups.list(), api.channels.list()]);
            assertSession();
            const resolvedChannelIds = new Map<string, string>();
            const failedChannelIds = new Set<string>();
            const missingMemberIds = new Set<string>();
            // Resolve imported channel identities before saving library bindings.
            // Swing saves libraries first, but then changing a channel ID would
            // leave those bindings on the old channel. All writes still happen
            // library-first; only the conflict decisions happen beforehand.
            const preparedChannels = new Map<string, any>();
            const reservedChannels = structuredClone(knownChannels);
            for (const { embeddedChannels } of parsed) {
                for (const embedded of embeddedChannels) {
                    if (!embedded.isDefinition || preparedChannels.has(embedded.id) || failedChannelIds.has(embedded.id)) continue;
                    const name = [...embedded.element.children].find(child => child.tagName === 'name')?.textContent || '';
                    const resolved = await resolveImportName(name, embedded.id, reservedChannels, assertSession, importIds);
                    assertSession();
                    if (!resolved) { failedChannelIds.add(embedded.id); continue; }
                    preparedChannels.set(embedded.id, resolved);
                    const previous = reservedChannels.find(channel => channel.id === resolved.id);
                    if (previous) Object.assign(previous, resolved);
                    else reservedChannels.push(resolved);
                }
            }
            const imported: { group: any; replacedId?: string }[] = [];
            let plannedGroups: any[] = structuredClone(baselineGroups);

            const bundles: { libraries: any[]; channelId: string }[] = [];
            for (const { embeddedChannels } of parsed) {
                for (const embedded of embeddedChannels) {
                    if (!embedded.isDefinition || failedChannelIds.has(embedded.id)) continue;
                    const channelId = preparedChannels.get(embedded.id)?.id ?? embedded.id;
                    migrateChannelExportFields(embedded.element, channelId);
                    const elements = [...embedded.element.querySelectorAll('exportData > codeTemplateLibraries > codeTemplateLibrary')];
                    const libraries = bundledLibrariesFromXml(elements);
                    for (const library of libraries) {
                        // Rebind both sides of the imported membership before
                        // merging associations already saved on this engine.
                        for (const field of ['enabledChannelIds', 'disabledChannelIds'] as const) {
                            const ids = api.asList(library[field], 'string').map(String);
                            const resolvedIds = new Set(ids.map(id => preparedChannels.get(id)?.id ?? id));
                            library[field] = resolvedIds.size ? { string: [...resolvedIds] } : '';
                        }
                    }
                    bundles.push({ libraries, channelId });
                }
            }
            const bundledLibraries = consolidateBundledLibraries(bundles);
            if (bundledLibraries.length) {
                const groupName = parsed.length === 1 ? parsed[0].group.name : file.name;
                const choice = await promptImportLibraries(groupName, 'Group');
                assertSession();
                if (choice === 'cancel') return;
                if (choice === 'yes' && await importLibraryObjectsJson(bundledLibraries, assertSession, importIds) === false) return;
                assertSession();
            }

            // Import definitions first, so an ID-only reference preceding its
            // definition in a later exported group cannot suppress that import.
            for (const { embeddedChannels } of parsed) {
                for (const embedded of embeddedChannels) {
                    if (!embedded.isDefinition || failedChannelIds.has(embedded.id) || resolvedChannelIds.has(embedded.id)) continue;
                    let resolved: any;
                    try {
                        resolved = await importChannelElement(embedded.element, knownChannels, {
                            importLibraries: false, assertSession, importIds,
                            resolvedIdentity: preparedChannels.get(embedded.id)
                        });
                        assertSession();
                    } catch (e: any) {
                        assertSession();
                        failedChannelIds.add(embedded.id);
                        await alertThrowable(e);
                        assertSession();
                        continue;
                    }
                    if (resolved === false) {
                        failedChannelIds.add(embedded.id);
                        continue;
                    }
                    resolvedChannelIds.set(embedded.id, resolved.id);
                    const previous = knownChannels.find((channel: any) => channel.id === resolved.id);
                    if (previous) Object.assign(previous, resolved);
                    else knownChannels.push(resolved);
                }
            }
            for (const { group, embeddedChannels } of parsed) {
                const refs = new Map<string, { id: string }>();
                for (const embedded of embeddedChannels) {
                    if (failedChannelIds.has(embedded.id)) continue;
                    const finalId = resolvedChannelIds.get(embedded.id) || embedded.id;
                    if (!knownChannels.some(channel => channel.id === finalId)) {
                        missingMemberIds.add(finalId);
                        failedChannelIds.add(embedded.id);
                        continue;
                    }
                    refs.set(finalId, { id: finalId });
                }
                group.channels = refs.size ? { channel: [...refs.values()] } : null;
                // The default group transports ungrouped channels and is never persisted.
                if (group.id === ENGINE_DEFAULT_GROUP_ID || group.name === ENGINE_DEFAULT_GROUP_NAME) continue;
                let generatedIds = 0;
                const resolved = await resolveGroupImport(plannedGroups, group, {
                    overwrite: async () => {
                        const result = await optionYesNo('Select an Option', "Would you like to overwrite the existing group?  Choose 'No' to create a new group.");
                        assertSession();
                        return Boolean(result);
                    },
                    rename: async name => {
                        const result = await promptDialog('Input', 'Please enter a new name for the group.', name, { preserveInitialValue: true, okFirst: true });
                        assertSession();
                        return result;
                    },
                    newId: () => {
                        const key = `group:${imported.length}:${group.id}:${generatedIds++}`;
                        if (!importIds.has(key)) importIds.set(key, uuid());
                        return importIds.get(key)!;
                    }
                });
                assertSession();
                if (!resolved) return;
                if (resolved.replacedId) {
                    // Swing's named overwrite keeps imported membership even if an
                    // existing channel's definition was skipped. New groups use
                    // successful imports only. Never add an ID absent on this engine.
                    for (const embedded of embeddedChannels) {
                        if (!failedChannelIds.has(embedded.id)) continue;
                        const id = preparedChannels.get(embedded.id)?.id ?? embedded.id;
                        if (knownChannels.some(channel => channel.id === id)) refs.set(id, { id });
                    }
                    resolved.group.channels = refs.size ? { channel: [...refs.values()] } : null;
                }
                imported.push(resolved);
                plannedGroups = applyGroupImports(baselineGroups, imported).groups;
            }
            if (imported.length) {
                const { removedIds } = applyGroupImports(baselineGroups, imported);
                try {
                    const saved = await mutateChannelGroups(latest => {
                        assertSession();
                        return applyGroupImports(latest, imported).groups;
                    }, removedIds, { expectedGroups: baselineGroups, guardedRetry: true, confirmOverwrite: async () => {
                        const answer = await confirmGroupOverwrite();
                        assertSession();
                        return answer;
                    } });
                    if (!saved) return;
                } catch (error) {
                    assertSession();
                    await alertGroupSaveFailure(error);
                    return;
                }
            }
            if (missingMemberIds.size) {
                toast(`Group import skipped missing channel IDs: ${[...missingMemberIds].join(', ')}`, 'warn');
            }
            pendingImportRef.current = null;
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            await alertThrowable(e);
        } finally {
            try { assertSession(); await refresh(); } catch { /* A changed session owns its own refresh. */ }
        }
    }

    /* GET /channelgroups returns membership references, while Swing's exported
       ChannelGroup contains complete Channel objects. Hydrate those references
       from GET /channels before serializing so this file can recreate both the
       group and its channels when imported on another server. */
    async function groupBackupMembership(groupIds: Set<string> | undefined, assertSession: () => void) {
        assertSession();
        const [groupsXml, inventoryXml] = await Promise.all([
            api.getXml('/channelgroups', undefined, { timeoutMs: null }),
            api.getXml('/channels/idsAndNames', undefined, { timeoutMs: null })
        ]);
        assertSession();
        const { doc: groupsDoc, groups: allGroups } = readChannelGroupDocument(groupsXml);
        const inventory = parseMessageDocument(inventoryXml).documentElement;
        if (inventory.tagName !== 'map') throw new Error('Engine returned invalid channel inventory XML.');
        const authorized = new Set<string>();
        for (const entry of inventory.children) {
            const id = entry.firstElementChild?.textContent;
            if (entry.tagName !== 'entry' || entry.firstElementChild?.tagName !== 'string' || !id || authorized.has(id)) {
                throw new Error('Engine returned invalid channel inventory XML.');
            }
            authorized.add(id);
        }
        const wantsDefault = !groupIds || groupIds.has(DEFAULT_GROUP_ID);
        if (wantsDefault && channels.some(channel => !authorized.has(channel.id))) {
            throw new Error('The engine omitted a channel from the group export. Refresh and export again.');
        }
        const exportGroups = allGroups.filter(group => !groupIds || groupIds.has(group.querySelector(':scope > id')!.textContent!));
        if (groupIds && exportGroups.length !== groupIds.size - Number(wantsDefault)) {
            throw new Error('Channel group not found in the engine XML');
        }

        const refsByGroup = new Map<Element, { container: Element | null; refs: string[] }>();
        const assignedIds = new Set<string>();
        for (const group of allGroups) {
            const container = group.querySelector(':scope > channels');
            const refs = container ? channelXmlElements(container)
                .map(ref => ref.querySelector(':scope > id')?.textContent || '').filter(Boolean) : [];
            for (const id of refs) assignedIds.add(id);
            refsByGroup.set(group, { container, refs });
        }
        // The unassigned members of the synthetic Default Group and the
        // authorized members of named groups come from this action's roster.
        // Keep it fixed through the library prompt and the file chooser.
        const defaultIds = wantsDefault ? [...authorized].filter(id => !assignedIds.has(id)) : [];
        const channelIds = new Set(defaultIds);
        for (const group of exportGroups) {
            for (const id of refsByGroup.get(group)!.refs) if (authorized.has(id)) channelIds.add(id);
        }
        return { groupsDoc, exportGroups, refsByGroup, wantsDefault, defaultIds, channelIds };
    }

    async function channelGroupExportElements(membership: Awaited<ReturnType<typeof groupBackupMembership>>, librarySource: LibrarySource,
        assertSession: () => void) {
        const { groupsDoc, exportGroups, refsByGroup, wantsDefault, defaultIds, channelIds } = membership;
        const channelById = new Map<string, Element>();
        if (channelIds.size) {
            const fullChannels = await fetchBackupChannels('/channels', [...channelIds], librarySource, assertSession);
            for (const channel of fullChannels) {
                const id = channel.querySelector(':scope > id')?.textContent;
                if (id && channelIds.has(id)) channelById.set(id, channel);
            }
            if (channelById.size !== channelIds.size) {
                throw new Error('The engine omitted a channel from the group export. Refresh and export again.');
            }
        }

        for (const groupEl of exportGroups) {
            const entry = refsByGroup.get(groupEl)!;
            let container = entry.container;
            if (!container) {
                container = groupsDoc.createElement('channels');
                groupEl.appendChild(container);
            }
            container.replaceChildren();
            for (const id of entry.refs) {
                const channelEl = channelById.get(id);
                if (!channelEl) {
                    // Swing exports members visible in the channel list. Treat
                    // disappearance of a previously visible member as a failed backup.
                    if (channels.some(channel => channel.id === id)) throw new Error(`Channel ${id} was not returned while exporting its group`);
                    continue;
                }
                container.appendChild(groupsDoc.importNode(channelEl, true));
            }
        }

        let defaultGroup: Element | null = null;
        if (wantsDefault) {
            defaultGroup = groupsDoc.createElement('channelGroup');
            defaultGroup.setAttribute('version', store.getState('serverVersion') || '4.5.2');
            const add = (tag: string, value: string) => {
                const child = groupsDoc.createElement(tag);
                child.textContent = value;
                defaultGroup!.appendChild(child);
            };
            add('id', ENGINE_DEFAULT_GROUP_ID);
            add('name', ENGINE_DEFAULT_GROUP_NAME);
            add('description', 'Channels not part of a group will appear here.');
            const container = groupsDoc.createElement('channels');
            for (const id of defaultIds) container.appendChild(groupsDoc.importNode(channelById.get(id)!, true));
            defaultGroup.appendChild(container);
        }

        return defaultGroup ? [...exportGroups, defaultGroup] : exportGroups;
    }

    async function exportGroupsTask(rows?: any[]) {
        // Swing exports the groups present in the filtered tree, with all
        // authorized members of each chosen group.
        if (!rows && hasFilter) rows = shownGroups.map(({ group }) => group);
        if (!groupsReadyRef.current || rows?.length === 0) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        try {
            const groupIds = rows ? new Set<string>(rows.map(group => group.id)) : undefined;
            const membership = await groupBackupMembership(groupIds, assertSession);
            const libraries = await chooseExportLibraries([...membership.channelIds], assertSession, 'batch');
            assertSession();
            if (libraries == null) return;
            const onlyGroup = membership.exportGroups[0];
            const groupCount = membership.exportGroups.length + Number(membership.wantsDefault);
            const single = groupCount === 1;
            const id = onlyGroup?.querySelector(':scope > id')?.textContent || DEFAULT_GROUP_ID;
            const name = onlyGroup?.querySelector(':scope > name')?.textContent || ENGINE_DEFAULT_GROUP_NAME;
            const filename = single ? `${groupExportName(name, id)}.xml` : 'channel-groups.zip';
            await saveFile(filename, single ? 'application/xml' : 'application/zip', async () => {
                const elements = await channelGroupExportElements(membership, libraries, assertSession);
                if (single) return serializeChannelExport(elements[0]);
                const zip = createZip();
                const used = new Set<string>();
                for (const element of elements) {
                    const direct = (tag: string) => [...element.children].find(c => c.tagName === tag)?.textContent;
                    const id = direct('id') || 'channel-group';
                    zip.add(exportFileName(groupExportName(direct('name'), id), id, used), serializeChannelExport(element));
                }
                return zip.blob();
            }, assertSession, backupWriteFeedback(single ? 'Channel group' : groupCount));
            assertSession();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    // Click on empty space (not a row) clears the selection, dismissing the
    // contextual task buttons. Wired to the grid wrapper so a click below the
    // (short) tree bubbles up here.
    function onEmptyClick(e: any) {
        if (e.target.closest('tr')) return;
        if (!selected.size && !selectedGroupIds.size) return;
        setSelected(new Set());
        lastClickedRef.current = null;
        setSelectedGroupIds(new Set());
    }

    /* ---- mount: load ---- */

    useEffect(() => {
        const releaseDisplay = retainChannelListDisplay();
        mountedRef.current = true;
        refresh();
        // A plugin that mutates a channel out-of-band (e.g. history revert) emits
        // this so the list reflects the change immediately (Swing doRefreshChannels).
        const unregisterUnsaved = registerUnsavedCheck(() => removedGroupsRef.current.size > 0);
        const off = platform.events.on('channels:changed', () => refresh());
        return () => {
            mountedRef.current = false;
            actionsReadyRef.current = false;
            groupsReadyRef.current = false;
            liveModelsRef.current = { channels: false, groups: false };
            off();
            unregisterUnsaved();
            if (groupGuardRef.current && store.getState('navGuard') === groupGuardRef.current) store.setState('navGuard', null);
            releaseDisplay();
        };
    }, []);

    /* ---- task panes (Swing parity, selection-gated) ----
       Channel Tasks: deployable = a channel selected OR a group row selected, and
       Deploy shows only when that selection holds an enabled channel — disabled
       channels are never deployed, so Swing hides the task when all of them are. */
    const mixedSelection = selectedGroupRows.length > 0 && selectedChannelRows.length > 0;
    const channelSel = actionsReady && selectedChannelRows.length > 0 && !mixedSelection;
    const selectedRowKeys = new Set<string>();
    if (actionsReady) for (const channel of selectedChannelRows) selectedRowKeys.add('ch:' + channel.id);
    for (const group of selectedGroupRows) selectedRowKeys.add('grp:' + group.id);
    const singleChannel = channelSel && selectedChannelRows.length === 1;
    const deployable = channelSel || (groupsReady && selectedGroupIds.size > 0);
    const showDeploy = deployable && operationalChannels.some(isEnabled);
    const showExport = channelSel;
    const showDelete = channelSel;
    const showClone = singleChannel;
    const showEdit = singleChannel;
    const showEnable = deployable && operationalChannels.some((c: any) => !isEnabled(c));
    const showDisable = deployable && operationalChannels.some((c: any) => isEnabled(c));
    const showMessages = singleChannel;

    const selectedGroup = !mixedSelection && selectedGroupRows.length === 1 ? selectedGroupRows[0] : null;
    const realGroup = !!selectedGroup && selectedGroup.id !== DEFAULT_GROUP_ID;
    const currentGroup = selectedGroup?.group;
    const showAssign = channelSel && groupsReady;
    const showGroupEdit = realGroup && !hasFilter;
    const showGroupExport = !groupChangesPending && !mixedSelection && selectedGroupRows.length > 0;
    const showGroupDelete = !mixedSelection && canDeleteGroups(selectedGroupRows);
    const saveGroupsMenuItem = { label: 'Save Group Changes', icon: 'save', task: 'doSaveGroups', group: 'channelGroup',
        hidden: !groupChangesPending, disabled: !groupsReady, onClick: () => saveRemovedGroups() };

    /* ---- tree data + filter + counts for the <TreeTable> ---- */
    // Children are wrapped channel nodes (sorted by name) so getChildren() hands
    // TreeTable the same node shape rowKey/columns/onSelect expect.
    const channelNodes = (list: any[]) => [...list].sort(byName).map((channel: any) => ({ kind: 'channel', channel }));
    // Group view: group nodes with their channel children. Channel view: the flat
    // channel list (Swing's channel table mode). When there are no channels at
    // all we pass [] so TreeTable shows its empty state (Swing parity: the
    // synthetic Default Group row is not drawn over an empty engine).
    const treeData = groupView
        ? grouped.map((g: any) => ({ kind: 'group', id: g.id, group: g, children: channelNodes(g.channels) }))
        : channelNodes(channels);
    // Filter: groups don't self-match (legacy filters channels); a group is kept
    // by TreeTable when a descendant channel matches.
    const treeMatches = reducedByFilter
        ? (n: any) => (n.kind === 'group' ? false : shownIds.has(n.channel.id))
        : undefined;
    // Collapsed groups, keyed by the channel-tree rowKey ('grp:<id>').
    const collapsedKeys = new Set([...collapsedGroups].map((id: any) => 'grp:' + id));

    // Counts bar: groups shown (Group view only, as in Swing) / channels shown /
    // enabled — after the filter, and dropping empty groups only while
    // filtering, matching the legacy.
    const hasStaleDisplay = (staleResources.has('channels') && shownChannels.length > 0)
        || (staleResources.has('groups') && groupView && shownGroups.some(({ group }) => group.id !== DEFAULT_GROUP_ID))
        || (staleResources.has('tags') && (tagMode !== 'off' || hasFilter) && shownChannels.some(channel => channelTags(channel).length > 0))
        || (staleResources.has('statuses') && shownChannels.some(channel => statusById[channel.id]));
    const enabledCount = shownChannels.filter(isEnabled).length;
    const countsText = (groupView ? `${shownGroups.length} Group${shownGroups.length === 1 ? '' : 's'}, ` : '')
        + `${shownChannels.length} Channel${shownChannels.length === 1 ? '' : 's'}, `
        + `${enabledCount} Enabled`;

    return (
        <div className="view">
            <ViewTasks>
                <RailPane title="Channel Tasks" paneKey="tasks:Channel Tasks" group="channel">
                    <div className="taskbar" data-pane-title="Channel Tasks">
                        <TaskButton label="Refresh" icon="refresh" task="doRefreshChannels" onClick={refreshTask} />
                        <TaskButton label="Redeploy All" icon="deploy" task="doRedeployAll" onClick={redeployAllTask} />
                        {showDeploy && <TaskButton label="Deploy Channel" icon="deploy" task="doDeployChannel" onClick={() => deployTask(operationalChannels)} />}
                        <TaskButton label="New Channel" icon="plus" primary task="doNewChannel" onClick={newTask} />
                        <TaskButton label="Import Channel" icon="import" task="doImportChannel" onClick={() => importFiles('channel')} />
                        {showExport && <TaskButton label="Export Channel" icon="export" task="doExportChannel" onClick={() => exportTask(selectedChannelRows)} />}
                        {showDelete && <TaskButton label="Delete Channel" icon="trash" danger task="doDeleteChannel" onClick={() => deleteTask(selectedChannelRows)} />}
                        {showClone && <TaskButton label="Clone Channel" icon="copy" task="doCloneChannel" onClick={() => cloneTask(selectedChannelRows)} />}
                        {showEdit && <TaskButton label="Edit Channel" icon="edit" task="doEditChannel" onClick={() => { const c = requireSingle(selectedChannelRows); if (c) router.navigate(`/channels/${c.id}/edit`); }} />}
                        {showEnable && <TaskButton label="Enable Channel" icon="check" task="doEnableChannel" onClick={() => setEnabledTask(true, operationalChannels)} />}
                        {showDisable && <TaskButton label="Disable Channel" icon="x" task="doDisableChannel" onClick={() => setEnabledTask(false, operationalChannels)} />}
                        {showMessages && <TaskButton label="View Messages" icon="messages" task="doViewMessages" onClick={() => messagesTask(selectedChannelRows)} />}
                        {singleChannel && actionsReady && (() => {
                            const c = selectedChannelRows[0];
                            const ctx = { platform, channel: c, selectedIds: new Set([c.id]) };
                            return platform.channelActions()
                                .filter((a: any) => (a.isEnabled ? a.isEnabled(ctx) : true))
                                .map((a: any) => <TaskButton key={a.id || a.label} label={a.label} icon={a.icon} task={a.task}
                                    onClick={() => a.onInvoke(c, ctx)} />);
                        })()}
                    </div>
                </RailPane>
                {/* Swing shows the Group Tasks pane only in Group view. */}
                {groupView && <RailPane title="Group Tasks" paneKey="tasks:Group Tasks" group="channelGroup">
                    <div className="taskbar" data-pane-title="Group Tasks">
                        {groupChangesPending && <TaskButton label="Save Group Changes" icon="save" task="doSaveGroups" primary disabled={!groupsReady} onClick={() => saveRemovedGroups()} />}
                        {showAssign && <TaskButton label="Assign To Group" icon="folder" task="doAssignChannelToGroup" onClick={() => moveToGroupTask(selectedChannelRows)} />}
                        <TaskButton label="New Group" icon="plus" task="doNewGroup" onClick={newGroupTask} />
                        {showGroupEdit && <TaskButton label="Edit Group Details" icon="edit" task="doEditGroupDetails" onClick={() => editGroupTask(currentGroup)} />}
                        {!hasFilter && !groupChangesPending && <TaskButton label="Import Group" icon="import" task="doImportGroup" onClick={() => importFiles('group')} />}
                        {!groupChangesPending && <TaskButton label="Export All Groups" icon="export" task="doExportAllGroups" disabled={!groupsReady} onClick={() => exportGroupsTask()} />}
                        {showGroupExport && <TaskButton label="Export Group" icon="export" task="doExportGroup" onClick={() => exportGroupsTask(selectedGroupRows)} />}
                        {showGroupDelete && <TaskButton label="Delete Group" icon="trash" danger task="doDeleteGroup" onClick={() => deleteGroupTask(selectedGroupRows)} />}
                    </div>
                </RailPane>}
            </ViewTasks>
            <div className="view-body flush flex flex-col overflow-hidden">
                {loadError && <div className="mx-[13px] mt-3 panel border-danger text-danger" role="alert">
                    Failed to load <span className="whitespace-pre-wrap">{loadError}</span> {hasStaleDisplay && <>Displayed data may be stale. </>}Refresh to retry.
                </div>}
                {/* Grid so the TreeTable's own .dt-wrap stretches to fill the
                    region (a flex child wouldn't grow on the main axis); this
                    leaves clickable empty space below a short tree for
                    click-to-clear, matching the legacy flex:1 grid host. */}
                <div className="oie-tablecard flex-1 min-h-0 grid grid-rows-[minmax(0,1fr)] px-[13px] pt-3 pb-3" onClick={onEmptyClick}
                    onDragOverCapture={event => onFileDrag(event, false)} onDropCapture={event => onFileDrag(event, true)}>
                    <TreeTable
                        data={treeData}
                        columns={treeColumns()}
                        getChildren={(n: any) => (n.kind === 'group' ? n.children : null)}
                        rowKey={(n: any) => (n.kind === 'group' ? 'grp:' + n.id : 'ch:' + n.channel.id)}
                        rowClassName={(n: any) => (n.kind === 'group' ? 'group-row' : '')}
                        selectedKeys={selectedRowKeys}
                        onSelect={onRowSelect}
                        onActivate={onRowActivate}
                        onRowContextMenu={onRowMenu}
                        onEmptyContextMenu={(e: any) => onEmptyMenu(e)}
                        matches={treeMatches}
                        collapsedKeys={collapsedKeys}
                        onToggleCollapse={(key: any) => toggleGroupCollapse(key.replace(/^grp:/, ''))}
                        rowDraggable={(n: any) => groupsReady && groupView && n.kind === 'channel'}
                        onRowDrop={onRowDrop}
                        columnsKey="channels"
                        scrollKey="channels"
                        scrollReady={hasChannels}
                        columnWidths={CHANNEL_COL_WIDTHS}
                        pinnedKeys={['status', 'name']}
                        emptyText={refreshing && !hasChannels
                            ? <div className="loading-block" role="status"><div className="spinner" />Loading channels…</div>
                            : loadError && !hasChannels ? <div>Unable to load channels. Refresh to retry.</div>
                            : hasFilter && channels.length > 0 ? <>
                                <div className="empty-icon"><Icon name="channels" size={30} /></div>
                                <div>No matching channels</div>
                                <div className="text-text-faint mt-[13px]">Clear or change the filter.</div>
                            </> : (
                            <>
                                <div className="empty-icon"><Icon name="channels" size={30} /></div>
                                <div>No channels</div>
                                <div className="text-text-faint mt-[13px]">Create a channel with &quot;New Channel&quot; in the Channels Tasks pane.</div>
                            </>
                        )} />
                </div>
                <div className="filterbar panel overflow-visible mx-[13px] mb-3">
                    <label>Filter:</label>
                    <input type="text" placeholder="Enter channel tag or name" value={filterText} disabled={groupChangesPending}
                        onChange={(e: any) => changeFilter(e.target.value)} />
                    <span className="counts">{hasChannels ? countsText : ''}</span>
                    {/* The same View / Tags toggles as the Dashboard filter bar. */}
                    <div className="flex items-center gap-x-3.5 gap-y-1.5 flex-wrap ml-auto">
                        <SegPill value={viewMode} onChange={setViewMode} label="Row grouping" options={VIEW_MODE_OPTIONS} />
                        <span className="inline-flex items-center gap-[4px]">
                            <span className="text-text-faint text-[10px]">Tags:</span>
                            <SegPill value={tagMode} onChange={setTagMode} label="Tag display" options={TAG_MODE_OPTIONS} />
                        </span>
                    </div>
                </div>
            </div>
        </div>
    );
}
