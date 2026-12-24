import { describeTargets } from '../action-targets.js';
import { explainLoad, loadErrorMessage } from '../load-error.js';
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

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createColumnManager, h, icon, toast, confirmDialog, promptDialog, contextMenu, modal, errorModal, select, field, textInput, saveFile, pickFile, fmtDate } from '@oie/web-ui';
import api, { ApiError, newChannel, uuid } from '@oie/web-api';
import * as store from '../../core/store.js';
import { captureEngineSession } from '../../core/engine-fetch.js';
import { channelDraftFromXml } from '../../core/channel-draft-xml.js';
import { isInvalidChannelPlaceholder } from '../../core/channel-xml.js';
import { channelMessageStorageMode, isXStreamBooleanTrue, xStreamText, decodeChannelTemplates, validateMetaDataNames } from '../../core/oie.js';
import { channelScripts, channelScriptsMatch, normalizeImportedChannelRecords, normalizeImportedChannelScripts } from '../channel-settings.js';
import { beginImportedChannelEdit, channelEditState, loadChannelForClone, readOriginalInvalidChannels, updateChannelWithConflict } from '../../core/channel-save.js';
import { normalizeChannelDataTypeArrays } from '../../core/datatype-arrays.js';
import { acknowledgedEnabledWrites, channelEnabledIntents, confirmChannelOverwrite, enabledWrites, isChannelDisabled, localEnabledWrite, pendingChannelOperation, readSavedChannel, validateChannelScripts, writeChannelEnabled, type ChannelEnabledIntent } from '../channel-persistence.js';
import * as router from '../../core/router.js';
import { getPref, setPrefs } from '../../core/prefs.js';
import { checkImportVersion, checkImportVersionFromDoc, compareVersions } from '../../core/import-guard.js';
import { parseMessageDocument } from '../../core/message-xml.js';
import { createZip } from '../../core/zip.js';
import { mutateChannelGroups } from '../../core/channel-groups.js';
import { channelDependencyState, saveDependencyChanges } from '../../core/channel-dependencies.js';
import { ViewTasks } from '../mount.jsx';
import { RailPane, TaskButton, SegPill } from '../ui.jsx';
import { TreeTable } from '../tree-table.jsx';
import { Icon } from '../bridges.jsx';
import { platform } from '@oie/web-shell';
import { readLibraryImport, prepareLibraryImport } from './code-template-import.js';
import { libraryImportCallbacks } from './code-template-import-dialogs.js';
import { applyGroupImports, bundledLibrarySaveError, consolidateBundledLibraries, resolveGroupImport } from './channel-import.js';
import { invalidate as invalidateCompletions } from '../../core/script-completions.js';
import { checkImportedMetaData, channelXmlElements, includeExportLibraries, readExportChannels, readLibraryDefinitions, serializeChannelExport, standaloneChannelReader } from './channel-export.js';
import { runLifecycle } from './channel-lifecycle.js';
import { usePaletteContext } from '../palette-context.js';
import { useListState } from '../list-state.js';
import { cacheChannelListDisplay, readChannelListDisplay, retainChannelListDisplay } from '../channel-list-cache.js';
import {
    loadViewMode, saveViewMode, loadTagMode, saveTagMode,
    VIEW_MODE_OPTIONS, TAG_MODE_OPTIONS, tagRgb, tagIcon, channelSelection
} from './channel-display.jsx';
import type { ViewMode, TagMode } from './channel-display.jsx';


// Canonical data columns (the Name column carries the tree twisty/indent), with
// default widths. Order/visibility/widths are persisted by TreeTable's column
// manager under the same 'channels' key the legacy grid used.
const STORAGE_COLUMNS = [
    { key: 'messageStorage', label: 'Message Storage', width: 155 },
    { key: 'contentPruning', label: 'Content Pruning', width: 155 },
    { key: 'metadataPruning', label: 'Metadata Pruning', width: 165 },
    { key: 'archive', label: 'Archive', width: 100 },
    { key: 'pruneErrored', label: 'Prune Errored', width: 135 },
    { key: 'removeOnCompletion', label: 'Remove Content on Completion', width: 235 },
    { key: 'encryptContent', label: 'Encrypt Content', width: 145 }
] as const;

const CHANNEL_COLUMNS = [
    { key: 'status', label: 'Status', width: 140 },   // tree column: carries the depth indent + twisty spacer + pip, so needs room for "Disabled"/"Invalid"
    { key: 'dataType', label: 'Data Type', width: 95 },
    { key: 'name', label: 'Name', width: 280 },
    { key: 'id', label: 'Id', width: 250 },
    { key: 'description', label: 'Description', width: 240 },
    { key: 'revDelta', label: 'Rev Δ', width: 60 },
    { key: 'lastDeployed', label: 'Last Deployed', width: 150 },
    { key: 'lastModified', label: 'Last Modified', width: 150 },
    ...STORAGE_COLUMNS
] as const;
const CHANNEL_COL_WIDTHS = Object.fromEntries(CHANNEL_COLUMNS.map(c => [c.key, c.width]));

const DEFAULT_GROUP_ID = '__default__';
const ENGINE_DEFAULT_GROUP_ID = 'Default Group';
const ENGINE_DEFAULT_GROUP_NAME = '[Default Group]';

/* ---- code template library bundling (Swing "import/export libraries with channels") ----
   Export uses the engine (includeCodeTemplateLibraries) to bundle libraries into the
   channel XML. Import must merge those libraries itself — the engine doesn't auto-import
   exportData.codeTemplateLibraries on channel create (ChannelPanel does it client-side). */

// OK-only warning (Swing alertWarning).
function alertWarning(message: any, signal?: AbortSignal) {
    return new Promise(resolve => modal({
        title: 'Warning', signal, body: h('div', String(message)), onClose: resolve as any,
        buttons: [{ label: 'OK', primary: true, onClick: resolve as any }]
    }));
}

// OK-only info (Swing alertInformation, title "Information"). pre-line renders the
// message's \n line breaks the way JOptionPane does.
function alertInformation(message: string | undefined, title = 'Information') {
    return new Promise(resolve => modal({
        title,
        body: h('div', { style: 'white-space: pre-line' }, String(message)),
        onClose: resolve as any,
        buttons: [{ label: 'OK', primary: true, onClick: resolve as any }]
    }));
}

// Yes / No option (Swing alertOption): resolves true on Yes, false on No/closed.
function optionYesNo(title: any, message: any) {
    return new Promise(resolve => modal({
        title, body: h('div', { style: 'white-space: pre-line' }, String(message)), onClose: () => resolve(false),
        buttons: [
            { label: 'No', onClick: () => resolve(false) },
            { label: 'Yes', primary: true, onClick: () => resolve(true) }
        ]
    }));
}

// "Channel/Group X has code template libraries included — import them?" — Yes/No/Cancel
// with an "always" checkbox that persists the importLibrariesWithChannels pref.
// Returns 'yes' | 'no' | 'cancel'.
function promptImportLibraries(objectName: any, count: any, objectType = 'Channel') {
    const pref = getPref('importLibrariesWithChannels');
    if (pref === 'yes') return Promise.resolve('yes');
    if (pref === 'no') return Promise.resolve('no');
    const plural = count === 1 ? 'y' : 'ies';
    const them = count === 1 ? 'it' : 'them';
    return new Promise(resolve => {
        const always = h('input', { type: 'checkbox' });
        const remember = (choice: any) => { if ((always as any).checked) setPrefs({ importLibrariesWithChannels: choice }); return choice; };
        modal({
            title: `Import ${objectType}`,
            body: h('div',
                h('div', { class: 'mb-2.5' },
                    `${objectType} "${objectName}" has code template librar${plural} included with it. Would you like to import ${them}?`),
                h('label', { class: 'flex items-center gap-1.5 text-[11px]' },
                    always, 'Always choose this option by default in the future (may be changed in Settings)')),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Cancel', onClick: () => resolve('cancel') },
                { label: 'No', onClick: () => resolve(remember('no')) },
                { label: 'Yes', primary: true, onClick: () => resolve(remember('yes')) }
            ]
        });
    });
}

// Code template library names linked to a channel (same predicate as the Set
// Dependencies modal): enabled for the channel, or include-new and not disabled.
async function linkedLibraryNames(channelIds: any[]) {
    const libs = await api.codeTemplates.libraries(false);
    const idSet = (v: any) => api.asList(v, 'string').map(String);
    const ids = channelIds.map(String);
    return libs.filter(lib => {
        const enabled = new Set(idSet(lib.enabledChannelIds));
        const disabled = new Set(idSet(lib.disabledChannelIds));
        return ids.some(id => enabled.has(id) || (lib.includeNewChannels === true && !disabled.has(id)));
    })
        .map(lib => lib.name || '(unnamed library)');
}

// Swing channel-export dialog: lists the linked libraries and asks whether to
// bundle them, Yes/No/Cancel, with an "always" checkbox persisting the
// exportLibrariesWithChannels pref. Returns 'yes' | 'no' | 'cancel'.
function promptExportLibraries(names: any) {
    return new Promise(resolve => {
        const always = h('input', { type: 'checkbox' });
        const remember = (choice: any) => { if ((always as any).checked) setPrefs({ exportLibrariesWithChannels: choice }); return choice; };
        modal({
            title: 'Export Channel',
            body: h('div',
                h('div', { class: 'mb-1.5' }, 'The following code template libraries are linked to this channel:'),
                h('div', { class: 'border border-line rounded-[4px] bg-bg1 py-1.5 px-2.5 max-h-[126px] overflow-auto' },
                    h('ul', { class: 'm-0 pl-[16px]' }, names.map((n: any) => h('li', n)))),
                h('div', { class: 'mt-2.5 mx-0 mb-2' }, 'Do you wish to include these libraries in the channel export?'),
                h('label', { class: 'flex items-center gap-1.5 text-[11px]' },
                    always, 'Always choose this option by default in the future (may be changed in Settings)')),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Cancel', onClick: () => resolve('cancel') },
                { label: 'No', onClick: () => resolve(remember('no')) },
                { label: 'Yes', primary: true, onClick: () => resolve(remember('yes')) }
            ]
        });
    });
}

async function wantsExportLibraries(channelIds: string[], assertSession: () => void) {
    assertSession();
    const pref = getPref('exportLibrariesWithChannels');
    if (pref === 'yes' || pref === 'no') return pref === 'yes';
    let names: any[];
    try {
        names = [...new Set(await linkedLibraryNames(channelIds))];
        assertSession();
    } catch (e: any) {
        assertSession();
        // Code-template viewing is independently authorized. Swing consults its
        // cache and still exports the channel when that data is unavailable; keep
        // the backup usable while making the omitted libraries explicit.
        toast(`Could not check linked code template libraries. Exporting without them.\n\n${loadErrorMessage(e, 'code template libraries', 'code templates')}`, 'warn');
        return false;
    }
    if (!names.length) return false;
    const choice = await promptExportLibraries(names);
    assertSession();
    return choice === 'cancel' ? null : choice === 'yes';
}

async function chooseExportLibraries(channelIds: string[], assertSession: () => void): Promise<Element[] | false | null> {
    const include = await wantsExportLibraries(channelIds, assertSession);
    assertSession();
    if (!include) return include;

    // Swing can export from its local cache when a catalog refresh fails.
    // Let Web users retry or finish their backup without libraries.
    for (;;) {
        try {
            const xml = await api.getXml('/codeTemplateLibraries', { includeCodeTemplates: true });
            assertSession();
            return readLibraryDefinitions(xml);
        } catch (error) {
            assertSession();
            const choice = await new Promise<'retry' | false | null>(resolve => modal({
                title: 'Could Not Load Code Template Libraries',
                body: h('div', loadErrorMessage(error, 'code template libraries', 'code templates')),
                onClose: () => resolve(null),
                buttons: [
                    { label: 'Cancel', onClick: () => resolve(null) },
                    { label: 'Export without libraries', onClick: () => resolve(false) },
                    { label: 'Retry', primary: true, onClick: () => resolve('retry') }
                ]
            }));
            assertSession();
            if (choice !== 'retry') return choice;
        }
    }
}

function exportFileName(name: any, fallback: string, used: Set<string>) {
    const base = String(name || fallback).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || fallback;
    let candidate = `${base}.xml`;
    for (let suffix = 2; used.has(candidate.toLowerCase()); suffix++) candidate = `${base} (${suffix}).xml`;
    used.add(candidate.toLowerCase());
    return candidate;
}

// Swing Frame.checkChannelName checks the entire inventory, including filtered rows.
function channelNameError(name: string, id: string, existing: readonly { id: string; name?: string }[]) {
    if (!name) return 'Channel name cannot be empty.';
    if (name.length > 40) return 'Channel name cannot be longer than 40 characters.';
    if (!/^[a-zA-Z_0-9\-\s]*$/.test(name)) return 'Channel name cannot have special characters besides hyphen, underscore, and space.';
    if (existing.some(c => c.id !== id && String(c.name ?? '').toLowerCase() === name.toLowerCase())) {
        return `Channel "${name}" already exists.`;
    }
    return null;
}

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
    async function checkName(n: any, candidateId: any) {
        const error = channelNameError(String(n || ''), candidateId, existing);
        if (!error) return true;
        await alertWarning(error);
        assertSession();
        return false;
    }

    const validName = await checkName(name, tempId);
    assertSession();
    if (!validName) {
        const overwrite = await optionYesNo('Import Channel', "Would you like to overwrite the existing channel?  Choose 'No' to create a new channel.");
        assertSession();
        if (!overwrite) {
            let newName = name;
            do {
                newName = await promptDialog('Import Channel', 'Please enter a new name for the channel.', newName);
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

function channelImportData(channel: Element) {
    // Before 3.5, bundled libraries and dependencies were direct channel fields.
    const version = channel.getAttribute('version');
    if (version && compareVersions(version, '3.5.0') < 0) return channel;
    return channel.querySelector(':scope > exportData') ?? (version ? null : channel);
}

function bundledLibrariesFromXml(elements: Element[]) {
    const version = store.getState('serverVersion') || '4.5.2';
    return elements.flatMap(element => readLibraryImport(element, version));
}

// Bundled exports use the same conflict choices and merge rules as Import Libraries.
async function importLibraryElementsXml(bundledEls: Element[], channelId: string, assertSession: () => void, ids: Map<string, string>) {
    const imported = bundledLibrariesFromXml(bundledEls);
    return importLibraryObjectsJson(consolidateBundledLibraries([{ libraries: imported, channelId }]), assertSession, ids);
}

async function readResourceNames() {
    const root = parseMessageDocument(await api.getXml('/server/resources')).documentElement;
    if (root.tagName !== 'list') throw new Error('Engine returned invalid resource XML');
    const resources = new Map<string, string | null>();
    for (const resource of root.children) {
        const id = resource.querySelector(':scope > id')?.textContent;
        if (id) resources.set(id, resource.querySelector(':scope > name')?.textContent ?? null);
    }
    return resources;
}

function remapResourceIds(channel: Element, resources: Map<string, string | null>) {
    for (const map of channel.querySelectorAll('resourceIds')) {
        if (map.closest('exportData')) continue;
        const entries = [...map.querySelectorAll(':scope > entry')];
        const assigned = new Set(entries.map(entry => entry.firstElementChild?.textContent));
        for (const entry of entries) {
            const [key, label] = entry.children;
            if (key?.tagName !== 'string' || !key.textContent || !label) continue;
            const oldId = key.textContent;
            if (resources.has(oldId)) {
                const name = resources.get(oldId);
                const value = entry.ownerDocument.createElement(name == null ? 'null' : 'string');
                value.textContent = name ?? '';
                label.replaceWith(value);
            } else if (label.textContent?.trim()) {
                for (const [id, name] of resources) {
                    if (name !== label.textContent || assigned.has(id)) continue;
                    assigned.delete(oldId);
                    assigned.add(id);
                    const replacement = entry.cloneNode(true) as Element;
                    replacement.firstElementChild!.textContent = id;
                    map.appendChild(replacement);
                    entry.remove();
                }
            }
        }
    }
}

function hasResourceAssignments(channel: Element) {
    return [...channel.querySelectorAll('resourceIds > entry')].some(entry => !entry.closest('exportData'));
}

async function refreshBackupResources(channels: Element[], assertSession: () => void, onUnavailable?: (error: unknown) => Promise<void>) {
    if (!channels.some(hasResourceAssignments)) return;
    const resources = await readResourceNames().catch(async error => {
        assertSession();
        await onUnavailable?.(error);
        return null;
    });
    assertSession();
    if (resources) for (const channel of channels) remapResourceIds(channel, resources);
}

async function readBackupChannels(xml: string, libraries: Element[] | false, assertSession: () => void, editor = false) {
    assertSession();
    const entries = readExportChannels(xml);
    const originals = await readOriginalInvalidChannels(entries.filter(isInvalidChannelPlaceholder), assertSession, null);
    assertSession();
    const channels = entries.filter(channel => !originals.has(channel));
    if (editor) for (const channel of channels) channel.querySelector(':scope > exportData > codeTemplateLibraries')?.remove();
    if (libraries) {
        // The channel endpoint bundles explicit memberships only. Swing also includes
        // libraries enabled for new channels unless the channel is explicitly excluded.
        includeExportLibraries(channels, libraries);
    }
    await refreshBackupResources(channels, assertSession);
    return entries.map(channel => originals.get(channel) ?? channel);
}

export async function exportSavedChannel(channel: { id: string; name?: string; revision?: number }, assertSession: () => void, editorXml?: string) {
    const { id, name, revision: savedRevision } = channel;
    const edges = editorXml === undefined ? undefined : structuredClone(channelDependencyState(channel).dependencies.current?.initial);
    const libraries = await chooseExportLibraries([id], assertSession);
    assertSession();
    if (libraries == null) return;
    const xml = editorXml ?? await api.getXml(`/channels/${encodeURIComponent(id)}`, libraries ? { includeCodeTemplateLibraries: true } : undefined);
    const [saved] = await readBackupChannels(xml, libraries, assertSession, editorXml !== undefined);
    if (!saved || saved.querySelector(':scope > id')?.textContent !== id) throw new Error('The selected channel was not returned by the engine.');
    if (editorXml !== undefined) {
        const revision = saved.querySelector(':scope > revision');
        if (revision && savedRevision != null) revision.textContent = String(savedRevision);
        if (edges) {
            const doc = saved.ownerDocument;
            let data = saved.querySelector(':scope > exportData');
            if (!data) saved.appendChild(data = doc.createElement('exportData'));
            for (const [tag, from, to] of [['dependentIds', 'dependencyId', 'dependentId'], ['dependencyIds', 'dependentId', 'dependencyId']] as const) {
                let field = data.querySelector(':scope > ' + tag);
                if (!field) data.appendChild(field = doc.createElement(tag));
                field.replaceChildren();
                for (const edge of edges) if (edge[from] === id) {
                    const member = doc.createElement('string');
                    member.textContent = edge[to];
                    field.appendChild(member);
                }
            }
        }
    }
    assertSession();
    const savedName = editorXml === undefined ? name : saved.querySelector(':scope > name')?.textContent;
    await saveFile(`${savedName || id}.xml`, 'application/xml', () => serializeChannelExport(saved), assertSession);
}

function parseImportDocument(xml: string, invalidFileMessage: string): XMLDocument {
    try {
        return parseMessageDocument(xml);
    } catch {
        throw new Error(invalidFileMessage);
    }
}

// Apply the File Reader/Writer 3.9 migration before the editor supplies its
// new-connector defaults. Leave the version intact for the engine's other migrations.
function migrateDraftSmbSettings(channel: Element) {
    const doc = channel.ownerDocument;
    for (const properties of channel.querySelectorAll(':scope > sourceConnector > properties, :scope > destinationConnectors > connector > properties')) {
        const connectorClass = properties.getAttribute('class');
        if ((connectorClass !== 'com.mirth.connect.connectors.file.FileReceiverProperties'
            && connectorClass !== 'com.mirth.connect.connectors.file.FileDispatcherProperties')
            || compareVersions(properties.getAttribute('version') ?? '3.0.0', '3.9.0') >= 0
            || properties.querySelector(':scope > scheme')?.textContent?.toUpperCase() !== 'SMB') continue;

        let settings = properties.querySelector(':scope > schemeProperties');
        if (!settings) properties.appendChild(settings = doc.createElement('schemeProperties'));
        settings.setAttribute('class', 'com.mirth.connect.connectors.file.SmbSchemeProperties');
        for (const [tag, value] of [['smbMinVersion', 'SMB1'], ['smbMaxVersion', 'SMB311']]) {
            if (settings.querySelector(':scope > ' + tag)) continue;
            const field = doc.createElement(tag);
            field.textContent = value;
            settings.appendChild(field);
        }
    }
}

// Import a channel XML export: resolve a name/id collision (warn + overwrite or
// rename), handle bundled libraries, then create or overwrite. Returns the final
// channel identity (which may change during collision resolution), or false if the
// user cancelled. `existing` is the current channel list (for collision). Group
// imports already perform migration confirmation for the enclosing document, so
// they can disable the otherwise-standard per-channel version check.
async function importChannelElement(channelEl: Element, existing: any, {
    allowDraft = false, checkVersion = true, importLibraries = true, assertSession = captureEngineSession(),
    importIds = new Map<string, string>(), resolvedIdentity, prepareResources
}: any = {}) {
    assertSession();
    if (channelEl.tagName !== 'channel') {
        throw new Error('Not a valid channel XML file');
    }
    const doc = channelEl.ownerDocument;
    // Swing promptObjectMigration: block newer-than-server exports (alertInformation),
    // confirm the automatic conversion for older/unknown ones (Yes/No "Select an
    // Option"), import same-version silently.
    const version = channelEl.getAttribute('version');
    if (checkVersion) {
        const verdict = checkImportVersion(version, 'channel');
        if (verdict.action === 'block') {
            await alertInformation(verdict.message);
            return false;
        }
        if (verdict.action === 'confirm' && !await optionYesNo('Select an Option', verdict.message)) {
            return false;
        }
    }
    assertSession();
    const directChild = (tag: any) => [...channelEl.children].find(c => c.tagName === tag);
    const setChild = (tag: any, value: any) => {
        let el = directChild(tag);
        if (!el) { el = doc.createElement(tag); channelEl.appendChild(el!); }
        el!.textContent = value;
    };

    const name = directChild('name')?.textContent || '';
    const id = directChild('id')?.textContent || '';

    const resolved = resolvedIdentity || await resolveImportName(name, id, existing, assertSession, importIds);
    assertSession();
    if (!resolved) return false;

    const legacy = !version || compareVersions(version, '3.5.0') < 0;
    const openEditor = allowDraft && !resolved.overwrite && !isInvalidChannelPlaceholder(channelEl);
    const saveAndOpen = openEditor && legacy;
    if (saveAndOpen) {
        // Stock OIE only exposes migration through the channel write API.
        const confirmed = await confirmDialog('Convert Legacy Channel',
            `Save "${resolved.name}" to let the engine convert it, then open the saved channel?`, { okLabel: 'Save and Open' });
        assertSession();
        if (!confirmed) return false;
    }
    if (prepareResources && !await prepareResources()) return false;
    assertSession();

    const exportData = channelImportData(channelEl);
    const libsContainer = exportData?.querySelector(':scope > codeTemplateLibraries');
    if (resolved.id !== id) {
        // Re-point bundled libraries from the old channel id to the new one.
        for (const enabled of libsContainer?.querySelectorAll(':scope > codeTemplateLibrary > enabledChannelIds') ?? []) {
            [...enabled.children].forEach(s => { if (s.tagName === 'string' && s.textContent === id) s.remove(); });
            const s = doc.createElement('string'); s.textContent = resolved.id; enabled.appendChild(s);
        }
        setChild('id', resolved.id);
    }
    if (resolved.name !== name) setChild('name', resolved.name);
    setChild('revision', String(resolved.revision));

    const bundled = libsContainer ? [...libsContainer.children].filter(c => c.tagName === 'codeTemplateLibrary') : [];
    if (bundled.length && importLibraries) {
        const choice = await promptImportLibraries(resolved.name, bundled.length);
        assertSession();
        if (choice === 'cancel') return false;
        if (choice === 'yes') await importLibraryElementsXml(bundled, resolved.id, assertSession, importIds);
        assertSession();
    }
    // The engine ignores bundled libraries on create; strip them from the channel.
    if (libsContainer && libsContainer.parentNode) libsContainer.parentNode.removeChild(libsContainer);

    const dependentIdsEl = exportData?.querySelector(':scope > dependentIds');
    const dependencyIdsEl = exportData?.querySelector(':scope > dependencyIds');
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
            const message = `Unable to save channel dependencies: ${e.message || e}`;
            if (allowDraft && !resolved.overwrite) await alertInformation(message, 'Error');
            else toast(message, 'error');
        }
    }
    dependentIdsEl?.remove();
    dependencyIdsEl?.remove();

    assertSession();

    if (openEditor && !saveAndOpen) {
        migrateDraftSmbSettings(channelEl);
        const draft = channelDraftFromXml(channelEl);
        normalizeImportedChannelRecords(draft.model, 'xml');
        return { ...resolved, draft };
    }
    const body = serializeChannelExport(channelEl);
    if (saveAndOpen) {
        const path = `/channels/${encodeURIComponent(resolved.id)}`;
        const current = await api.getXml(path).catch((error: any) => {
            if (error.status !== 404) throw error;
            return '';
        });
        assertSession();
        if (current) throw new Error('A channel with this ID now exists. Import again to review it before saving.');
        const accepted = await api.channels.create(body);
        assertSession();
        if (String(accepted) !== 'true') throw new Error('The engine did not confirm the conversion. Check Channels before retrying.');
        const savedXml = await api.getXml(path);
        assertSession();
        if (!savedXml) throw new Error('The channel was saved, but the engine could not return it for editing.');
        const savedChannel = parseImportDocument(savedXml, 'Engine returned invalid channel XML').documentElement;
        if (savedChannel.tagName !== 'channel' || savedChannel.querySelector(':scope > id')?.textContent !== resolved.id) {
            throw new Error('The channel was saved, but the engine returned a different channel for editing.');
        }
        if (savedChannel.getAttribute('class')?.endsWith('.InvalidChannel')
            || isInvalidChannelPlaceholder(savedChannel)) throw new Error(`The engine saved "${resolved.name}" as an invalid channel. Verify that the required extensions are installed.`);
        return { ...resolved, openSaved: true };
    }
    // Omit startEdit so the engine supplies its own clock. PUT also accepts
    // new IDs; a reported conflict follows the editor's Swing-style choices.
    const saved = await updateChannelWithConflict(resolved.id,
        override => api.putXml(`/channels/${encodeURIComponent(resolved.id)}`, body, { override }),
        { userId: store.getState('user')?.id, confirmConflict: () => confirmChannelOverwrite(resolved), assertSession });
    return saved ? resolved : false;
}

async function importLibraryObjectsJson(imported: any[], assertSession: () => void, ids: Map<string, string>) {
    if (!imported.length) return;
    assertSession();
    const version = store.getState('serverVersion') || '4.5.2';
    const readCurrent = () => api.getXml('/codeTemplateLibraries', { includeCodeTemplates: true })
        .then(xml => readLibraryDefinitions(xml).flatMap(element => readLibraryImport(element, version)));
    const existing = await explainLoad(readCurrent(), 'code template libraries', 'code templates');
    assertSession();
    const payload = await prepareLibraryImport(existing, imported, version, libraryImportCallbacks(assertSession, ids));
    assertSession();
    // Closing the template-selection dialog in Swing leaves the channel import
    // available; the outer Yes/No/Cancel prompt is what cancels the whole import.
    if (!payload) return;
    let couldHaveSaved = true;
    try {
        const result = await api.codeTemplates.bulkUpdate(payload.libraries, payload.templates, [], [], false);
        assertSession();
        couldHaveSaved = String(result?.overrideNeeded) !== 'true';
        const error = bundledLibrarySaveError(result);
        if (error) throw new Error(error);
    } catch (error: any) {
        assertSession();
        if (!couldHaveSaved) throw error;
        // The library set may have committed before an individual template
        // failed. Reconcile the cache and retain generated IDs for a safe retry.
        invalidateCompletions();
        try { await readCurrent(); } catch { /* Preserve the original save failure. */ }
        assertSession();
        throw new Error(`${error.message || error}. Code template libraries may have been partly saved; review them before retrying.`);
    }
    invalidateCompletions();
}

/* Enabled flag lives at channel.exportData.metadata.enabled (ChannelMetadata,
   defaults true). Be defensive: InvalidChannel instances may lack exportData. */
function isEnabled(channel: any) {
    return channel?.exportData?.metadata?.enabled !== false;
}

function isInvalid(channel: any) {
    return String(channel?.['@class'] || '').includes('InvalidChannel');
}

function pruningAge(value: unknown) {
    if (value == null) return { label: 'Never', sort: Infinity };
    const text = xStreamText(value);
    const days = typeof text === 'string' && /^\d+$/.test(text) ? Number(text) : text;
    return typeof days === 'number' && Number.isSafeInteger(days) && days >= 0
        ? { label: days + (days === 1 ? ' day' : ' days'), sort: days }
        : { label: '--', sort: null };
}

function storageCells(channel: any) {
    const mode = isInvalid(channel) ? undefined : channelMessageStorageMode(channel);
    const known = mode && ['DEVELOPMENT', 'PRODUCTION', 'RAW', 'METADATA', 'DISABLED'].includes(mode);
    const label = known ? mode[0] + mode.slice(1).toLowerCase() : '--';
    const settings = channel.exportData?.metadata?.pruningSettings ?? { archiveEnabled: true };
    const unknown = { label: '--', sort: null };
    const na = { label: 'N/A', sort: null };
    const readable = known && settings && typeof settings === 'object' && !Array.isArray(settings);
    // An omitted content age means "prune when metadata is removed".
    const metadataPruning = mode === 'DISABLED' ? na : readable ? pruningAge(settings.pruneMetaDataDays) : unknown;
    const contentPruning = mode === 'DISABLED' || mode === 'METADATA' ? na
        : readable ? pruningAge(settings.pruneContentDays ?? settings.pruneMetaDataDays) : unknown;
    // Omitted primitive booleans are false.
    const flag = (value: unknown, text = 'Yes') => {
        const label = isXStreamBooleanTrue(value) ? text : 'No';
        return { label, sort: label };
    };
    const archive = mode === 'DISABLED' ? na : readable ? flag(settings.archiveEnabled) : unknown;
    const pruneErrored = mode === 'DISABLED' ? na : readable ? flag(settings.pruneErroredMessages) : unknown;
    const noContent = mode === 'DISABLED' || mode === 'METADATA';
    const properties = channel.properties;
    const removeOnCompletion = noContent ? na : !known ? unknown
        : !isXStreamBooleanTrue(properties.removeContentOnCompletion) ? flag(false)
        : flag(true, isXStreamBooleanTrue(properties.removeOnlyFilteredOnCompletion) ? 'Filtered only' : 'Yes');
    const encryptContent = noContent ? na : known ? flag(properties.encryptData) : unknown;
    return {
        messageStorage: { label, sort: known ? label : null },
        contentPruning, metadataPruning, archive, pruneErrored, removeOnCompletion, encryptContent
    };
}

function firstLine(text: any) {
    return String(text || '').split('\n')[0].trim();
}

// In XStream reference mode the first occurrence carries the shared tag's
// complete membership. Resolve it from this list, even without Tags View.
function sharedChannelTags(channels: any[]) {
    const byChannel = new Map<string, [string, string][]>();
    for (const channel of channels) {
        for (const tag of api.asList(channel.exportData?.channelTags, 'channelTag')) {
            if (!tag.id || !tag.name) continue;
            for (const id of api.asList<string>(tag.channelIds, 'string')) {
                const tags = byChannel.get(id) ?? [];
                tags.push([tag.id, tag.name]);
                byChannel.set(id, tags);
            }
        }
    }
    return byChannel;
}

function channelEnableSnapshot(channel: any, sharedTags?: () => ReturnType<typeof sharedChannelTags>) {
    const data = channel?.exportData;
    const metadata = data?.metadata;
    const pruning = metadata?.pruningSettings;
    // Pruning, tags and dependencies can change without advancing the revision.
    // Compare this channel's relationships independent of set iteration order.
    const tags = api.asList(data?.channelTags, 'channelTag');
    const names = tags.some(tag => tag['@reference'])
        ? sharedTags?.().get(channel.id)
        : tags.map(tag => [tag.id, tag.name]);
    const ids = (value: unknown) => api.asList(value, 'string').map(String).sort();
    return {
        enabled: isEnabled(channel),
        tags: names?.length === tags.length ? JSON.stringify(names.sort()) : undefined,
        configuration: JSON.stringify([
            channel?.revision, metadata?.lastModified?.time, metadata?.userId,
            pruning?.pruneMetaDataDays, pruning?.pruneContentDays,
            pruning?.archiveEnabled !== false, pruning?.pruneErroredMessages === true,
            ids(data?.dependencyIds), ids(data?.dependentIds)
        ])
    };
}

type EnableSnapshot = ReturnType<typeof channelEnableSnapshot>;

function sameEnableConfiguration(before: EnableSnapshot, after: EnableSnapshot) {
    return before.configuration === after.configuration
        && before.tags !== undefined && before.tags === after.tags;
}

async function validateChannelForEnable(id: string, selected: EnableSnapshot,
    priorWrite: ReturnType<typeof localEnabledWrite>, assertCurrent: () => void) {
    const read = async () => {
        const { channel, invalid } = await readSavedChannel(id);
        assertCurrent();
        if (!channel || channel.id !== id || invalid || isInvalid(channel)) {
            throw new Error('The saved channel is unavailable or invalid.');
        }
        return channel;
    };
    const fresh = await read();
    const freshState = channelEnableSnapshot(fresh);
    // An earlier local write can settle while the batch is on another row.
    const expectedEnabled = priorWrite?.acknowledged ? priorWrite.enabled : selected.enabled;
    if (!sameEnableConfiguration(selected, freshState) || freshState.enabled !== expectedEnabled) {
        throw new Error('The saved channel changed. Try enabling it again.');
    }
    const scripts = channelScripts(fresh);
    const result = await validateChannelScripts(scripts, assertCurrent);
    const problems = [...result.errors, ...result.unavailable];
    if (problems.length) throw new Error(problems.join(' '));
    if (result.unsupported || !scripts.some(script => script.text.trim())) return;

    // The validator does not return a channel version. Verify what it checked.
    assertCurrent();
    const latest = await read();
    const latestState = channelEnableSnapshot(latest);
    if (!sameEnableConfiguration(freshState, latestState) || latestState.enabled !== freshState.enabled
        || !channelScriptsMatch(latest, scripts)) {
        throw new Error('The channel changed during validation. Try enabling it again.');
    }
}

export function ChannelsView() {
    /* Server data + UI state — React state driving the declarative <TreeTable>,
       the task panes, and the filter bar. Loaded by refresh() (an explicit
       command: mount, manual Refresh, post-action, and the channels:changed
       plugin event). A session-scoped display snapshot survives navigation;
       every mount revalidates it before allowing model-dependent row actions.
       Once loaded, full models remain usable during this mount's refreshes.
       Menu actions use the IDs captured at opening and check the current
       matching rows when invoked. */
    const [data, setData] = useState(readChannelListDisplay);
    const dataRef = useRef(data);
    const { channels, groups, tags, statusById, hasChannels } = data;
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
    const cloneRef = useRef<AbortController | null>(null);
    const pendingImportRef = useRef<{ content: string; ids: Map<string, string> } | null>(null);
    function importIdsFor(content: string) {
        if (pendingImportRef.current?.content !== content) pendingImportRef.current = { content, ids: new Map() };
        return pendingImportRef.current.ids;
    }
    const [loadError, setLoadError] = useState<string | null>(null);
    const [staleResources, setStaleResources] = useState(() => new Set<string>());
    const refreshGenRef = useRef(0);
    const [rememberedSelected, setSelected] = useListState('channels:selected', () => new Set<string>());   // channel ids
    const lastClickedRef = useRef<any>(null);                     // shift-range anchor (interaction-only)
    const [lastGroupId, setLastGroupId] = useListState<any>('channels:group', () => null);    // last-clicked group row (for Delete Group)
    const [collapsedGroups, setCollapsedGroups] = useListState('channels:collapsed', () => new Set());   // group ids (default expanded)
    const [filterText, setFilterText] = useListState('channels:filter', () => '');
    const [columns] = useState(() => createColumnManager('channels', CHANNEL_COL_WIDTHS, STORAGE_COLUMNS.map(c => c.key), []));
    const shownSettings = () => STORAGE_COLUMNS.filter(c => !columns.isHidden(c.key));
    const [visibleStorage, setVisibleStorage] = useState(shownSettings);
    const [filterEdited, setFilterEdited] = useState(false);
    // Groups/Channels arrangement + tag display: Swing's filter-bar toggles,
    // one preference shared with the Dashboard.
    const [viewMode, setViewModeState] = useState<ViewMode>(loadViewMode);
    const [tagMode, setTagModeState] = useState<TagMode>(loadTagMode);
    const groupView = viewMode === 'group';

    useEffect(() => {
        if (!groupView) setLastGroupId(null);
    }, [groupView, setLastGroupId]);

    function setViewMode(mode: ViewMode) {
        setViewModeState(mode);
        saveViewMode(mode);
        // Channel view has no group rows, so a group selection cannot survive it.
        if (mode === 'channel') setLastGroupId(null);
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

    // Share the same values across filtering, sort comparisons and cells for this render.
    const settingsByChannel = new Map<string, ReturnType<typeof storageCells>>();
    function settingsFor(channel: any) {
        let cells = settingsByChannel.get(channel.id);
        if (!cells) {
            cells = storageCells(channel);
            settingsByChannel.set(channel.id, cells);
        }
        return cells;
    }

    function matchesFilter(channel: any) {
        const needle = filterText.trim().toLowerCase();
        if (!needle) return true;
        if (String(channel.name || '').toLowerCase().includes(needle)) return true;
        if (channelTags(channel).some(t => String(t.name || '').toLowerCase().includes(needle))) return true;
        if (!visibleStorage.length) return false;
        const cells = settingsFor(channel);
        return visibleStorage.some(c => cells[c.key].label.toLowerCase().includes(needle));
    }

    const grouped = channels.length ? groupedChannels() : [];
    const shownChannels = channels.filter(matchesFilter);
    // Counts and explicit group actions include collapsed members. A channel
    // selection can only include rows reachable in the current tree.
    const expandedIds = groupView && collapsedGroups.size
        ? new Set(grouped.flatMap(group => collapsedGroups.has(group.id) ? [] : group.channels.map((c: any) => c.id)))
        : null;
    const selectableIds = shownChannels.reduce((ids, channel) => {
        if (!expandedIds || expandedIds.has(channel.id)) ids.add(channel.id);
        return ids;
    }, new Set<string>());
    const selected = new Set([...rememberedSelected].filter(id => selectableIds.has(id)));
    const displayedChannels = useRef<typeof channels>([]);
    const currentSelection = useRef(selected);
    useLayoutEffect(() => { currentSelection.current = selected; });
    const displayedAcknowledgedWrites = useRef<typeof enabledWrites | undefined>(undefined);
    const acknowledgedWritesByList = useRef(new WeakMap<typeof channels, typeof enabledWrites>());
    useLayoutEffect(() => {
        displayedChannels.current = shownChannels;
        const acknowledged = acknowledgedWritesByList.current.get(channels);
        if (acknowledged) {
            displayedAcknowledgedWrites.current = acknowledged;
            const byId = new Map(channels.map(channel => [channel.id, channel]));
            for (const [id, write] of acknowledged) {
                if (localEnabledWrite(id) !== write) continue;
                const channel = byId.get(id);
                const enabled = channel?.exportData?.metadata?.enabled;
                // A matching list confirms Disable. Keep its evidence for an
                // editor read that omits metadata before the list sees Enable.
                if (write.enabled || (write.reconciled && (enabled === true || enabled === 'true'))) enabledWrites.delete(id);
                else if (isChannelDisabled(channel)) write.reconciled = true;
            }
            acknowledgedWritesByList.current.delete(channels);
        }
        return () => { displayedChannels.current = []; };
    }, [channels, shownChannels]);
    useEffect(() => {
        if (!actionsReady && !filterEdited) return;
        // Filter edits can hide cached rows before a fresh read can establish removal.
        const cachedIds = actionsReady ? null : new Set(channels.map(channel => channel.id));
        const keepChannel = (id: string) => selectableIds.has(id) || (cachedIds !== null && !cachedIds.has(id));
        if (lastClickedRef.current && !keepChannel(lastClickedRef.current)) lastClickedRef.current = null;
        setSelected(prev => {
            const next = new Set([...prev].filter(keepChannel));
            return next.size === prev.size ? prev : next;
        });
    }, [actionsReady, filterEdited, channels, selectableIds, setSelected]);

    function currentTargets(ids: ReadonlySet<string>) {
        return displayedChannels.current.filter(channel => ids.has(channel.id));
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
        return CHANNEL_COLUMNS.map(c => ({
            key: c.key, label: c.label, align: c.key === 'revDelta' ? 'right' : undefined,
            mono: c.key === 'id', tree: c.key === 'status',
            lastColumnMinWidth: STORAGE_COLUMNS.some(column => column.key === c.key) ? c.width : undefined,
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
                    case 'messageStorage':
                    case 'contentPruning':
                    case 'metadataPruning':
                    case 'archive':
                    case 'pruneErrored':
                    case 'removeOnCompletion':
                    case 'encryptContent':
                        return isGroup ? null : settingsFor(n.channel)[c.key].sort;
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
                    case 'messageStorage':
                    case 'contentPruning':
                    case 'metadataPruning':
                    case 'archive':
                    case 'pruneErrored':
                    case 'removeOnCompletion':
                    case 'encryptContent':
                        return isGroup ? '' : settingsFor(n.channel)[c.key].label;
                    default: return '';
                }
            }
        }));
    }

    // A click on a group row selects the group (mutually exclusive with channel
    // selection), matching the legacy selectGroup().
    function selectGroup(group: any) {
        setLastGroupId(group.id);
        setSelected(new Set());
        lastClickedRef.current = null;
    }

    // A click on a channel row: ctrl/meta toggles, shift extends the range over
    // the visible (expanded, filtered, sorted) channels, plain selects one — and
    // clears any group selection (mutually exclusive). Mirrors the legacy click.
    function selectChannel(channel: any, e: any, visibleNodes: () => any[], from?: string) {
        const visible = () => visibleNodes().filter(n => n.kind === 'channel').map(n => n.channel.id);
        setSelected(channelSelection(selected, channel.id, e, lastClickedRef, visible, from));
        setLastGroupId(null);
    }

    function onRowSelect(node: any, e: any, visibleNodes: () => any[], from?: string) {
        if (!actionsReadyRef.current) return;
        if (node.kind === 'group' && !groupsReadyRef.current) return;
        if (node.kind === 'group') selectGroup(node.group);
        else selectChannel(node.channel, e, visibleNodes, from);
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
        } else if (platform.checkTask('channel', 'doEditChannel') && currentTargets(new Set([node.channel.id])).length) router.navigate(`/channels/${node.channel.id}/edit`);
    }

    // Right-click on blank space (empty list, or below the rows): clear any
    // selection and offer the channel-panel background actions — the Swing
    // MirthTree background popup, so New Channel is reachable when the list is empty.
    function onEmptyMenu(e: any) {
        e.preventDefault();
        if (selected.size || lastGroupId) {
            setSelected(new Set());
            lastClickedRef.current = null;
            setLastGroupId(null);
        }
        // Group tasks exist only in Group view (Swing drops the Group Tasks pane
        // in channel mode).
        contextMenu(e.clientX, e.clientY, [
            { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: () => refresh() },
            '-',
            { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() },
            { label: 'Import Channel', icon: 'import', task: 'doImportChannel', group: 'channel', onClick: () => importTask() },
            { label: 'Export All Channels', icon: 'export', task: 'doExportAllChannels', group: 'channel', disabled: !actionsReady, onClick: () => exportAllTask() },
            ...(groupView ? [
                '-' as const,
                { label: 'New Group', icon: 'plus', task: 'doNewGroup', group: 'channelGroup', onClick: () => newGroupTask() },
                { label: 'Import Group', icon: 'import', task: 'doImportGroup', group: 'channelGroup', onClick: () => importGroupTask() },
                { label: 'Export All Groups', icon: 'export', task: 'doExportAllGroups', group: 'channelGroup', disabled: !groupsReady, onClick: () => exportGroupsTask() }
            ] : [])
        ]);
    }

    function onRowMenu(node: any, e: any) {
        e.preventDefault();
        if (!actionsReadyRef.current) return;
        if (node.kind === 'group') {
            if (!groupsReadyRef.current) return;
            selectGroup(node.group);
            const isRealGroup = node.group.id !== DEFAULT_GROUP_ID;
            const group = node.group.group || node.group;   // the raw engine group object
            contextMenu(e.clientX, e.clientY, [
                { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: () => refresh() },
                '-',
                { label: 'New Group', icon: 'plus', task: 'doNewGroup', group: 'channelGroup', onClick: () => newGroupTask() },
                { label: 'Edit Group Details', icon: 'edit', task: 'doEditGroupDetails', group: 'channelGroup', hidden: !isRealGroup, onClick: () => editGroupTask(group) },
                { label: 'Delete Group', icon: 'trash', danger: true, task: 'doDeleteGroup', group: 'channelGroup', hidden: !isRealGroup, onClick: () => deleteGroupTask(group) },
                '-',
                { label: 'Import Group', icon: 'import', task: 'doImportGroup', group: 'channelGroup', onClick: () => importGroupTask() },
                { label: 'Export Group', icon: 'export', task: 'doExportGroup', group: 'channelGroup', onClick: () => exportGroupTask(group) },
                { label: 'Export All Groups', icon: 'export', task: 'doExportAllGroups', group: 'channelGroup', onClick: () => exportGroupsTask() },
                '-',
                { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() }
            ]);
            return;
        }
        const channel = node.channel;
        // The menu acts on the selection that includes this row, else on just this
        // row (which also becomes the selection). Resolve the captured IDs
        // against the current filter when the user chooses an item.
        const ids = selected.has(channel.id) ? selected : new Set([channel.id]);
        const rows = currentTargets(ids);
        const targets = () => currentTargets(ids).filter(c => currentSelection.current.has(c.id));
        if (!selected.has(channel.id)) {
            lastClickedRef.current = channel.id;
            setSelected(new Set([channel.id]));
            setLastGroupId(null);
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
                onClick: () => {
                    if (!actionsReadyRef.current) return;
                    const current = targets();
                    const target = current.find(c => c.id === channel.id);
                    if (!target) return;
                    const ctx = { platform, channel: target, selectedIds: new Set(current.map(c => c.id)) };
                    if (a.isEnabled ? a.isEnabled(ctx) : current.length === 1) a.onInvoke(target, ctx);
                }
            }));
        // Full Swing channelPopupMenu (ChannelPanel) — the whole Channel Tasks
        // list, with Swing's visibility rules: Deploy needs at least one enabled
        // channel in the selection (disabled channels are never deployed), Enable
        // needs a disabled one, Disable an enabled one, and Move to Group exists
        // only in Group view.
        const anyEnabled = rows.some(isEnabled);
        const anyDisabled = rows.some((c: any) => !isEnabled(c));
        contextMenu(e.clientX, e.clientY, [
            { label: 'Refresh', icon: 'refresh', task: 'doRefreshChannels', group: 'channel', onClick: () => refresh() },
            { label: 'Redeploy All', icon: 'deploy', task: 'doRedeployAll', group: 'channel', onClick: () => redeployAllTask() },
            '-',
            { label: 'New Channel', icon: 'plus', task: 'doNewChannel', group: 'channel', onClick: () => newTask() },
            { label: 'Import Channel', icon: 'import', task: 'doImportChannel', group: 'channel', onClick: () => importTask() },
            { label: 'Export All Channels', icon: 'export', task: 'doExportAllChannels', group: 'channel', onClick: () => exportAllTask() },
            '-',
            { label: 'Edit Channel', icon: 'edit', task: 'doEditChannel', group: 'channel', onClick: () => {
                if (actionsReadyRef.current && targets().some(c => c.id === channel.id)) router.navigate(`/channels/${channel.id}/edit`);
            } },
            { label: 'View Messages', icon: 'messages', task: 'doViewMessages', group: 'channel', onClick: () => messagesTask(targets()) },
            '-',
            { label: 'Deploy Channel', icon: 'deploy', task: 'doDeployChannel', group: 'channel', hidden: !anyEnabled, onClick: () => deployTask(targets()) },
            { label: 'Enable Channel', icon: 'check', task: 'doEnableChannel', group: 'channel', hidden: !anyDisabled, onClick: () => setEnabledTask(true, targets()) },
            { label: 'Disable Channel', icon: 'x', task: 'doDisableChannel', group: 'channel', hidden: !anyEnabled, onClick: () => setEnabledTask(false, targets()) },
            '-',
            { label: 'Clone Channel', icon: 'copy', task: 'doCloneChannel', group: 'channel', hidden: !platform.checkTask('channel', 'doNewChannel'), onClick: () => cloneTask(targets()) },
            { label: 'Export Channel', icon: 'export', task: 'doExportChannel', group: 'channel', onClick: () => exportTask(targets()) },
            { label: 'Move to Group…', icon: 'folder', task: 'doAssignChannelToGroup', group: 'channelGroup', hidden: !groupView || !groupsReady, onClick: () => moveToGroupTask(targets()) },
            ...(pluginItems.length ? ['-', ...pluginItems] : []),
            '-',
            { label: 'Delete Channel', icon: 'trash', danger: true, task: 'doDeleteChannel', group: 'channel', onClick: () => deleteTask(targets()) }
        ]);
    }

    // Drop a dragged channel onto a group row to re-group it. The whole current
    // channel selection moves when the dragged channel is part of it (legacy
    // dragstart behavior); otherwise just the dragged channel.
    async function onRowDrop(fromKey: any, toNode: any) {
        if (!groupsReadyRef.current) return;
        if (toNode.kind !== 'group' || !platform.checkTask('channelGroup', 'doAssignChannelToGroup')) return;
        const id = String(fromKey || '').replace(/^ch:/, '');
        if (!id) return;
        const ids = selected.has(id) ? new Set(selected) : new Set([id]);
        const targets = currentTargets(ids);
        if (!targets.length) return;
        if (await confirmDialog('Move to Group',
            `Move ${describeTargets('channel', targets)} to group "${toNode.group.name}"?`,
            { okLabel: 'Move' })) {
            const targets = currentTargets(ids);
            if (targets.length) await moveChannelsToGroup(new Set(targets.map(c => c.id)), toNode.group.id);
        }
    }

    const byName = (a: any, b: any) => String(a.name || '').localeCompare(String(b.name || ''));

    /* ---- data --------------------------------------------------------------- */

    /* Mutable data is read through refs so the mount's plugin listener always
       merges into the latest snapshot. Departed/superseded requests cannot
       repopulate the shared cache or change the new view's state. */
    async function refresh() {
        if (!mountedRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const gen = ++refreshGenRef.current;
        const acknowledged = acknowledgedEnabledWrites();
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
        if (denied(channelResult)) {
            channelEnabledIntents.clear();
            next.channels = [];
            next.hasChannels = false;
            setSelected(new Set());
        }
        if (denied(groupResult)) { next.groups = []; setLastGroupId(null); }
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
            acknowledgedWritesByList.current.set(nextChannels, acknowledged);
            next.channels = nextChannels;
            next.hasChannels = true;
            // Prune only when the authoritative channel request succeeded.
            const ids = new Set(nextChannels.map((c: any) => c.id));
            for (const id of channelEnabledIntents.keys()) {
                if (!ids.has(id)) channelEnabledIntents.delete(id);
            }
            setSelected(prev => {
                const next = new Set([...prev].filter((id: any) => ids.has(id)));
                return next.size === prev.size ? prev : next;
            });
        }
        if (groupResult.status === 'fulfilled') {
            const nextGroups = groupResult.value.filter((g: any) => g && g.id);
            next.groups = nextGroups;
            setLastGroupId((prev: any) => (prev && prev !== DEFAULT_GROUP_ID && !nextGroups.some((g: any) => g.id === prev) ? null : prev));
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

    function selectedChannels() {
        return currentTargets(selected);
    }

    // A group selection also provides context for the command palette.
    function effectiveChannels(): typeof channels {
        if (selected.size) return shownChannels.filter(c => selected.has(c.id));
        if (lastGroupId && groupsReadyRef.current) {
            const g = groupedChannels().find(x => x.id === lastGroupId);
            return g ? g.channels : [];
        }
        return [];
    }

    function channelActionTargets() {
        return currentTargets(new Set(effectiveChannels().map(c => c.id)));
    }

    const paletteChannels = actionsReady ? effectiveChannels().filter(matchesFilter) : [];
    usePaletteContext({
        kind: 'channel', surface: 'channels',
        channelIds: paletteChannels.map((channel: any) => channel.id),
        channels: paletteChannels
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
    function newTask() {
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

    async function prepareImportResources(channels: Element[], assertSession: () => void) {
        await refreshBackupResources(channels, assertSession, async error => {
            // Swing suppresses permission denials when refreshing resources for an import.
            if (!mountedRef.current || (error instanceof ApiError && error.status === 403)) return;
            await alertInformation(`The import will keep the resource assignments from the backup.\n\n${loadErrorMessage(error, 'server resources', 'resources')}`,
                'Error Loading Resources');
        });
        assertSession();
        return mountedRef.current;
    }

    async function importTask() {
        if (importBusyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        importBusyRef.current = true;
        try {
            const file = await pickFile('.xml,.json');
            assertSession();
            if (!file || !mountedRef.current) return;
            const content = String(file.content || '').trim();
            const root = content.startsWith('<') ? parseImportDocument(content, 'Not a valid channel XML file').documentElement : null;
            if (root && root.tagName !== 'channel' && !root.tagName.endsWith('.InvalidChannel')) {
                throw new Error('Not a valid channel XML file');
            }
            if (root) checkImportedMetaData(root);
            const importIds = importIdsFor(content);
            let draft: { model: any; serialize?: (submitted: any) => string } | undefined;
            let openSavedId: string | undefined;
            const existingChannels = await api.channels.list();
            assertSession();
            if (!mountedRef.current) return;
            if (root) {
                const allowDraft = root.tagName === 'channel' && !root.getAttribute('class')?.endsWith('.InvalidChannel');
                const [channel] = standaloneChannelReader(root, true)(root);
                const imported = await importChannelElement(channel, existingChannels, {
                    allowDraft, assertSession, importIds,
                    prepareResources: () => prepareImportResources([channel], assertSession)
                });
                if (!imported) return;
                draft = imported.draft;
                if (imported.openSaved) openSavedId = imported.id;
            } else {
                // The engine can emit a metadata name as a JSON number. Keep its exact source text.
                const numericNames = new WeakMap<object, Record<string, string>>();
                let obj = JSON.parse(content, function (key, value, context?: { source?: string }) {
                    if (typeof value === 'number' && context?.source
                        && (key === 'name' || key === '$' || (key === '0' && Array.isArray(this) && this.length === 1))) {
                        const fields = numericNames.get(this) ?? {};
                        fields[key] = context.source;
                        numericNames.set(this, fields);
                    }
                    return value;
                });
                if (obj && typeof obj === 'object' && obj.channel) obj = obj.channel;
                const preserveColumnNames = (properties: any, editable = false) => {
                    const columns = properties?.metaDataColumns;
                    if (editable && Array.isArray(columns) && columns.length === 1) {
                        const [collection] = columns;
                        if (collection === '' || (collection && typeof collection === 'object' && !Array.isArray(collection)
                            && (Object.hasOwn(collection, 'metaDataColumn')
                                || Object.hasOwn(collection, 'com.mirth.connect.donkey.model.channel.MetaDataColumn')
                                || Object.keys(collection).every(key => key === '@class')))) {
                            properties.metaDataColumns = collection;
                        }
                    }
                    for (const column of api.asList(properties?.metaDataColumns, 'metaDataColumn')) {
                        let value = column?.name;
                        let source = numericNames.get(column)?.name;
                        if (editable && Array.isArray(value) && value.length === 1) {
                            source = numericNames.get(value)?.['0'];
                            value = value[0];
                        }
                        const nameClass = value?.['@class'];
                        if (editable && value && typeof value === 'object' && Object.hasOwn(value, '$')
                            && (nameClass === undefined || nameClass === 'string' || nameClass === 'java.lang.String')) {
                            source = numericNames.get(value)?.$;
                            value = value.$;
                        }
                        if (typeof value === 'number') {
                            if (!source && !Number.isSafeInteger(value)) throw new Error('Cannot read the exact metadata column name. Import the channel as XML.');
                            column.name = source ?? String(value);
                        } else if (editable && value !== column?.name && (typeof value === 'string' || typeof value === 'boolean')) {
                            column.name = String(value);
                        }
                    }
                };
                // Validate the parsed model before identity and library actions.
                const [reserved] = validateMetaDataNames(obj);
                if (reserved) throw new Error(reserved);
                preserveColumnNames(obj?.properties);
                normalizeChannelDataTypeArrays(obj);
                const resolved = await resolveImportName(obj.name || '', obj.id || '', existingChannels, assertSession, importIds);
                assertSession();
                if (!resolved) return;
                const opensEditor = !resolved.overwrite && !String(obj['@class'] ?? '').endsWith('.InvalidChannel');
                if (opensEditor) {
                    const { destinationConnectors } = obj;
                    normalizeImportedChannelRecords(obj);
                    preserveColumnNames(obj.properties, true);
                    if (destinationConnectors !== obj.destinationConnectors) normalizeChannelDataTypeArrays(obj);
                }
                const bundled = api.asList(obj.exportData && obj.exportData.codeTemplateLibraries, 'codeTemplateLibrary')
                    .filter(l => l && typeof l === 'object' && l.id);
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
                    const choice = await promptImportLibraries(resolved.name, bundled.length);
                    assertSession();
                    if (choice === 'cancel') return;
                    if (choice === 'yes') await importLibraryObjectsJson(
                        consolidateBundledLibraries([{ libraries: bundled, channelId: obj.id }]), assertSession, importIds);
                }
                if (obj.exportData) delete obj.exportData.codeTemplateLibraries;
                assertSession();
                if (opensEditor) {
                    draft = { model: decodeChannelTemplates(obj) };
                } else {
                    const saved = await updateChannelWithConflict(obj.id,
                        override => api.channels.update(obj.id, obj, override),
                        { userId: store.getState('user')?.id, confirmConflict: () => confirmChannelOverwrite(obj), assertSession });
                    if (!saved) return;
                }
            }
            pendingImportRef.current = null;
            if (draft) {
                assertSession();
                if (!mountedRef.current) return;
                normalizeImportedChannelScripts(draft.model);
                beginImportedChannelEdit(draft.model, draft.serialize);
                openChannelDraft(draft.model);
                return;
            }
            toast(`Imported ${file.name}`);
            if (openSavedId && mountedRef.current) router.navigate(`/channels/${encodeURIComponent(openSavedId)}/edit`);
            else await refresh();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            if (!mountedRef.current) return;
            toast(e.message, 'error');
            await refresh();
        } finally { importBusyRef.current = false; }
    }

    /* Exports use the engine's own XStream XML (Accept: application/xml) so the
       files are interchangeable with the Swing Administrator. The engine bundles
       the channel's code template libraries into exportData when asked
       (includeCodeTemplateLibraries) — same format the Swing client produces. */
    async function exportTask(rows: any) {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const channel = requireSingle(rows);
        if (!channel) return;
        try {
            await exportSavedChannel(channel, assertSession);
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    async function exportAllTask() {
        if (!actionsReadyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        if (!channels.length) { toast('No channels to export', 'warn'); return; }
        try {
            const libraries = await chooseExportLibraries(channels.map(channel => channel.id), assertSession);
            assertSession();
            if (libraries == null) return;
            await saveFile('channels.zip', 'application/zip', async () => {
                const xml = await api.getXml('/channels', libraries ? { includeCodeTemplateLibraries: true } : undefined, { timeoutMs: null });
                const elements = await readBackupChannels(xml, libraries, assertSession);
                const returnedIds = new Set(elements.map(element =>
                    [...element.children].find(c => c.tagName === 'id')?.textContent).filter(Boolean));
                const missing = channels.filter(channel => !returnedIds.has(String(channel.id)));
                if (missing.length) throw new Error(`The engine omitted ${missing.length} channel${missing.length === 1 ? '' : 's'} from the export`);
                const zip = createZip();
                const used = new Set<string>();
                for (const element of elements) {
                    const direct = (tag: string) => [...element.children].find(c => c.tagName === tag)?.textContent;
                    zip.add(exportFileName(direct('name'), direct('id') || 'channel', used), serializeChannelExport(element));
                }
                return zip.blob();
            }, assertSession);
            assertSession();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    function openChannelDraft(model: any) {
        store.setState('editingChannel', model);
        store.setState('editingChannelDirty', true);
        router.navigate(`/channels/${encodeURIComponent(model.id)}/edit?new=1`);
    }

    async function cloneTask(rows: any) {
        const channel = requireSingle(rows);
        if (!channel || cloneRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const controller = new AbortController();
        cloneRef.current = controller;
        const active = () => {
            assertSession();
            return !controller.signal.aborted && actionsReadyRef.current
                && platform.checkTask('channel', 'doCloneChannel') && platform.checkTask('channel', 'doNewChannel')
                && dataRef.current.channels.some(c => c.id === channel.id);
        };
        try {
            if (!active()) return;
            const copy = await loadChannelForClone(channel.id);
            const sourceName = String(copy.name ?? '');
            let name = sourceName;
            while (active()) {
                const entered = await promptDialog('Clone Channel', 'Please enter a new name for the channel.', name, { signal: controller.signal });
                if (entered == null || !active()) return;
                name = entered.trim() ? entered : '';
                // The fresh source may have been renamed since the list loaded.
                const existing = dataRef.current.channels.map(c => c.id === channel.id ? { id: channel.id, name: sourceName } : c);
                const error = channelNameError(name, copy.id, existing);
                if (error) {
                    await alertWarning(error, controller.signal);
                    continue;
                }
                copy.name = name;
                openChannelDraft(copy);
                return;
            }
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            if (!controller.signal.aborted) toast(e.message, 'error');
        } finally { cloneRef.current = null; }
    }

    async function deleteTask(selRows: any) {
        const rows = requireAny(selRows);
        if (!rows) return;
        if (!await confirmDialog('Delete channels', `Permanently delete ${describeTargets('channel', rows)}? This cannot be undone.`, { danger: true, okLabel: 'Delete' })) return;
        for (const channel of rows) {
            try { await api.channels.remove(channel.id); } catch (e: any) { toast(e.message, 'error'); }
        }
        refresh();
    }

    async function setEnabledTask(enabled: boolean, rows: typeof channels) {
        if (!mountedRef.current || !actionsReadyRef.current) return;
        if (!rows.length) { toast('Select a channel or group first', 'warn'); return; }
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const isCurrent = () => {
            try { assertSession(); } catch { return false; }
            return platform.checkTask('channel', enabled ? 'doEnableChannel' : 'doDisableChannel');
        };
        if (!isCurrent()) return;
        // A refresh can replace the authoritative list before React commits the rows.
        const currentIds = new Set(dataRef.current.channels.map(channel => channel.id));
        let sharedTags: ReturnType<typeof sharedChannelTags> | undefined;
        const resolveTags = () => sharedTags ??= sharedChannelTags(dataRef.current.channels);
        const targets = rows.filter(row => currentIds.has(row.id)).map(row => {
            const intent: ChannelEnabledIntent = { enabled, isCurrent, saveVersion: 0 };
            const priorWrite = enabled ? localEnabledWrite(row.id) : undefined;
            return {
                row,
                intent,
                selected: enabled ? channelEnableSnapshot(row, resolveTags) : undefined,
                // The displayed list already reflects writes acknowledged before its request.
                priorWrite: priorWrite === displayedAcknowledgedWrites.current?.get(row.id) ? undefined : priorWrite
            };
        });
        // Claim the entire batch before awaiting validation or engine writes.
        for (const { row, intent } of targets) channelEnabledIntents.set(row.id, intent);
        type Target = typeof targets[number];
        const owns = ({ row, intent }: Target) => channelEnabledIntents.get(row.id) === intent;
        const canceled = new Error('The channel enable action is no longer current.');
        const skipped = new Map<Target, string>();
        const apply = async (target: Target) => {
            const { row, intent, selected, priorWrite } = target;
            const canAct = () => owns(target) && isCurrent();
            try {
                const pending = localEnabledWrite(row.id);
                if (pending && !pending.acknowledged) await pending.request.catch(() => {});
                while (canAct()) {
                    if (intent.skip) {
                        skipped.set(target, `${row.name}: ${intent.skip}`);
                        return;
                    }
                    const operation = pendingChannelOperation(row.id);
                    if (operation) return operation;
                    const version = intent.saveVersion;
                    if (selected) await validateChannelForEnable(row.id, selected, priorWrite, () => {
                        if (!canAct()) throw canceled;
                    });
                    if (!canAct()) return;
                    // An operation may have started during verification. Check
                    // again in the same turn that sends the enabled write.
                    if (pendingChannelOperation(row.id) || version !== intent.saveVersion) continue;
                    await writeChannelEnabled(row.id, intent, assertSession);
                    return;
                }
            } catch (e: any) {
                if (e === canceled || !canAct()) return;
                if (enabled) skipped.set(target, `${row.name}: ${intent.skip ?? e.message}`);
                else toast(e.message, 'error');
            }
        };
        try {
            let remaining = targets;
            while (remaining.length) {
                const deferred: { target: Target; done: Promise<void> }[] = [];
                for (const target of remaining) {
                    if (!isCurrent()) return;
                    if (!owns(target)) continue;
                    const operation = await apply(target);
                    if (operation) deferred.push({ target, done: operation.done });
                }
                if (!deferred.length) break;
                // A save or deployment can pause its own row while the rest of the batch proceeds.
                await Promise.race(deferred.map(item => item.done));
                remaining = deferred.map(item => item.target);
            }
            if (!isCurrent()) return;
            const problems = [...skipped].filter(([target]) => owns(target)).map(([, message]) => message);
            if (problems.length) toast(`Could not ${enabled ? 'enable' : 'disable'} these channels.\n${problems.join('\n')}`, 'warn');
            platform.events.emit('channels:changed');
        } finally {
            for (const target of targets) if (owns(target)) channelEnabledIntents.delete(target.row.id);
        }
    }

    async function deployTask(rows: any) {
        if (!actionsReadyRef.current) return;
        if (!rows.length) { toast('Select a channel or group first', 'warn'); return; }
        let target = rows.length === 1 ? rows[0].name : `${rows.length} channels`;
        try {
            if (!await runLifecycle('deploy', rows.map((c: any) => c.id), actual => { target = actual; })) return;
            // Move to the Dashboard to watch deployment (matches Swing).
            toast(`Deploying ${target}`);
            router.navigate('/dashboard');
        } catch (e: any) {
            // Deploy compile failures return the engine's full exception — show it
            // in the readable/copyable detail modal, not a giant corner toast.
            errorModal('Channel Deployment Failed', e, target);
            refresh();
        }
    }

    function messagesTask(rows: any) {
        const channel = requireSingle(rows);
        if (!channel) return;
        router.navigate(`/messages/${channel.id}`);
    }

    function saveGroupChanges(change: (groups: any[]) => any[], removedIds: string[] = [], expectedGroup?: any) {
        return mutateChannelGroups(change, removedIds, { expectedGroup,
            confirmOverwrite: () => confirmDialog('Channel Groups Modified',
                'One or more channel groups have been modified since you last refreshed. Do you want to overwrite the changes?',
                { danger: true, okLabel: 'Overwrite' }) });
    }

    /* Move channels between groups (used by the modal task and drag/drop).
       targetId DEFAULT_GROUP_ID means "remove from all groups". */
    async function moveChannelsToGroup(ids: any, targetId: any) {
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
        if (!platform.checkTask('channelGroup', 'doAssignChannelToGroup')) return;
        const rows = requireAny(selRows);
        if (!rows) return;
        const ids = new Set<string>(rows.map((c: any) => c.id));
        const picker = select(
            [{ value: DEFAULT_GROUP_ID, label: '[Default Group]' },
             ...groups.map(g => ({ value: g.id, label: g.name }))],
            DEFAULT_GROUP_ID);
        picker.setAttribute('aria-label', 'Destination group');
        modal({
            title: 'Move to Group',
            body: h('div.field',
                h('label', { style: { overflowWrap: 'anywhere' } }, `Move ${describeTargets('channel', rows)} to:`), picker),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Move', primary: true,
                    onClick: () => {
                        if (!groupsReadyRef.current || !platform.checkTask('channelGroup', 'doAssignChannelToGroup')
                            || currentTargets(ids).filter(c => currentSelection.current.has(c.id)).length !== ids.size) {
                            toast('The selection or permissions changed. Select channels again to move them.', 'warn');
                            return;
                        }
                        return moveChannelsToGroup(ids, picker.value);
                    }
                }
            ]
        });
    }

    /* ---- group tasks --------------------------------------------------------------- */

    async function newGroupTask() {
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

    async function deleteGroupTask(g: any) {
        const group = requireGroup(g);
        if (!group) return;
        if (!await confirmDialog('Delete Group', `Delete group "${group.name}"? Its channels move to the Default Group.`, { danger: true, okLabel: 'Delete' })) return;
        try {
            if (!await saveGroupChanges((updated: any[]) => updated.filter(x => x.id !== group.id), [group.id], group)) return;
            toast(`Deleted group ${group.name}`);
            setLastGroupId(null);
            refresh();
        } catch (e: any) {
            toast(e.message, 'error');
        }
    }

    function editGroupTask(g: any) {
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
                            }, [], group)) return false;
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
        const readChannels = standaloneChannelReader(root, true);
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

    async function importGroupTask() {
        if (importBusyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        importBusyRef.current = true;
        let importedChannelCount = 0;
        let failedChannelCount = 0;
        try {
            const file = await pickFile('.xml');
            assertSession();
            if (!file) return;
            const content = String(file.content || '').trim();
            const importIds = importIdsFor(content);
            const doc = parseImportDocument(content, 'Not a valid XML file');
            checkImportedMetaData(doc.documentElement);
            const verdict = checkImportVersionFromDoc(doc, 'group');
            if (verdict.action === 'block') { await alertInformation(verdict.message); return; }
            if (verdict.action === 'confirm' && !await optionYesNo('Select an Option', verdict.message)) return;
            assertSession();
            const parsed = readImportGroups(doc.documentElement);
            // All prerequisite reads finish before any library or channel write.
            const [baselineGroups, knownChannels] = await Promise.all([api.channelGroups.list(), api.channels.list()]);
            assertSession();
            const resolvedChannelIds = new Map<string, string>();
            const failedChannelIds = new Set<string>();
            // Resolve imported channel identities before saving library bindings.
            // Swing saves libraries first, but then changing a channel ID would
            // leave those bindings on the old channel. All writes still happen
            // library-first; only the conflict decisions happen beforehand.
            const preparedChannels = new Map<string, any>();
            const preparedChannelElements: Element[] = [];
            const reservedChannels = structuredClone(knownChannels);
            for (const { embeddedChannels } of parsed) {
                for (const embedded of embeddedChannels) {
                    if (!embedded.isDefinition || preparedChannels.has(embedded.id) || failedChannelIds.has(embedded.id)) continue;
                    const name = [...embedded.element.children].find(child => child.tagName === 'name')?.textContent || '';
                    const resolved = await resolveImportName(name, embedded.id, reservedChannels, assertSession, importIds);
                    assertSession();
                    if (!resolved) { failedChannelIds.add(embedded.id); failedChannelCount++; continue; }
                    preparedChannels.set(embedded.id, resolved);
                    preparedChannelElements.push(embedded.element);
                    const previous = reservedChannels.find(channel => channel.id === resolved.id);
                    if (previous) Object.assign(previous, resolved);
                    else reservedChannels.push(resolved);
                }
            }
            // Read the catalog once so every member uses the same resource definitions.
            if (!await prepareImportResources(preparedChannelElements, assertSession)) return;
            const imported: { group: any; replacedId?: string }[] = [];
            let plannedGroups: any[] = structuredClone(baselineGroups);

            const bundles: { libraries: any[]; channelId: string }[] = [];
            for (const { embeddedChannels } of parsed) {
                for (const embedded of embeddedChannels) {
                    if (!embedded.isDefinition || failedChannelIds.has(embedded.id)) continue;
                    const data = channelImportData(embedded.element);
                    const elements = data?.querySelectorAll(':scope > codeTemplateLibraries > codeTemplateLibrary') ?? [];
                    const libraries = bundledLibrariesFromXml([...elements]);
                    for (const library of libraries) {
                        const enabled = api.asList(library.enabledChannelIds, 'string').map(id => preparedChannels.get(String(id))?.id || String(id));
                        library.enabledChannelIds = enabled.length ? { string: [...new Set(enabled)] } : '';
                    }
                    bundles.push({ libraries, channelId: preparedChannels.get(embedded.id)?.id || embedded.id });
                }
            }
            const bundledLibraries = consolidateBundledLibraries(bundles);
            if (bundledLibraries.length) {
                const groupName = parsed.length === 1 ? parsed[0].group.name : file.name;
                const choice = await promptImportLibraries(groupName, bundledLibraries.length, 'Group');
                assertSession();
                if (choice === 'cancel') return;
                if (choice === 'yes') await importLibraryObjectsJson(bundledLibraries, assertSession, importIds);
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
                            checkVersion: false, importLibraries: false, assertSession, importIds,
                            resolvedIdentity: preparedChannels.get(embedded.id)
                        });
                        assertSession();
                    } catch (e: any) {
                        assertSession();
                        failedChannelIds.add(embedded.id);
                        failedChannelCount++;
                        toast(`Error importing channel: ${e.message || e}`, 'error');
                        continue;
                    }
                    if (resolved === false) {
                        failedChannelIds.add(embedded.id);
                        failedChannelCount++;
                        continue;
                    }
                    importedChannelCount++;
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
                        failedChannelIds.add(embedded.id);
                        failedChannelCount++;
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
                        const result = await optionYesNo('Import Group', "Would you like to overwrite the existing group? Choose 'No' to create a new group.");
                        assertSession();
                        return Boolean(result);
                    },
                    rename: async name => {
                        const result = await promptDialog('Import Group', 'Please enter a new name for the group.', name);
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
                if (!resolved) {
                    toast(`Group import cancelled. ${importedChannelCount} channel(s) already imported have been kept.`, 'warn');
                    return;
                }
                imported.push(resolved);
                plannedGroups = applyGroupImports(baselineGroups, baselineGroups, imported).groups;
            }
            if (imported.length) {
                const latest = await api.channelGroups.list();
                assertSession();
                const payload = applyGroupImports(latest, baselineGroups, imported);
                const result = await api.channelGroups.bulkUpdate(payload.groups, payload.removedIds, false);
                assertSession();
                if (result !== true && result !== 'true') throw new Error('Channel groups changed during import or the engine did not confirm the save. Import again to review the latest groups.');
            }
            pendingImportRef.current = null;
            if (failedChannelCount) toast(`Imported ${parsed.length} group(s) from ${file.name}; ${failedChannelCount} channel(s) were skipped or failed.`, 'warn');
            else toast(`Imported ${parsed.length} group(s) from ${file.name}`);
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(`${e.message}${importedChannelCount ? ` ${importedChannelCount} channel(s) already imported have been kept.` : ''}`, 'error');
        } finally {
            importBusyRef.current = false;
            try { assertSession(); await refresh(); } catch { /* A changed session owns its own refresh. */ }
        }
    }

    /* GET /channelgroups returns membership references, while Swing's exported
       ChannelGroup contains complete Channel objects. Hydrate those references
       from GET /channels before serializing so this file can recreate both the
       group and its channels when imported on another server. */
    async function channelGroupExportElements(groupId: any, libraries: Element[] | false, assertSession: () => void) {
        assertSession();
        const groupsXml = await api.getXml('/channelgroups', undefined, { timeoutMs: null });
        assertSession();
        const groupsDoc = parseImportDocument(groupsXml, 'Engine returned invalid channel group XML');

        const groupsRoot = groupsDoc.documentElement;
        const allGroups = groupsRoot.tagName === 'channelGroup'
            ? [groupsRoot]
            : [...groupsRoot.querySelectorAll(':scope > channelGroup')];
        const wantsDefault = groupId == null || groupId === DEFAULT_GROUP_ID;
        const exportGroups = groupId == null
            ? allGroups
            : groupId === DEFAULT_GROUP_ID
                ? []
                : allGroups.filter(groupEl =>
                    [...groupEl.children].find(c => c.tagName === 'id')?.textContent === groupId);
        if (groupId != null && groupId !== DEFAULT_GROUP_ID && !exportGroups.length) {
            throw new Error('Channel group not found in the engine XML');
        }

        const refsByGroup = new Map<any, { container: any; refs: string[] }>();
        const channelIds = new Set<string>();
        const assignedIds = new Set<string>();
        for (const groupEl of allGroups) {
            const container = [...groupEl.children].find(c => c.tagName === 'channels');
            for (const ref of container ? channelXmlElements(container) : []) {
                const id = [...ref.children].find(x => x.tagName === 'id')?.textContent;
                if (id) assignedIds.add(id);
            }
        }
        for (const groupEl of exportGroups) {
            const container = [...groupEl.children].find(c => c.tagName === 'channels');
            const refs = container
                ? channelXmlElements(container)
                    .map(c => [...c.children].find(x => x.tagName === 'id')?.textContent || '')
                    .filter(Boolean)
                : [];
            refsByGroup.set(groupEl, { container, refs });
            refs.forEach(id => channelIds.add(id));
        }

        const channelById = new Map<string, Element>();
        if (channelIds.size || wantsDefault) {
            const channelParams = wantsDefault
                ? (libraries ? { includeCodeTemplateLibraries: true } : undefined)
                : {
                    channelId: [...channelIds],
                    ...(libraries ? { includeCodeTemplateLibraries: true } : {})
                };
            const channelsXml = await api.getXml('/channels', channelParams, { timeoutMs: null });
            assertSession();
            const fullChannels = await readBackupChannels(channelsXml, libraries, assertSession);
            for (const channelEl of fullChannels) {
                const id = [...channelEl.children].find(c => c.tagName === 'id')?.textContent;
                if (id) channelById.set(id, channelEl);
            }
            if (wantsDefault) {
                const missing = channels.filter(channel => !channelById.has(String(channel.id)));
                if (missing.length) throw new Error(`The engine omitted ${missing.length} channel${missing.length === 1 ? '' : 's'} from the group export`);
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
                if (!channelEl) throw new Error(`Channel ${id} was not returned while exporting its group`);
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
            for (const [id, channelEl] of channelById) {
                if (!assignedIds.has(id)) container.appendChild(groupsDoc.importNode(channelEl, true));
            }
            defaultGroup.appendChild(container);
        }

        return defaultGroup ? [...exportGroups, defaultGroup] : exportGroups;
    }

    async function exportGroupTask(g: any) {
        if (!groupsReadyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        if (!g) { toast('Select a group row first', 'warn'); return; }
        const group = g.id === DEFAULT_GROUP_ID ? g : requireGroup(g);
        if (!group) return;
        try {
            const ids = api.asList(group.channels, 'channel').map((channel: any) => channel && channel.id).filter(Boolean);
            const libraries = await chooseExportLibraries(ids, assertSession);
            assertSession();
            if (libraries == null) return;
            await saveFile(`${group.name || group.id}.xml`, 'application/xml', async () => {
                const [element] = await channelGroupExportElements(group.id, libraries, assertSession);
                return serializeChannelExport(element);
            }, assertSession);
            assertSession();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(e.message, 'error');
        }
    }

    async function exportGroupsTask() {
        if (!groupsReadyRef.current) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        try {
            const libraries = await chooseExportLibraries(channels.map(channel => channel.id), assertSession);
            assertSession();
            if (libraries == null) return;
            await saveFile('channel-groups.zip', 'application/zip', async () => {
                const elements = await channelGroupExportElements(undefined, libraries, assertSession);
                const zip = createZip();
                const used = new Set<string>();
                for (const element of elements) {
                    const direct = (tag: string) => [...element.children].find(c => c.tagName === tag)?.textContent;
                    zip.add(exportFileName(direct('name'), direct('id') || 'channel-group', used), serializeChannelExport(element));
                }
                return zip.blob();
            }, assertSession);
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
        if (!selected.size && !lastGroupId) return;
        setSelected(new Set());
        lastClickedRef.current = null;
        setLastGroupId(null);
    }

    /* ---- mount: load ---- */

    useEffect(() => {
        const releaseDisplay = retainChannelListDisplay();
        mountedRef.current = true;
        refresh();
        // A plugin that mutates a channel out-of-band (e.g. history revert) emits
        // this so the list reflects the change immediately (Swing doRefreshChannels).
        const off = platform.events.on('channels:changed', () => refresh());
        return () => {
            mountedRef.current = false;
            cloneRef.current?.abort();
            actionsReadyRef.current = false;
            groupsReadyRef.current = false;
            liveModelsRef.current = { channels: false, groups: false };
            off();
            releaseDisplay();
        };
    }, []);

    /* ---- task panes (Swing parity, selection-gated) ----
       Channel Tasks: deployable = a channel selected OR a group row selected, and
       Deploy shows only when that selection holds an enabled channel — disabled
       channels are never deployed, so Swing hides the task when all of them are. */
    const eff = effectiveChannels().filter(matchesFilter);
    const channelSel = actionsReady && selected.size > 0;
    const singleChannel = channelSel && selected.size === 1;
    const deployable = channelSel || (groupsReady && !!lastGroupId);
    const showDeploy = deployable && eff.some(isEnabled);
    const showExport = channelSel;
    const showDelete = channelSel;
    const showClone = singleChannel && platform.checkTask('channel', 'doNewChannel');
    const showEdit = singleChannel;
    const showEnable = deployable && eff.some((c: any) => !isEnabled(c));
    const showDisable = deployable && eff.some((c: any) => isEnabled(c));
    const showMessages = singleChannel;

    const selectedGroup = groupsReady && lastGroupId ? groupedChannels().find(group => group.id === lastGroupId) : null;
    const realGroup = !!selectedGroup && selectedGroup.id !== DEFAULT_GROUP_ID;
    const currentGroup = selectedGroup ? (selectedGroup.group || selectedGroup) : null;
    const showAssign = channelSel && groupsReady;
    const showGroupEdit = realGroup;
    const showGroupExport = !!selectedGroup;
    const showGroupDelete = realGroup;

    /* ---- tree data + filter + counts for the <TreeTable> ---- */
    const hasFilter = !!filterText.trim();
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
    const treeMatches = hasFilter
        ? (n: any) => (n.kind === 'group' ? false : matchesFilter(n.channel))
        : undefined;
    // Collapsed groups, keyed by the channel-tree rowKey ('grp:<id>').
    const collapsedKeys = new Set([...collapsedGroups].map((id: any) => 'grp:' + id));

    // Counts bar: groups shown (Group view only, as in Swing) / channels shown /
    // enabled — after the filter, and dropping empty groups only while
    // filtering, matching the legacy.
    const shownGroups = grouped
        .map((g: any) => ({ group: g, channels: g.channels.filter((c: any) => !hasFilter || matchesFilter(c)) }))
        .filter((g: any) => g.channels.length > 0 || !hasFilter);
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
                        <TaskButton label="Refresh" icon="refresh" task="doRefreshChannels" onClick={() => refresh()} />
                        <TaskButton label="Redeploy All" icon="deploy" task="doRedeployAll" onClick={redeployAllTask} />
                        {showDeploy && <TaskButton label="Deploy Channel" icon="deploy" task="doDeployChannel" onClick={() => deployTask(channelActionTargets())} />}
                        <TaskButton label="New Channel" icon="plus" primary task="doNewChannel" onClick={newTask} />
                        <TaskButton label="Import Channel" icon="import" task="doImportChannel" onClick={importTask} />
                        {showExport && <TaskButton label="Export Channel" icon="export" task="doExportChannel" onClick={() => exportTask(selectedChannels())} />}
                        {showDelete && <TaskButton label="Delete Channel" icon="trash" danger task="doDeleteChannel" onClick={() => deleteTask(selectedChannels())} />}
                        {showClone && <TaskButton label="Clone Channel" icon="copy" task="doCloneChannel" onClick={() => cloneTask(selectedChannels())} />}
                        {showEdit && <TaskButton label="Edit Channel" icon="edit" task="doEditChannel" onClick={() => { const c = requireSingle(selectedChannels()); if (c) router.navigate(`/channels/${c.id}/edit`); }} />}
                        {showEnable && <TaskButton label="Enable Channel" icon="check" task="doEnableChannel" onClick={() => setEnabledTask(true, channelActionTargets())} />}
                        {showDisable && <TaskButton label="Disable Channel" icon="x" task="doDisableChannel" onClick={() => setEnabledTask(false, channelActionTargets())} />}
                        {showMessages && <TaskButton label="View Messages" icon="messages" task="doViewMessages" onClick={() => messagesTask(selectedChannels())} />}
                        {singleChannel && actionsReady && (() => {
                            const c = eff[0];
                            const ctx = { platform, channel: c, selectedIds: new Set(selected) };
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
                        {showAssign && <TaskButton label="Assign To Group" icon="folder" task="doAssignChannelToGroup" onClick={() => moveToGroupTask(selectedChannels())} />}
                        <TaskButton label="New Group" icon="plus" task="doNewGroup" onClick={newGroupTask} />
                        {showGroupEdit && <TaskButton label="Edit Group Details" icon="edit" task="doEditGroupDetails" onClick={() => editGroupTask(currentGroup)} />}
                        <TaskButton label="Import Group" icon="import" task="doImportGroup" onClick={importGroupTask} />
                        <TaskButton label="Export All Groups" icon="export" task="doExportAllGroups" disabled={!groupsReady} onClick={exportGroupsTask} />
                        {showGroupExport && <TaskButton label="Export Group" icon="export" task="doExportGroup" onClick={() => exportGroupTask(currentGroup)} />}
                        {showGroupDelete && <TaskButton label="Delete Group" icon="trash" danger task="doDeleteGroup" onClick={() => deleteGroupTask(currentGroup)} />}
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
                <div data-region="results" className="oie-tablecard flex-1 min-h-0 grid grid-rows-[minmax(0,1fr)] px-[13px] pt-3 pb-3" onClick={onEmptyClick}>
                    <TreeTable
                        data={treeData}
                        columns={treeColumns()}
                        getChildren={(n: any) => (n.kind === 'group' ? n.children : null)}
                        rowKey={(n: any) => (n.kind === 'group' ? 'grp:' + n.id : 'ch:' + n.channel.id)}
                        rowClassName={(n: any) => (n.kind === 'group' ? 'group-row' : '')}
                        selectedKeys={!actionsReady ? new Set() : channelSel
                            ? new Set([...selected].map((id: any) => 'ch:' + id))
                            : (groupsReady && lastGroupId ? new Set(['grp:' + lastGroupId]) : new Set())}
                        rangeId={(n: any) => n.kind === 'channel' ? n.channel.id : null}
                        onSelect={onRowSelect}
                        onActivate={onRowActivate}
                        onRowContextMenu={onRowMenu}
                        onEmptyContextMenu={onEmptyMenu}
                        matches={treeMatches}
                        collapsedKeys={collapsedKeys}
                        onToggleCollapse={(key: any) => toggleGroupCollapse(key.replace(/^grp:/, ''))}
                        rowDraggable={(n: any) => groupsReady && groupView && n.kind === 'channel'}
                        onRowDrop={onRowDrop}
                        columnManager={columns}
                        onColumnVisibilityChange={() => { setVisibleStorage(shownSettings()); if (filterText.trim()) setFilterEdited(true); }}
                        scrollKey="channels"
                        scrollReady={hasChannels}
                        columnWidths={CHANNEL_COL_WIDTHS}
                        pinnedKeys={['status', 'name']}
                        emptyText={refreshing && !hasChannels
                            ? <div className="loading-block"><div className="spinner" />Loading channels…</div>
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
                <div data-region="filter" className="filterbar panel overflow-visible mx-[13px] mb-3">
                    <label htmlFor="channels-filter">Filter:</label>
                    <input id="channels-filter" type="text" placeholder={visibleStorage.length ? 'Filter by tag, name or visible settings' : 'Enter channel tag or name'} value={filterText}
                        onChange={(e: any) => { setFilterEdited(true); setFilterText(e.target.value); }} />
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
