import { splitter } from '../../core/resize.js';
import { describeTargets } from '../action-targets.js';
/*
 * Messages — message browser, fully declarative React. The Swing-parity browser
 * is a hierarchical, sortable tree-table (source rows with expand twisties +
 * nested per-connector destination rows + a column-visibility menu), a resizable
 * bottom detail pane with content/error/mapping/attachment tabs, and a
 * lazily-counted pager.
 *
 * The results grid keeps its bespoke <table.msg-table> markup (pinned twisty
 * column with the expand-all header, "--" dash cells, unprocessed-row styling)
 * rendered from React state, with the resize/reorder/column-menu affordances
 * re-implemented in JSX against the same createColumnManager('messages') store
 * (order + widths) and the webadmin-msg-columns visibility store — nothing
 * about the persisted column state or the CSS contract changes.
 *
 * Search is an explicit command (Swing parity: nothing re-runs it implicitly),
 * so the search engine keeps its paging cursor in refs (offsetRef/limitRef/
 * lastParamsRef/totalRef) mutated by runSearch and mirrors the render-relevant
 * results into state. searchRef re-points to the current runSearch each render
 * so dialogs/menus (which outlive the render that opened them) always invoke a
 * fresh closure.
 *
 * The dialogs (Send Message, Advanced Search, Reprocessing Options, Export
 * Results) stay imperative modal() functions invoked from handlers — they are
 * self-contained and shared (openSendMessageDialog is called from the dashboard
 * and cards views). Attachment viewers render as <PluginSlot> children of the
 * React tree; the View Attachment modal mounts the same <AttachmentList> via
 * mountReact with its own teardown.
 *
 * webadmin:set-title fires 'Channel Messages - <name>' once the channel name
 * loads, dispatched inside requestAnimationFrame so it sticks past route:changed
 * (which otherwise resets the banner to the static route title).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Collapsible from '@radix-ui/react-collapsible';
import { h, toast, cornerToast, modal, confirmDialog, promptDialog, checkbox, select, fmtDate, fmtNumber, saveFile, pickFile, contextMenu, closeContextMenu } from '@oie/web-ui';
import api from '@oie/web-api';
import { messageStatusTag } from '@oie/web-api';
import { renderHighlighted, detectType, hl7Header } from '../../core/content-highlight.js';
import type { Hl7Descriptions } from '../../core/content-highlight.js';
import { formatSentProperties } from '../../core/sent-format.js';
import { mapNode, mappingEntries, messageIdString, sourceMessageReferences, parseResponse, toDisplayString } from '../../core/xstream.js';
import { routeUrl } from '../../core/deployment.js';
import { getPref, onPrefsChange, PREF_DEFAULTS, setPrefs } from '../../core/prefs.js';
import { serializeTemplate } from '../../core/serialize.js';
import type { SerializedTemplate } from '../../core/serialize.js';
import { parseMessageDocument } from '../../core/message-xml.js';
import { toXStreamXml } from '../../core/xstream-xml.js';
import { ApiError, type QueryParams } from '../../core/api.js';
import { destinationsOf } from '../../core/oie.js';
import type { OieObject, WireChannel, WireConnector } from '../../core/wire-types.js';
import { createZip } from '../../core/zip.js';
import { createCodeEditor, createColumnManager } from '@oie/web-ui';
import { platform } from '../../core/platform.js';
import type { AttachmentViewer, Platform } from '../../core/platform.js';
import { ViewTasks, mountReact } from '../mount.jsx';
import { PluginSlot } from '../plugin-slot.jsx';
import { ErrorBoundary } from '../error-boundary.jsx';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { RailPane, TaskButton, SegPill } from '../ui.jsx';
import { ActionMenuButton, Icon } from '../bridges.jsx';
import * as router from '../../core/router.js';
import { calendarRange, DateRangeFields, emptyDateRange } from '../date-time-field.jsx';
import { on, scopedKey } from '../../core/store.js';
import { captureEngineSession } from '../../core/engine-fetch.js';
import {
    COMPARE_STAGES, cancelPending, confirmCompare, describeRef, getAnchor, getPending,
    proposeCompare, refFromConnectorMessage, sameMessage, selectForCompare, stageLabel, storedContentTypes
} from '../../core/compare.js';
import { CompareChip } from '../compare-chip.jsx';
import { CompareOverlay } from '../compare-overlay.jsx';
import { openRemoveAllMessagesDialog } from '../remove-all-messages.js';
import { withEditorSave } from '../save-lock.js';
import { bindMessageDraftInput } from './message-draft-input.js';
import { MessageDraftText } from './message-draft-text.js';
import { messageImportDialog } from './message-import-dialog.js';
import { readMessageFiles } from '../../core/message-import-files.js';
import { usePaletteContext } from '../palette-context.js';
import { MessageContentTree } from '../message-content-tree.js';
import { focusRow, menuKey, movementIndex, recoverKey, rowKeyAllowed, rowPoint } from '../../core/row-navigation.js';
import { columnActions } from '../../core/columns.js';
import { actionList } from '../../core/action-list.js';
import type { MenuEntry } from '../../core/ui.js';
import { useShortcut } from '../shortcuts.js';
import { useListFocus } from '../list-state.js';
import { rememberOpener } from '../restore-focus.js';

/* Criteria-panel width below which the criteria fold into the Filters popover. */
const CRITERIA_INLINE_MIN = 760;


/* ---- XStream JSON normalization helpers -------------------------------------- */

// Render an XStream-encoded value the way Swing does (shared decoder).
const displayValue = (v: any) => toDisplayString(v);

/* XStream maps arrive as {entry:[{string:[k,v]}]} or {entry:[{string:k, <type>:v}]}
   (singleton entries as a bare object), or occasionally as a plain object. */
function mapEntries(map: any) {
    if (!map || typeof map !== 'object') return [];
    if (map.entry === undefined) {
        return Object.entries(map)
            .filter(([k]) => !k.startsWith('@'))
            .map(([k, v]) => [k, displayValue(v)]);
    }
    const out: any[] = [];
    for (const entry of api.asList(map.entry)) {
        if (!entry || typeof entry !== 'object') continue;
        if (Array.isArray(entry.string) && Object.keys(entry).length === 1) {
            out.push([displayValue(entry.string[0]), displayValue(entry.string[1])]);
            continue;
        }
        const values: any[] = [];
        for (const [k, v] of Object.entries(entry)) {
            if (k.startsWith('@')) continue;
            if (Array.isArray(v)) values.push(...v); else values.push(v);
        }
        if (values.length >= 2) out.push([displayValue(values[0]), displayValue(values[1])]);
        else if (values.length === 1) out.push([displayValue(values[0]), '']);
    }
    return out;
}

/* Map<String,String> of channel id → name from /channels/idsAndNames. */
function idNamePairs(map: any) {
    return mapEntries(map).map(([id, name]) => ({ id, name }));
}

/* Map<Integer,String> of metaDataId → connector name. */
function connectorEntries(map: any) {
    const out: any[] = [];
    const entries = map && typeof map === 'object' && map.entry !== undefined ? map.entry : map;
    for (const entry of api.asList(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        let id: any = null;
        let name: any = null;
        for (const [k, v] of Object.entries(entry)) {
            if (k.startsWith('@')) continue;
            if (typeof v === 'number') id = v;
            else if (typeof v === 'string' && /^-?\d+$/.test(v) && k !== 'string') id = Number(v);
            else if (typeof v === 'string') name = v;
        }
        if (id !== null) out.push({ metaDataId: id, name: name ?? String(id) });
    }
    out.sort((a: any, b: any) => a.metaDataId - b.metaDataId);
    return out;
}

/* Message.connectorMessages is a Map<Integer,ConnectorMessage>:
   {entry:[{int:0, connectorMessage:{...}}, ...]} — singleton as bare object.
   Preserve the engine's entry order, as Swing's MessageBrowserTableModel does.
   Search results follow the stored chain/order IDs; metadata IDs identify
   connectors but do not follow their order after destinations are rearranged. */
function connectorMessagesOf(message: any) {
    const entries = message?.connectorMessages?.entry ?? message?.connectorMessages;
    const out: any[] = [];
    for (const entry of api.asList(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        const cm = entry.connectorMessage ?? (entry.metaDataId !== undefined ? entry : null);
        if (cm && typeof cm === 'object') out.push(cm);
    }
    return out;
}

function connectorMessageOf(message: any, metaDataId: any) {
    return connectorMessagesOf(message).find(cm => Number(cm.metaDataId) === Number(metaDataId)) ?? null;
}

function sourceOf(message: any) {
    const cms = connectorMessagesOf(message);
    // No fallback to cms[0]: when a filter (e.g. status=SENT) returns only
    // destination connector messages, the message has no source row — the parent
    // row then renders blank source-derived columns (Swing parity) instead of
    // borrowing a destination's connector name / status / dates / metadata.
    return cms.find(cm => Number(cm.metaDataId) === 0) ?? null;
}

function contentOf(messageContent: any) {
    const c = messageContent?.content;
    if (c === null || c === undefined || c === '') return null;
    return typeof c === 'object' ? displayValue(c) : String(c);
}

function connectorHasError(cm: any) {
    return Number(cm?.errorCode) > 0
        || contentOf(cm?.processingErrorContent) !== null
        || contentOf(cm?.postProcessorErrorContent) !== null
        || contentOf(cm?.responseErrorContent) !== null;
}

function messageHasError(message: any) {
    return connectorMessagesOf(message).some(connectorHasError);
}

/* Status pill (JSX twin of the imperative h('span.tag…') helper). */
function StatusTag({ status }: any) {
    const color = messageStatusTag(status);
    return <span className={'tag' + (color ? ' ' + color : '')}>{status || ''}</span>;
}

function toCount(value: any) {
    if (value && typeof value === 'object') value = value.long ?? value.int ?? value.integer ?? 0;
    return Number(value) || 0;
}

/* Content searches are separate repeatable query params per content type
   (MessageServletInterface GET /channels/{id}/messages: rawContentSearch,
   transformedContentSearch, ... responseErrorContentSearch). */
const CONTENT_SEARCH_TYPES = [
    { value: 'rawContentSearch', label: 'Raw' },
    { value: 'processedRawContentSearch', label: 'Processed Raw' },
    { value: 'transformedContentSearch', label: 'Transformed' },
    { value: 'encodedContentSearch', label: 'Encoded' },
    { value: 'sentContentSearch', label: 'Sent' },
    { value: 'responseContentSearch', label: 'Response' },
    { value: 'responseTransformedContentSearch', label: 'Response Transformed' },
    { value: 'processedResponseContentSearch', label: 'Processed Response' },
    { value: 'connectorMapContentSearch', label: 'Connector Map' },
    { value: 'channelMapContentSearch', label: 'Channel Map' },
    { value: 'sourceMapContentSearch', label: 'Source Map' },
    { value: 'responseMapContentSearch', label: 'Response Map' },
    { value: 'processingErrorContentSearch', label: 'Processing Error' },
    { value: 'postprocessorErrorContentSearch', label: 'Postprocessor Error' },
    { value: 'responseErrorContentSearch', label: 'Response Error' }
];

/* metaDataSearch / metaDataCaseInsensitiveSearch param format is
   "COLUMN_NAME <operator> value" (space-separated), parsed by
   MetaDataSearchParamConverterProvider.MetaDataSearch.valueOf. */
const META_SEARCH_OPERATORS = [
    '=', '!=', '<', '<=', '>', '>=', 'CONTAINS', 'DOES NOT CONTAIN',
    'STARTS WITH', 'DOES NOT START WITH', 'ENDS WITH', 'DOES NOT END WITH'
];

type MetaSearchKey = { column: string; operator: string; ignoreCase: boolean };
type MetaSearchRow = MetaSearchKey & { value: string; remembered: boolean };

/* Advanced search criteria defaults (cleared by the dialog's Reset button). */
function defaultAdvancedCriteria() {
    return {
        minMessageId: '', maxMessageId: '',
        minOriginalId: '', maxOriginalId: '',
        minImportId: '', maxImportId: '',
        serverId: '',
        minSendAttempts: '', maxSendAttempts: '',
        error: false, attachment: false,
        includedMetaDataIds: null,  // null = no inclusion filter; [] = no connectors
        excludedMetaDataIds: null,  // set instead when "Deleted Connectors" stays included
        contentSearches: [],   // [{type, text}]
        metaDataSearches: [],   // [{column, operator, value, ignoreCase}]
        // Keep blank templates in the dialog draft, separate from active filters.
        // null restores saved keys; [] means the user explicitly deleted all rows.
        metaDataSearchRows: null as MetaSearchRow[] | null
    };
}

/* Last-used Custom Metadata search rows, remembered per channel (and, through
   scopedKey, per server + user) so the Advanced dialog can pre-populate them.
   Only the column, operator and ignore-case flag are stored — never the search
   value, which may be PHI. The default channel search is unaffected. */
const META_SEARCH_KEYS_PREFIX = 'oie-meta-search-keys:';

function loadMetaSearchKeys(channelId: string): MetaSearchKey[] {
    try {
        const saved = JSON.parse(localStorage.getItem(scopedKey(META_SEARCH_KEYS_PREFIX + channelId)) || '[]');
        return Array.isArray(saved)
            ? saved.filter((k: any) => k && typeof k.column === 'string' && META_SEARCH_OPERATORS.includes(k.operator))
                .map((k: any) => ({ column: k.column, operator: k.operator, ignoreCase: !!k.ignoreCase }))
            : [];
    } catch { return []; }
}

function saveMetaSearchKeys(channelId: string, keys: MetaSearchKey[]) {
    const key = scopedKey(META_SEARCH_KEYS_PREFIX + channelId);
    try {
        if (keys.length) localStorage.setItem(key, JSON.stringify(keys.map(k => ({ column: k.column, operator: k.operator, ignoreCase: !!k.ignoreCase }))));
        else localStorage.removeItem(key);
    } catch { /* private mode */ }
}

function advIsActive(adv: any) {
    const ranges = ['minMessageId', 'maxMessageId', 'minOriginalId', 'maxOriginalId',
        'minImportId', 'maxImportId', 'minSendAttempts', 'maxSendAttempts'];
    return !!(adv.includedMetaDataIds || adv.excludedMetaDataIds || adv.error
        || adv.attachment || adv.contentSearches.length || adv.metaDataSearches.length
        || adv.serverId.trim() || ranges.some(k => String(adv[k]).trim() !== ''));
}


/* Pick a file and return its bytes base64-encoded (data: URL prefix stripped),
   chunked into 76-char lines like the Swing client's Base64.encodeBase64Chunked. */
function pickBinaryFile() {
    return new Promise(resolve => {
        const input = h('input', { type: 'file', class: 'hidden' });
        input.addEventListener('change', () => {
            const file = (input as any).files[0];
            input.remove();
            if (!file) return resolve(null);
            const reader = new FileReader();
            reader.onload = () => {
                const b64 = String(reader.result).replace(/^data:[^,]*,/, '');
                resolve({ name: file.name, content: b64.replace(/(.{76})/g, '$1\r\n').replace(/\r\n$/, '') });
            };
            reader.readAsDataURL(file);
        });
        document.body.appendChild(input);
        input.click();
    });
}

async function loadDeployedConnectors(channelId: string) {
    const xml = await api.getXml(`/channels/${encodeURIComponent(channelId)}/status`);
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const status = doc.documentElement;
    const hasText = (element: Element) => Array.from(element.childNodes)
        .some(node => (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) && !!node.textContent?.trim());
    const field = (parent: Element, name: string) => {
        const matches = Array.from(parent.children).filter(child => child.tagName === name);
        if (matches.length !== 1) throw new Error('The engine returned invalid destination information.');
        return matches[0];
    };
    const text = (parent: Element, name: string) => {
        const element = field(parent, name);
        if (element.children.length) throw new Error('The engine returned invalid destination information.');
        return element.textContent ?? '';
    };
    if (doc.querySelector('parsererror') || doc.doctype || status.tagName !== 'dashboardStatus' || hasText(status)
        || text(status, 'channelId') !== channelId || text(status, 'statusType') !== 'CHANNEL') {
        throw new Error('The engine returned no channel status information.');
    }
    const children = field(status, 'childStatuses');
    if (hasText(children)) throw new Error('The engine returned invalid destination information.');
    const ids = new Set<number>();
    return Array.from(children.children).map(child => {
        if (child.tagName !== 'dashboardStatus' || hasText(child) || text(child, 'channelId') !== channelId) {
            throw new Error('The engine returned invalid destination information.');
        }
        const id = text(child, 'metaDataId');
        const metaDataId = Number(id);
        if (!/^\d+$/.test(id) || !Number.isSafeInteger(metaDataId) || ids.has(metaDataId)
            || text(child, 'statusType') !== (metaDataId === 0 ? 'SOURCE_CONNECTOR' : 'DESTINATION_CONNECTOR')) {
            throw new Error('The engine returned invalid destination information.');
        }
        ids.add(metaDataId);
        return { metaDataId, name: text(child, 'name') };
    });
}

// Operators without dashboard access may still read a channel summary. Its
// definition and deployment revision come from the same engine response.
async function matchingDeploymentDestinations(channelId: string) {
    const entry = { string: channelId, channelHeader: { revision: -1, codeTemplatesChanged: false } };
    const xml = await api.post('/channels/_getSummary', toXStreamXml('map', { entry }, 'channel header'), {
        params: { ignoreNewChannels: true }, contentType: 'application/xml', accept: 'application/xml', raw: true
    });
    const summary = parseMessageDocument(xml).querySelector('list > channelSummary');
    const status = summary?.querySelector(':scope > channelStatus');
    const channel = status?.querySelector(':scope > channel');
    const destinations = channel?.querySelector(':scope > destinationConnectors');
    if (!destinations || summary?.querySelector(':scope > channelId')?.textContent !== channelId
        || channel?.querySelector(':scope > id')?.textContent !== channelId
        || !status?.querySelector(':scope > deployedDate')
        || status.querySelector(':scope > deployedRevisionDelta')?.textContent !== '0') return null;
    return Array.from(destinations.querySelectorAll(':scope > connector'))
        .filter(node => node.querySelector(':scope > enabled')?.textContent === 'true')
        .map(node => ({
            metaDataId: Number(node.querySelector(':scope > metaDataId')?.textContent),
            name: node.querySelector(':scope > name')?.textContent
        }));
}

async function permittedDeploymentDestinations(channelId: string) {
    try { return await matchingDeploymentDestinations(channelId); }
    catch (e) {
        if (e instanceof ApiError && e.status === 403) return null;
        throw e;
    }
}

/* Shared Send Message dialog (parity with the Swing EditMessageDialog) — pops
   over whichever view invokes it. onSent() runs after a successful submit
   (e.g. to refresh a results list). */
export async function openSendMessageDialog(platform: any, channelId: any, onSent: any) {
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); }
    catch { return; }
    return discoverSendMessage(platform, channelId, onSent, assertSession);
}

interface SendMessageDraft {
    raw: string;
    metaDataId: number;
    sourceMap: OieObject[];
    dataType?: string;
}

async function discoverSendMessage(platform: any, channelId: any, onSent: any, assertSession: () => void, draft?: SendMessageDraft,
    isSelected?: () => boolean): Promise<void> {
    let closed = false;
    const current = () => {
        if (closed) return false;
        try { assertSession(); return true; }
        catch { return false; }
    };
    const canOpen = () => current() && (!isSelected || isSelected());
    if (!canOpen()) return;
    let connectors: any[] = [];
    let restrictedRouting = false;
    let unverifiedDestination = false;
    try {
        // Swing's DashboardPanel.getDestinationConnectorNames uses deployed
        // statuses. Saved connector names can differ until the next deployment,
        // and discovering them also requires the unrelated View Messages task.
        // XML also preserves names such as "1e3" or "null" that XStream JSON
        // coerces to primitives. This is the same existing status endpoint.
        try {
            connectors = await loadDeployedConnectors(channelId);
        } catch (e) {
            if (!canOpen()) return;
            if (!draft || !(e instanceof ApiError) || e.status !== 403) throw e;
            restrictedRouting = true;
            if (draft.metaDataId > 0) {
                const deployed = await permittedDeploymentDestinations(channelId);
                unverifiedDestination = deployed === null;
                connectors = deployed ?? [];
            }
        }
        if (!canOpen()) return;
    } catch (e: any) {
        if (!canOpen()) return;
        // Retry owns the same draft even if a background refresh replaced its row.
        const retry = await new Promise<boolean>(resolve => {
            let requested = false;
            modal({
                title: 'Unable to Load Destinations',
                onClose: () => { closed = true; resolve(requested); },
                body: h('div', `No message has been sent. Retry destination discovery before processing. ${e.message || e}`),
                buttons: [{ label: 'Close' }, { label: 'Retry', primary: true,
                    onClick: () => { requested = current(); } }]
            });
        });
        if (retry) return discoverSendMessage(platform, channelId, onSent, assertSession, draft);
        return;
    }

    const kind = draft && detectType(draft.raw, draft.dataType);
    let payload = draft ? new MessageDraftText(draft.raw) : undefined;
    const editor = createCodeEditor({
        trackUndoVersion: true,
        onChange: (value, changes, inputType) => payload?.update(value, changes, editor.area?.selectionStart,
            editor.monaco?.getModel()?.getAlternativeVersionId(), inputType),
        value: payload?.initialText ?? '', language: kind === 'text' ? 'plaintext' : kind,
        literalInput: !!draft, minHeight: '340px', placeholder: 'Raw message payload…'
    });
    bindMessageDraftInput(editor, () => payload);
    // Initial textarea assignment leaves its caret at EOF. Set it before focus
    // and before the asynchronous Monaco upgrade hands off the selection.
    if (draft) editor.area?.setSelectionRange(0, 0);
    function loadPayload(content: string) {
        payload = new MessageDraftText(content);
        editor.setValue(payload.initialText);
    }

    /* ---- file open buttons -------------------------------------------------- */

    const fileButtons = h('div', { class: 'flex gap-2 mt-2' },
        h('button.btn', {
            onClick: async () => {
                if (!current()) return;
                try {
                    const file = await pickFile();
                    if (file && current()) loadPayload(file.content);
                } catch (e: any) { if (current()) toast(`Failed to open file: ${e.message || e}`, 'error'); }
            }
        }, 'Open Text File…'),
        h('button.btn', {
            onClick: async () => {
                if (!current()) return;
                const file = await pickBinaryFile();
                if (file && current()) loadPayload((file as any).content);
            },
            title: 'Open a binary file into the editor above. The file will be encoded and displayed as Base64.'
        }, 'Open Binary File…'),
        h('span.text-text-faint', { class: 'self-center' },
            'Binary files are Base64-encoded into the editor.'));

    /* ---- destinations table -------------------------------------------------- */

    const destRows = connectors.filter(c => c.metaDataId > 0).map(c => ({
        metaDataId: c.metaDataId,
        input: h('input', { type: 'checkbox', 'aria-label': `Include ${c.name}`, checked: !draft?.metaDataId || draft.metaDataId === c.metaDataId })
    }));
    const destTable = h('div.dt-wrap', { class: 'max-h-[126px] overflow-auto' },
        h('table.dt',
            h('thead', h('tr', h('th', 'Destination'), h('th', { class: 'w-[81px]' }, 'Included'))),
            h('tbody', destRows.map(d => {
                const c = connectors.find(x => x.metaDataId === d.metaDataId);
                return h('tr', { 'aria-label': c.name },
                    h('td', `${c.name}`),
                    h('td', { class: 'text-center' }, d.input));
            }))));

    /* ---- source map variables table ------------------------------------------ */

    const mapRows: any[] = [];          // [{key: input, value: input, tr}]
    let selectedMapRow: any = null;
    const mapTbody = h('tbody');

    const newMapButton = h('button.btn', { type: 'button', onClick: () => addMapRow(newMapKey()).key.focus() }, 'New');
    const deleteMapButton = h('button.btn.btn-sm', { type: 'button', disabled: true, onClick: () => {
        const i = mapRows.indexOf(selectedMapRow);
        if (i < 0) return;
        const restore = selectedMapRow.tr.contains(document.activeElement);
        selectedMapRow.tr.remove();
        mapRows.splice(i, 1);
        selectMapRow(mapRows[Math.min(i, mapRows.length - 1)] ?? null);
        if (restore) (selectedMapRow?.key ?? newMapButton).focus();
    } }, 'Delete') as HTMLButtonElement;
    const mapButtons = h('div', { class: 'flex gap-2 mt-1.5' }, newMapButton, deleteMapButton);

    // Keep Delete next in tab order after the selected variable's value.
    function selectMapRow(row: any) {
        if (row === selectedMapRow) return;
        selectedMapRow?.tr.classList.remove('selected');
        selectedMapRow = row;
        row?.tr.classList.add('selected');
        deleteMapButton.disabled = !row;
        deleteMapButton.setAttribute('aria-description', row ? `Delete source map variable ${mapRows.indexOf(row) + 1}` : 'No variable selected');
        (row?.action ?? mapButtons).appendChild(deleteMapButton);
    }

    function newMapKey() {
        let n = 1;
        while (mapRows.some(r => r.key.value === `key${n}`)) n++;
        return `key${n}`;
    }

    function addMapRow(key: string | null = '', value = '', original?: OieObject) {
        const row = {
            original, originalKey: key, originalValue: value,
            action: h('td'),
            key: key !== null && /[\r\n]/.test(key)
                ? h('textarea', { value: key, rows: 2, class: 'w-full' })
                : h('input', { type: 'text', value: key ?? '', placeholder: key === null ? 'Java null' : undefined, class: 'w-full' }),
            value: typeof original?.boolean === 'boolean'
                ? h('input', { type: 'checkbox', checked: original.boolean })
                : h('input', { type: 'text', value, class: 'w-full' })
        };
        row.key.setAttribute('aria-label', 'Source map variable');
        row.value.setAttribute('aria-label', 'Source map value');
        (row as any).tr = h('tr', { onMousedown: () => selectMapRow(row), onFocusin: () => selectMapRow(row) },
            h('td', row.key), h('td', row.value), row.action);
        mapRows.push(row);
        mapTbody.appendChild((row as any).tr);
        return row;
    }

    for (const entry of draft?.sourceMap ?? []) {
        const pair = mappingEntries({ entry })[0];
        if (!pair) continue;
        const [key, value] = pair;
        // Swing rebuilds destinationSet from the dialog and copies all other variables.
        if (key === 'destinationSet') continue;
        const nullKey = Object.keys(entry).find(tag => !tag.startsWith('@')) === 'null';
        addMapRow(nullKey ? null : key, value, entry);
    }

    const mapTable = h('div.dt-wrap', { class: 'max-h-[126px] overflow-auto' },
        h('table.dt',
            h('thead', h('tr', h('th', { class: 'w-[40%]' }, 'Variable'), h('th', 'Value'), h('th', { class: 'w-[81px]' }, 'Action'))),
            mapTbody));

    /* ---- dialog -------------------------------------------------------------- */

    let sending = false;
    let outcomeUnknown = false;
    let dismissDraft: (() => void) | undefined;
    const dismissed = draft && new Promise<void>(resolve => { dismissDraft = resolve; });
    const dialog = modal({
        title: 'Message',
        size: 'wide',
        onClose: () => { closed = true; dismissDraft?.(); editor.dispose && editor.dispose(); },
        body: h('div',
            editor.el,
            fileButtons,
            destRows.length ? h('div',
                h('div.mt-[13px]', draft?.metaDataId && !destRows.some(d => d.metaDataId === draft.metaDataId)
                    ? 'The original destination is no longer deployed. Choose destinations or process the source only.'
                    : 'Send to the following destination(s):'),
                h('div', { class: 'mt-1.5' }, destTable)) : unverifiedDestination
                    ? h('div.mt-[13px]', 'Individual destinations are unavailable. Processing will send to all deployed destinations.')
                    : restrictedRouting ? h('div.mt-[13px]', draft?.metaDataId ? 'Process source only.' : 'Send to all deployed destinations.') : null,
            h('div.mt-[13px]', 'Include the following source map variables:'),
            h('div', { class: 'mt-1.5' }, mapTable),
            mapButtons),
        buttons: [
            {
                label: 'Process Message', primary: true,
                onClick: async () => {
                    if (sending || !current()) return false;
                    const edited = editor.getValue();
                    const rawData = payload ? payload.raw(edited) : edited;
                    const selected = destRows.filter(d => (d.input as any).checked).map(d => d.metaDataId);
                    // Match Swing: all selected means all destinations deployed
                    // when processing starts, including any added while open.
                    const allDestinations = selected.length === destRows.length && !(restrictedRouting && draft?.metaDataId);
                    const metaDataIds = allDestinations || unverifiedDestination ? null : selected;
                    const namedRows = mapRows.flatMap(row => {
                        if (!row.original) {
                            const key = row.key.value.trim();
                            return key ? [{ row, key }] : [];
                        }
                        // Textareas display CR and CRLF as LF. Keep the stored spelling until renamed.
                        const key = row.key.value === (row.originalKey ?? '').replace(/\r\n?/g, '\n') ? row.originalKey : row.key.value;
                        return [{ row, key }];
                    });
                    if (new Set(namedRows.map(r => r.key)).size !== namedRows.length) {
                        toast('Source map variable names must be unique', 'warn');
                        return false;
                    }
                    const sourceMapEntries = namedRows.map(({ row: r, key }) => {
                        const keyTag = key === null ? 'null' : 'string';
                        let valueTag = 'string';
                        let value = r.value.value;
                        if (r.value.type === 'checkbox') {
                            valueTag = 'boolean';
                            value = r.value.checked;
                        } else if (r.original && value === r.originalValue.replace(/[\r\n]/g, '')) {
                            if (key === r.originalKey) return r.original;
                            // XStream groups a key and value of the same Java type under one tag.
                            const [first, second] = Object.keys(r.original).filter(tag => !tag.startsWith('@'));
                            valueTag = second ?? first;
                            value = second ? r.original[second] : r.original[first][1];
                        }
                        return keyTag === valueTag ? { [keyTag]: [key ?? '', value] }
                            : { [keyTag]: key ?? '', [valueTag]: value };
                    });
                    sending = true;
                    const submit = dialog.el.querySelector<HTMLButtonElement>('.modal-foot .btn-primary');
                    if (submit) { submit.disabled = true; submit.textContent = 'Processing…'; }
                    let attempted = false;
                    try {
                        if (outcomeUnknown && !await confirmDialog('Retry Message',
                            'The previous send could not be confirmed and may already be processing. Verify its outcome in the engine before retrying. Sending again may create a duplicate.',
                            { danger: true, okLabel: 'Resend Message' })) return false;
                        if (!current()) return false;
                        if (unverifiedDestination && !await confirmDialog('Send to All Destinations',
                            'The original destination could not be verified. Send this message to all deployed destinations?',
                            { okLabel: 'Send to All' })) return false;
                        if (restrictedRouting && metaDataIds?.length) {
                            const deployed = await matchingDeploymentDestinations(channelId);
                            if (!current()) return false;
                            if (!metaDataIds.every(id => deployed?.some(c => c.metaDataId === id))) {
                                toast('The selected destinations could not be verified. Reopen the message to refresh the destination list.', 'warn');
                                return false;
                            }
                        }
                        if (!current()) return false;
                        attempted = true;
                        await api.messages.processNew(channelId, rawData, metaDataIds, { entry: sourceMapEntries });
                        if (!current()) return false;
                        toast('Message sent for processing');
                        onSent && onSent();
                    } catch (e: any) {
                        if (!current()) return false;
                        if (attempted) outcomeUnknown = ![400, 401, 403, 404, 405, 415].includes(e.status);
                        toast(outcomeUnknown
                            ? `Send could not be confirmed: ${e.message}. Verify the engine result before retrying.`
                            : `Message was rejected: ${e.message}`, 'error');
                        return false;
                    } finally {
                        sending = false;
                        if (submit) { submit.disabled = false; submit.textContent = 'Process Message'; }
                    }
                }
            },
            { label: 'Close' }
        ]
    });
    setTimeout(() => { if (current()) editor.focus(); }, 30);
    return dismissed;
}

/* ---- results table (bespoke declarative tree-grid) -------------------------------- */

/* Custom metadata column values live in each connectorMessage.metaDataMap. */
function metaDataValue(m: any, name: any) {
    for (const cm of connectorMessagesOf(m)) {
        for (const [key, value] of mapEntries(cm.metaDataMap)) {
            if (String(key).toUpperCase() === String(name).toUpperCase() && value !== '') return value;
        }
    }
    return '';
}

const maxAttempts = (m: any) => Math.max(0, ...connectorMessagesOf(m).map(cm => Number(cm.sendAttempts) || 0));
const metaOfCm = (cm: any, name: any) => {
    for (const [k, v] of mapEntries(cm && cm.metaDataMap)) {
        if (String(k).toUpperCase() === String(name).toUpperCase() && v !== '') return v;
    }
    return '';
};
function errorLabel(cm: any) {
    const proc = contentOf(cm && cm.processingErrorContent) !== null;
    const resp = contentOf(cm && cm.responseErrorContent) !== null;
    const post = contentOf(cm && cm.postProcessorErrorContent) !== null;
    const n = (proc ? 1 : 0) + (resp ? 1 : 0) + (post ? 1 : 0);
    if (n > 1) return 'Multiple';
    if (proc) return 'Processing';
    if (resp) return 'Response';
    if (post) return 'Postprocessor';
    if (String(cm && cm.status) === 'ERROR') return 'Yes';
    return '';
}
// null (not an empty element) when there's no error, so the cell renders "--".
const errBadge = (label: any) => label ? <span className="text-err">{label}</span> : null;

/* Full built-in column set (mirrors the Swing MessageBrowser); `def` marks
   default-visible. parent() renders the source row, child() a destination.
   channelName is per-view state, so the set is built per render (memoized). */
function buildColumns(channelName: any, metaDataColumns: any) {
    const COLUMNS = [
        { key: 'id', label: 'Id', def: true, w: '90px', cls: 'num', sort: (m: any) => Number(m.messageId), parent: (m: any) => String(m.messageId), child: () => '' },
        { key: 'connector', label: 'Connector', def: true, sort: (m: any) => sourceOf(m)?.connectorName || '', parent: (m: any, s: any) => s ? (s.connectorName || 'Source') : '', child: (cm: any) => cm.connectorName || `Destination ${cm.metaDataId}` },
        { key: 'status', label: 'Status', def: true, w: '110px', sort: (m: any) => sourceOf(m)?.status || '', parent: (m: any, s: any) => s ? <StatusTag status={s.status} /> : '', child: (cm: any) => <StatusTag status={cm.status} /> },
        { key: 'origReceived', label: 'Orig. Received Date', cls: 'mono', sort: (m: any) => fmtDate(m.receivedDate), parent: (m: any) => fmtDate(m.receivedDate), child: () => '' },
        { key: 'received', label: 'Received Date', def: true, cls: 'mono', sort: (m: any) => fmtDate(sourceOf(m)?.receivedDate ?? m.receivedDate), parent: (m: any, s: any) => s ? fmtDate(s.receivedDate ?? m.receivedDate) : '', child: (cm: any) => fmtDate(cm.receivedDate) },
        { key: 'sendAttempts', label: 'Send Attempts', w: '100px', cls: 'num', sort: (m: any) => maxAttempts(m), parent: (m: any) => String(maxAttempts(m)), child: (cm: any) => String(Number(cm.sendAttempts) || 0) },
        { key: 'sendDate', label: 'Send Date', cls: 'mono', sort: (m: any) => fmtDate(sourceOf(m)?.sendDate), parent: (m: any, s: any) => s ? fmtDate(s.sendDate) : '', child: (cm: any) => fmtDate(cm.sendDate) },
        { key: 'responseDate', label: 'Response Date', def: true, cls: 'mono', sort: (m: any) => fmtDate(sourceOf(m)?.responseDate), parent: (m: any, s: any) => s ? fmtDate(s.responseDate) : '', child: (cm: any) => fmtDate(cm.responseDate) },
        { key: 'errors', label: 'Errors', def: true, w: '90px', sort: (m: any) => messageHasError(m) ? 0 : 1, parent: (m: any, s: any) => errBadge(errorLabel(s)), child: (cm: any) => errBadge(errorLabel(cm)) },
        { key: 'serverId', label: 'Server Id', cls: 'mono', sort: (m: any) => m.serverId || '', parent: (m: any) => m.serverId || '', child: (cm: any) => cm.serverId || '' },
        { key: 'origServerId', label: 'Original Server Id', cls: 'mono', sort: (m: any) => m.originalServerId || '', parent: (m: any) => m.originalServerId || '', child: () => '' },
        { key: 'originalId', label: 'Original Id', cls: 'num', sort: (m: any) => Number(m.originalId) || 0, parent: (m: any) => m.originalId != null ? String(m.originalId) : '', child: () => '' },
        { key: 'importId', label: 'Import Id', cls: 'num', sort: (m: any) => Number(m.importId) || 0, parent: (m: any) => m.importId != null ? String(m.importId) : '', child: () => '' },
        { key: 'importChannelId', label: 'Import Channel Id', cls: 'mono', sort: (m: any) => m.importChannelId || '', parent: (m: any) => m.importChannelId || '', child: () => '' },
        { key: 'channelName', label: 'Channel Name', sort: () => channelName, parent: () => channelName, child: () => '' }
    ];
    return [...COLUMNS, ...metaDataColumns.map((col: any) => ({
        key: `meta:${col.name}`, label: col.name, def: true,
        sort: (m: any) => metaDataValue(m, col.name),
        // Parent = the source connector message's metadata only (Swing parity):
        // blank when the source row isn't in the result, even if a destination
        // carries the value (that still shows on the destination's own row).
        parent: (m: any, s: any) => s ? metaOfCm(s, col.name) : '',
        child: (cm: any) => metaOfCm(cm, col.name)
    }))];
}

/* Default widths for the column manager (the `w`-carrying built-in columns). */
const MSG_COL_WIDTHS = { id: 90, status: 110, sendAttempts: 100, errors: 90 };

/* A null/empty model value renders as a centered, faint "--" (Swing parity):
   e.g. connector-derived columns on a source-less parent row, or message-level
   columns on a destination child row. String/JSX values pass through as-is. */
function Cell({ value, cls, indent }: any) {
    const empty = value === '' || value === null || value === undefined;
    const className = [empty ? 'cell-dash' : (cls || ''), indent ? 'indent' : '']
        .filter(Boolean).join(' ') || undefined;
    return <td className={className}>{empty ? '--' : value}</td>;
}

/*
 * The hierarchical results grid: source rows with expand twisties + nested
 * per-connector destination rows, a pinned expand-all twisty column, and the
 * resize / drag-to-reorder / auto-fit header affordances of decorateColumns
 * re-implemented in JSX against the same createColumnManager store — persisted
 * order and widths carry over unchanged.
 *
 * `cols` arrives visible-and-display-ordered from the view (which owns the
 * separate visibility store); `rows` arrives pre-sorted. All interaction flows
 * out through callbacks — the table renders pure state.
 */
type ResultRow = {
    key: string;
    message: any;
    metaDataId: number;
    connector: any;
    expanded?: boolean;
};

function visibleResults(rows: any[], expandedIds: Set<string>): ResultRow[] {
    const results: ResultRow[] = [];
    for (const message of rows) {
        const id = String(message.messageId);
        const destinations = connectorMessagesOf(message).filter(cm => Number(cm.metaDataId) > 0);
        const expanded = destinations.length ? expandedIds.has(id) : undefined;
        results.push({ key: `${id}:0`, message, metaDataId: 0, connector: sourceOf(message), expanded });
        if (expanded) for (const connector of destinations) {
            const metaDataId = Number(connector.metaDataId);
            results.push({ key: `${id}:${metaDataId}`, message, metaDataId, connector });
        }
    }
    return results;
}

function ResultsTable({
    focusScope,
    cols, mgr, rows, loading, emptyText, expandedIds, allExpanded, selKey, anchorKey,
    sortKey, sortDir, onSort, onToggleAll, onToggleRow, onSelect, onOpen, onRowMenu,
    onColumnMenu, onColumnsChange
}: any) {
    const tableRef = useRef<HTMLTableElement>(null);
    const colRefs = useRef<any>({});       // key -> <col> element (live resize)
    const emptyRef = useRef<HTMLDivElement>(null);
    const focused = useRef<HTMLElement | null>(null);
    const { initial, remember } = useListFocus(focusScope);
    const [focusKey, setFocusKey] = useState<string | null>(initial?.id ?? null);
    const returning = useRef(initial?.keyboard);
    const oldKeys = useRef<string[]>([]);
    const visible = useMemo(() => visibleResults(rows, expandedIds), [rows, expandedIds]);
    const keys = useMemo(() => visible.map(r => r.key), [visible]);
    const active = focusKey ?? selKey;
    const tabKey = recoverKey(keys, oldKeys.current, active, active ? `${active.split(':')[0]}:0` : null);

    useLayoutEffect(() => {
        const changed = oldKeys.current !== keys;
        oldKeys.current = keys;
        if (focusKey && tabKey && tabKey !== focusKey) setFocusKey(tabKey);
        const restore = returning.current && !loading;
        if (restore) returning.current = false;
        const current = document.activeElement;
        const row = tableRef.current?.querySelector<HTMLElement>('tbody tr[tabindex="0"]') ?? null;
        if (document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"]')) return;
        if ((restore && (current === document.body || current?.matches('main')))
            || (focused.current && changed && (current === document.body || current === row))) {
            if (row) focusRow(row);
            else emptyRef.current?.focus();
        }
    }, [keys, tabKey, focusKey, loading]);

    const leaveRow = (event: React.FocusEvent) => {
        const row = event.currentTarget;
        if (event.relatedTarget) focused.current = null;
        // Without a related target the row may be leaving the DOM. Give the
        // layout effect one commit to recover, then yield to other controls.
        else queueMicrotask(() => { if (focused.current === row && !row.contains(document.activeElement)) focused.current = null; });
    };

    function onRowKey(event: React.KeyboardEvent<HTMLTableSectionElement>) {
        if (event.defaultPrevented || !rowKeyAllowed(event.nativeEvent)) return;
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        const tr = target.closest('tr');
        if (!tr) return;
        if (target !== tr) {
            if (event.key === 'Escape') {
                event.preventDefault();
                focusRow(tr);
            }
            return;
        }
        const index = tr.sectionRowIndex;
        const row = visible[index];
        if (!row) return;
        if (menuKey(event.nativeEvent)) {
            event.preventDefault();
            onRowMenu(row.message, row.metaDataId, rowPoint(tr), true);
            return;
        }
        if (event.shiftKey) return;
        let next = movementIndex(event.key, index, visible.length, tr);
        if (event.key === 'ArrowLeft' && row.metaDataId > 0) {
            next = keys.indexOf(`${row.message.messageId}:0`);
        } else if (event.key === 'ArrowRight' && row.expanded) {
            next = index + 1;
        } else if ((event.key === 'ArrowLeft' && row.expanded) || (event.key === 'ArrowRight' && row.expanded === false)) {
            event.preventDefault();
            onToggleRow(String(row.message.messageId));
            return;
        } else if (event.key === 'F2') {
            event.preventDefault();
            tr.querySelector('button')?.focus();
            return;
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            // Double-click opens a Send dialog. Enter is always inspection.
            onSelect(row.message, row.metaDataId, 'keyboard', event.key === 'Enter');
            return;
        }
        if (next == null || !visible[next]) return;
        event.preventDefault();
        if (next === index) return;
        focusRow(event.currentTarget.rows[next]);
        onSelect(visible[next].message, visible[next].metaDataId, 'move');
    }

    const clickedKey = useRef<string | null>(null);
    function selectRow(event: React.MouseEvent, message: any, id: number) {
        if (event.detail >= 2) return;
        setFocusKey(`${message.messageId}:${id}`);
        clickedKey.current = event.detail === 1 ? `${message.messageId}:${id}` : null;
        onSelect(message, id);
    }
    useEffect(() => {
        const clicked = clickedKey.current;
        clickedKey.current = null;
        if (clicked === selKey) return;
        tableRef.current?.querySelector('tr.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }, [selKey]);

    const lastKey = cols.length ? cols[cols.length - 1].key : null;
    // Min width so the table scrolls (rather than crushing columns) when the fixed
    // widths exceed the viewport; the auto last column keeps an 80px floor.
    const actionWidth = 68; // Twisty, compare marker and row menu.
    const minWidth = actionWidth + cols.reduce((sum: any, c: any) => sum + (c.key === lastKey ? 80 : mgr.width(c.key)), 0);

    /* ---- resize drag (live width via the <col> ref; commit on mouseup) ---- */
    const startResize = (e: any, key: any) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const col = colRefs.current[key];
        const startW = col ? parseFloat(col.style.width) || mgr.width(key) : mgr.width(key);
        document.body.style.cursor = 'col-resize';
        const move = (ev: any) => { const w = Math.max(40, startW + (ev.clientX - startX)); if (col) col.style.width = w + 'px'; };
        const up = () => {
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', up);
            document.body.style.cursor = '';
            mgr.setWidth(key, col ? parseFloat(col.style.width) : startW);
            onColumnsChange();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
    };

    // Double-click the edge → auto-fit the column to its widest content
    // (decorateColumns parity; measures the rendered cells directly).
    const autoFit = (key: string, displayIndex: number) => {
        const table = tableRef.current;
        if (!table) return;
        const cellIndex = 1 + displayIndex;   // after the pinned twisty column
        const headTh = table.querySelectorAll('thead th')[cellIndex];
        let max = headTh ? headTh.scrollWidth : 0;
        for (const tr of table.querySelectorAll('tbody > tr')) {
            const c = tr.children[cellIndex];
            if (!c || (c as HTMLTableCellElement).colSpan > 1) continue;
            max = Math.max(max, c.scrollWidth);
        }
        mgr.setWidth(key, Math.max(40, max + 10));
        onColumnsChange();
    };

    /* ---- drag-to-reorder data columns (the twisty column stays pinned) ---- */
    const onColDrop = (e: any, toKey: any) => {
        e.preventDefault();
        e.currentTarget.classList.remove('col-drop');
        const from = e.dataTransfer.getData('text/plain');
        if (!from || from === toKey) return;
        const next = cols.map((c: any) => c.key).filter((k: any) => k !== from);
        next.splice(next.indexOf(toKey), 0, from);   // drop before the target column
        mgr.setOrder(next);
        onColumnsChange();
    };

    function showColumnMenu(point: { clientX: number; clientY: number }, key: string, index: number) {
        const actions = columnActions(mgr, cols.map((c: any) => c.key), key, [], onColumnsChange);
        if (key !== lastKey) actions.push({ label: 'Fit column to contents', onClick: () => autoFit(key, index) });
        onColumnMenu(point, actions);
    }

    const thead = (
        <thead>
            <tr>
                <th onContextMenu={e => { e.preventDefault(); onColumnMenu(e); }}>
                    <button type="button" className="msg-twisty" title={allExpanded ? 'Collapse all' : 'Expand all'}
                        aria-label={allExpanded ? 'Collapse all messages' : 'Expand all messages'}
                        disabled={!visible.some(row => row.expanded != null)}
                        onClick={onToggleAll}>{allExpanded ? '▾' : '▸'}</button>
                    <ActionMenuButton className="tree-column-actions" aria-label="Message columns"
                        onClick={e => onColumnMenu(rowPoint(e.currentTarget))} />
                </th>
                {cols.map((c: any, i: any) => (
                    <th key={c.key} data-col-key={c.key} draggable scope="col" tabIndex={0} aria-label={c.label}
                        aria-sort={sortKey === c.key ? (sortDir > 0 ? 'ascending' : 'descending') : 'none'}
                        onContextMenu={e => { e.preventDefault(); showColumnMenu(e, c.key, i); }}
                        onKeyDown={e => {
                            if (e.target !== e.currentTarget || e.defaultPrevented || !rowKeyAllowed(e.nativeEvent)) return;
                            if (menuKey(e.nativeEvent) || e.key === 'F2') {
                                e.preventDefault();
                                showColumnMenu(rowPoint(e.currentTarget), c.key, i);
                            } else if (!e.shiftKey && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault();
                                onSort(c.key);
                            }
                        }}
                        onClick={() => onSort(c.key)}
                        onDragStart={(e: any) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.key); e.currentTarget.classList.add('col-dragging'); }}
                        onDragEnd={(e: any) => e.currentTarget.classList.remove('col-dragging')}
                        onDragOver={(e: any) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; e.currentTarget.classList.add('col-drop'); }}
                        onDragLeave={(e: any) => e.currentTarget.classList.remove('col-drop')}
                        onDrop={(e: any) => onColDrop(e, c.key)}>
                        {c.label}{sortKey === c.key ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}
                        <ActionMenuButton className="tree-column-actions" tabIndex={-1} aria-label={`Column actions for ${c.label}`}
                            onClick={e => {
                                e.stopPropagation();
                                showColumnMenu(rowPoint(e.currentTarget), c.key, i);
                            }} />
                        {c.key !== lastKey
                            ? <div className="col-resize"
                                onClick={(e: any) => e.stopPropagation()}
                                onDragStart={(e: any) => { e.preventDefault(); e.stopPropagation(); }}
                                onDoubleClick={e => { e.preventDefault(); e.stopPropagation(); autoFit(c.key, i); }}
                                onMouseDown={(e: any) => startResize(e, c.key)} />
                            : null}
                    </th>
                ))}
            </tr>
        </thead>
    );

    const colgroup = (
        <colgroup>
            <col style={{ width: actionWidth }} />
            {cols.map((c: any) => (
                <col key={c.key}
                    ref={(el: any) => { colRefs.current[c.key] = el; }}
                    style={c.key === lastKey ? undefined : { width: mgr.width(c.key) + 'px' }} />
            ))}
        </colgroup>
    );

    if (!rows.length) {
        // Same scroll wrapper as the populated branch (flex-none: the header
        // strip keeps its natural height) so the fixed-layout header scrolls
        // horizontally instead of clipping inside the overflow-hidden card.
        return (
            <>
                <div className="dt-wrap flex-none overflow-x-auto">
                    <table className="msg-table dt-resizable" ref={tableRef}
                        style={{ tableLayout: 'fixed', width: '100%', minWidth: minWidth + 'px' }}>
                        {colgroup}{thead}
                    </table>
                </div>
                <div className="dt-empty" tabIndex={0} ref={emptyRef}
                    onFocus={e => { focused.current = e.currentTarget; }}
                    onBlur={leaveRow}>{loading ? 'Loading messages…' : emptyText}</div>
            </>
        );
    }

    return (
        <div className="dt-wrap flex-1 min-h-0 overflow-auto">
            <table className="msg-table dt-resizable" ref={tableRef} aria-label="Messages and connectors"
                style={{ tableLayout: 'fixed', width: '100%', minWidth: minWidth + 'px' }}>
                {colgroup}{thead}
                <tbody onKeyDown={onRowKey}>
                    {visible.map(({ key, message: m, metaDataId, connector, expanded }) => {
                        const child = metaDataId > 0;
                        const unprocessed = m.processed === false || m.processed === 'false';
                        const classes = [child && 'child', key === selKey && 'selected',
                            unprocessed && 'unprocessed', key === anchorKey && 'compare-anchor'].filter(Boolean).join(' ');
                        return (
                            <tr key={key} className={classes || undefined} data-row-key={key}
                                aria-selected={key === selKey} aria-expanded={expanded}
                                tabIndex={key === tabKey ? 0 : -1}
                                onFocus={e => {
                                    focused.current = e.currentTarget;
                                    setFocusKey(key);
                                    remember(key, e.target.matches(':focus-visible'));
                                }}
                                onBlur={leaveRow}
                                onClick={e => selectRow(e, m, metaDataId)}
                                onDoubleClick={() => onOpen(m, metaDataId)}
                                onContextMenu={e => { e.preventDefault(); setFocusKey(key); onRowMenu(m, metaDataId, e); }}>
                                <td className="relative">
                                    {!child && <span className="msg-twisty" aria-hidden="true"
                                        onDoubleClick={expanded == null ? undefined : e => e.stopPropagation()}
                                        onClick={expanded == null ? undefined : e => {
                                            e.stopPropagation();
                                            onToggleRow(String(m.messageId));
                                        }}>{expanded == null ? '' : expanded ? '▾' : '▸'}</span>}
                                    <ActionMenuButton className="tree-row-actions" tabIndex={-1}
                                        aria-label={`Actions for message ${m.messageId}, connector ${metaDataId}`}
                                        onDoubleClick={e => e.stopPropagation()}
                                        onClick={e => {
                                            e.stopPropagation();
                                            setFocusKey(key);
                                            onRowMenu(m, metaDataId, rowPoint(e.currentTarget), e.detail === 0);
                                        }} />
                                    {key === anchorKey && <span className="compare-mark" title="Selected for compare" aria-label="Selected for compare">⇄</span>}
                                </td>
                                {cols.map((c: any) => <Cell key={c.key} cls={c.cls} indent={child && c.key === 'connector'}
                                    value={child ? c.child(connector) : c.parent(m, connector)} />)}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

/* ---- detail pane ------------------------------------------------------------------ */

function copyText(text: any) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text == null ? '' : text)).then(
            () => toast('Copied to clipboard'),
            () => toast('Copy failed', 'warn'));
    } else { toast('Clipboard unavailable', 'warn'); }
}

function Loading({ text = 'Loading…' }: any) {
    return <div className="loading-block"><div className="spinner" />{text}</div>;
}

/* Do two compare references point at the same stage? The four fields below are
   what identifies one (the rest — names, data types — are decoration derived
   from them). Used to keep the active-stage state stable across the freshly
   built refs the detail tabs hand up on every render. */
function sameStageRef(a: any, b: any) {
    if (a === b) return true;
    if (!a || !b) return false;
    return String(a.channelId) === String(b.channelId)
        && String(a.messageId) === String(b.messageId)
        && Number(a.metaDataId ?? 0) === Number(b.metaDataId ?? 0)
        && a.contentType === b.contentType;
}

/* The Response (and destination Processed Response) stage stores a serialized
   Response object, not raw content. Like the Swing browser, we surface the
   status + statusMessage in a banner and show the inner <message> payload as
   the body — never the XML envelope itself. (parseResponse lives in
   core/xstream.js with the rest of the engine-value decoding.) */

interface StoredHl7Tree {
    serialized: SerializedTemplate | null;
    notice?: string;
    uncertainFraming?: boolean;
}
type SerializationRequest = Promise<StoredHl7Tree | null>;
type LoadSerialization = (previous?: SerializationRequest) => SerializationRequest;

function hl7StageProperties(connector: WireConnector | undefined, isSource: boolean, stage: string) {
    const transformer = connector?.transformer;
    const responseTransformer = connector?.responseTransformer;
    if (stage === 'response' && !isSource) return responseTransformer?.inboundProperties?.serializationProperties;

    // The Swing template tree passes the configured input properties straight
    // to the engine serializer. For emitted stages, use their output delimiter
    // and retain any literal line breaks inside fields.
    let outputProperties;
    if (stage === 'encoded' || stage === 'sent') {
        outputProperties = transformer?.outboundProperties?.deserializationProperties;
    } else if (stage === 'response') {
        outputProperties = transformer?.inboundProperties?.deserializationProperties;
    } else if (stage === 'processedResponse' && !isSource) {
        outputProperties = responseTransformer?.outboundProperties?.deserializationProperties;
    } else {
        return transformer?.inboundProperties?.serializationProperties;
    }
    if (!outputProperties || !Object.keys(outputProperties).length) return undefined;
    const { segmentDelimiter, useStrictParser } = outputProperties as {
        segmentDelimiter?: string; useStrictParser?: boolean | string;
    };
    // Strict output comes from HAPI's encoder, which writes CR regardless of
    // the outbound Segment Delimiter setting. Read it with the same parser.
    if (useStrictParser === true || useStrictParser === 'true') {
        return { segmentDelimiter: '\\r', useStrictParser: true, convertLineBreaks: false };
    }
    return { segmentDelimiter, convertLineBreaks: false };
}

function supportsDefaultHl7Framing(body: string) {
    const segments = body.trim().split(/\r\n|\r|\n/).filter(Boolean);
    const header = hl7Header(segments[0] ?? '');
    const separator = header?.fieldSeparator ?? '|';
    const encoding = header?.encodingCharacters ?? '^~\\&';
    return segments.every(segment => {
        const fields = segment.split(separator);
        if (!/^[A-Z][A-Z0-9]{2}$/.test(fields[0])) return false;
        const isHeader = /^(MSH|BHS|FHS)$/.test(fields[0]);
        if (isHeader && !hl7Header(segment)) return false;

        // Punctuation followed by a segment ID and a field separator can be a
        // custom segment boundary. The default parser would treat it as data.
        return !fields.slice(isHeader ? 2 : 1, -1).some(field => {
            const boundary = field.match(/([^\p{L}\p{N}\s])[A-Z][A-Z0-9]{2}$/u)?.[1];
            return boundary !== undefined && !encoding.includes(boundary);
        });
    });
}

async function serializeStoredHl7(body: string, channelId: string, connectorId: number, stage: string): SerializationRequest {
    try {
        const assertSession = captureEngineSession();
        let channel: WireChannel | null;
        try {
            channel = await api.channels.get(channelId);
        } catch (error) {
            // Message-view permission can be granted independently of channel-view permission.
            if (!(error instanceof ApiError) || (error.status !== 403 && error.status !== 404)) throw error;
            channel = null;
        }
        assertSession();
        const isSource = connectorId === 0;
        const connector = isSource ? channel?.sourceConnector
            : destinationsOf(channel).find(item => Number(item.metaDataId) === connectorId);
        const props = hl7StageProperties(connector, isSource, stage);
        const hasSettings = !!props && Object.keys(props).some(key => !key.startsWith('@'));
        if (!hasSettings && !supportsDefaultHl7Framing(body)) {
            return { serialized: null, uncertainFraming: true };
        }
        // Stored content has no parser settings snapshot. Use the engine's
        // parse of the original body and tell the operator which settings it used.
        const serialized = await serializeTemplate('HL7V2', props, body);
        assertSession();
        const notice = hasSettings
            ? 'Parsed with current channel settings. Historical messages may have used different settings.'
            : 'Parsed with engine defaults because the channel settings are unavailable.';
        return { serialized, notice };
    } catch {
        return null;
    }
}

interface ContentViewProps {
    content: string;
    dataType?: string | null;
    responseEnvelope?: boolean;
    popoutTitle?: string;
    fullScreen?: boolean;
    treeEligible?: boolean;
    channelId?: string;
    connectorId?: number;
    stage?: string;
    sharedSerialization?: LoadSerialization;
}

const CONTENT_VIEW_OPTIONS = [
    { value: 'text', label: 'Text' },
    { value: 'tree', label: 'Tree View' }
];

function storedTreeKind(dataType: string | null | undefined) {
    switch (dataType?.toUpperCase()) {
        case 'XML':
        case 'HL7V3':
            return 'xml';
        case 'JSON':
            return 'json';
        case 'HL7V2':
            return 'hl7v2';
        default:
            return null;
    }
}

/* Highlighted content viewer with optional pretty-printing and HL7v2 tooltips.
   renderHighlighted paints imperatively into the <pre> behind a ref. */
function ContentView({ content, dataType, responseEnvelope, popoutTitle, fullScreen, treeEligible = true,
    channelId = '', connectorId = 0, stage = '', sharedSerialization }: ContentViewProps) {
    // Response stages: unwrap the Response envelope — banner shows the status,
    // body shows only the inner message payload (often empty).
    const env = useMemo(() => responseEnvelope ? parseResponse(content) : null, [content, responseEnvelope]);
    const body = env ? (env.message || '') : content;
    const kind = detectType(body, dataType);
    const treeKind = storedTreeKind(dataType);
    const hasBody = body.trim() !== '' && (!responseEnvelope || env !== null);
    // Source responses are untyped and destination responses can be stored as RAW.
    const responseTooltip = stage === 'response' && (!dataType || dataType.toUpperCase() === 'RAW') && kind === 'hl7v2';
    const needsSerialization = hasBody && treeEligible && (treeKind === 'hl7v2' || responseTooltip);
    const [view, setView] = useState('text');
    const [visitedTree, setVisitedTree] = useState(false);
    const loadSerialization = useMemo<LoadSerialization>(() => {
        if (sharedSerialization) return sharedSerialization;
        let request: SerializationRequest | undefined;
        return previous => {
            // Replace only the request whose result the operator is retrying.
            if (!request || request === previous) {
                request = responseTooltip
                    ? serializeTemplate('HL7V2', {}, body).then(serialized => ({ serialized }))
                    : serializeStoredHl7(body, channelId, connectorId, stage);
            }
            return request;
        };
    }, [body, channelId, connectorId, stage, responseTooltip, sharedSerialization]);
    const [serialization, setSerialization] = useState<{
        load: LoadSerialization;
        request: SerializationRequest;
        result: StoredHl7Tree | null;
    }>();
    const [retry, setRetry] = useState<SerializationRequest>();
    const result = serialization?.load === loadSerialization && serialization.request !== retry
        ? serialization.result : undefined;
    const serialized = result === undefined ? undefined : result?.serialized ?? null;
    const allowTree = fullScreen && treeEligible && treeKind !== null && hasBody && !result?.uncertainFraming;
    const showTree = allowTree && view === 'tree';

    // Pretty-print known structured types (XML/JSON) by default — gated on the
    // "Format text in message browser" user preference (Administrator settings).
    const [formatted, setFormatted] = useState(
        () => (kind === 'xml' || kind === 'json') && getPref('formatMessages') !== false);
    const descriptions = serialized?.meta?.descriptions as Hl7Descriptions | undefined;
    const preRef = useRef<HTMLPreElement>(null);

    useEffect(() => {
        if (preRef.current) renderHighlighted(preRef.current, body, { dataType, format: formatted, descriptions });
    }, [body, dataType, formatted, descriptions]);

    // The same HL7 serialization supplies tooltips and the tree in the popout.
    useEffect(() => {
        if (!needsSerialization) return;
        let stale = false;
        const request = loadSerialization(retry);
        request.then(result => {
            if (!stale) setSerialization({ load: loadSerialization, request, result });
        });
        return () => { stale = true; };
    }, [needsSerialization, loadSerialization, retry]);

    return (
        <div className="flex flex-col min-h-0 h-full">
            <div className={'content-toolbar' + (allowTree ? ' content-toolbar-with-tree' : '')}>
                {allowTree && <SegPill options={CONTENT_VIEW_OPTIONS} value={view} label="Message view"
                    onChange={(value: string) => {
                        setView(value);
                        if (value === 'tree') setVisitedTree(true);
                    }} />}
                {!showTree && (kind === 'xml' || kind === 'json') && (
                    <label className="check">
                        <input type="checkbox" checked={formatted} onChange={(e: any) => setFormatted(e.target.checked)} />
                        Format
                    </label>
                )}
                <span className="flex-1" />
                {popoutTitle && (
                    <button className="btn btn-sm" title="Open full screen"
                        onClick={() => openContentPopout(popoutTitle, {
                            content, dataType, responseEnvelope, treeEligible, channelId, connectorId, stage,
                            sharedSerialization: loadSerialization
                        })}>
                        <Icon name="popout" />Full Screen
                    </button>
                )}
                <button className="btn btn-sm" onClick={() => copyText(body)}><Icon name="copy" />Copy</button>
            </div>
            {fullScreen && result?.uncertainFraming && (
                <div className="content-banner" role="status">Tree View is unavailable because the HL7v2 segment boundaries are unclear.</div>
            )}
            {env && (
                <div className="content-banner">
                    <StatusTag status={env.status} />
                    {env.statusMessage ? <span className="text-text-faint">{env.statusMessage}</span> : null}
                </div>
            )}
            {/* flex:1 so the box always fills the pane — a stable text area even
                when the body is empty (e.g. a Response with no payload). */}
            <pre className="content-pre flex-1 min-h-[108px] max-h-none m-2.5" tabIndex={0} ref={preRef}
                role="region" aria-label="Message content" hidden={showTree} />
            {allowTree && visitedTree &&
                <MessageContentTree kind={treeKind} body={body} serialized={serialized} hidden={!showTree}
                    notice={result?.notice}
                    onRetry={() => setRetry(serialization?.request)} />}
        </div>
    );
}

/* Full Screen opens one content stage. The modal owns the React root and tears
   it down on close, as with View Attachment. */
function openContentPopout(title: string, props: ContentViewProps) {
    const host = h('div', { class: 'flex-1 min-h-0 flex flex-col' });
    const teardown = mountReact(host, <ContentView {...props} fullScreen />);
    modal({
        title, size: 'fit', body: host,
        buttons: [{ label: 'Close', primary: true }],
        onClose: () => { try { teardown(); } catch { /* ignore */ } }
    });
}

/* Classic mappings table: Scope | Variable | Value rows aggregated across the
   connector message's maps. The header is a sortable, sticky banner — it
   stays put (table.dt th is position:sticky) while the rows scroll in the tab
   body, and clicking a column sorts by it (toggling asc/desc). */
const MAPPING_COLS = [
    { key: 'scope', label: 'Scope' }, { key: 'variable', label: 'Variable' }, { key: 'value', label: 'Value' }];

function messagePath(channelId: string, messageId: string) {
    return `/messages/${encodeURIComponent(channelId)}?messageId=${encodeURIComponent(messageId)}`;
}

function SourceLink({ reference, channelId, messageId, children }: any) {
    const path = messagePath(reference.channelId, reference.messageId);
    return (
        <a href={routeUrl(path)} className="msg-trail-link"
            title={`Open message ${reference.messageId} in channel ${reference.channelId}`}
            onAuxClick={e => {
                try { captureEngineSession()(); } catch { e.preventDefault(); }
            }}
            onClick={e => {
                try { captureEngineSession()(); } catch { e.preventDefault(); return; }
                if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                // Back returns to this message, even if it was selected from a broad search.
                const originId = messageIdString(messageId);
                if (originId) history.replaceState(history.state, '', routeUrl(messagePath(channelId, originId)));
                router.navigate(path);
            }}>{children}</a>
    );
}

/* Oldest first. A single hop sets only sourceChannelId; longer chains also set
   the lists, whose last entry is that same parent. */
function sourceChain(message: any, cm: any) {
    for (const candidate of [cm, sourceOf(message), ...connectorMessagesOf(message)]) {
        const { parent, ancestors } = sourceMessageReferences(candidate?.sourceMapContent);
        if (!parent && !ancestors.length) continue;
        const last = ancestors[ancestors.length - 1];
        const parentIsLast = parent && last && last.channelId === parent.channelId && last.messageId === parent.messageId;
        return parent && !parentIsLast ? [...ancestors, parent] : ancestors;
    }
    return [];
}

function SourceTrail({ chain, message, channelId, channelNames }: any) {
    const canOpen = platform.checkTask('view', 'doShowMessages');
    const name = (id: string) => channelNames?.get(id) || id.slice(0, 8);
    const navRef = useRef<HTMLElement>(null);
    const key = `${message.messageId}|${chain.map((r: any) => `${r.channelId}:${r.messageId}`).join(',')}`;
    useLayoutEffect(() => {
        const el = navRef.current;
        if (el) el.scrollLeft = el.scrollWidth;
    }, [key, channelNames]);
    return (
        <nav ref={navRef} className="msg-trail" aria-label="Message source trail">
            {chain.map((ref: any, index: number) => {
                const label = <>{name(ref.channelId)} <span className="msg-trail-id">{`#${ref.messageId}`}</span></>;
                return <span key={index}>
                    {canOpen ? <SourceLink reference={ref} channelId={channelId} messageId={message.messageId}>{label}</SourceLink>
                        : <span title={ref.channelId}>{label}</span>}
                    <span className="msg-trail-sep" aria-hidden="true">›</span>
                </span>;
            })}
            <span aria-current="step" className="msg-trail-current" title={`Current message ${message.messageId} in channel ${channelId}`}>{name(channelId)} <span className="msg-trail-id">{`#${message.messageId}`}</span></span>
        </nav>
    );
}

function MappingsTable({ cm }: any) {
    // Scope, deserialized map content. Matches the Swing browser exactly:
    // Source / Connector / Channel / Response only — no Custom Metadata.
    const rows = useMemo(() => {
        const groups = [
            ['Source', cm.sourceMapContent],
            ['Connector', cm.connectorMapContent],
            ['Channel', cm.channelMapContent],
            ['Response', cm.responseMapContent]
        ];
        const out: any[] = [];
        for (const [scope, mc] of groups) {
            for (const [variable, value] of mappingEntries(mc)) {
                out.push({ scope, variable: String(variable), value: String(value ?? '') });
            }
        }
        return out;
    }, [cm]);

    // null sort key = original Source→Response order.
    const [sort, setSort] = useState<any>({ key: null, dir: 1 });
    const [focused, setFocused] = useState<typeof rows[number] | null>(null);
    const sortBy = (key: string) => setSort((s: any) => s.key === key ? { key, dir: -s.dir } : { key, dir: 1 });

    if (!rows.length) {
        return <div className="p-3.5"><div className="text-text-faint">There are no mappings present.</div></div>;
    }

    const view = sort.key
        ? [...rows].sort((a: any, b: any) => String(a[sort.key]).localeCompare(String(b[sort.key]), undefined, { numeric: true }) * sort.dir)
        : rows;

    // No inner overflow wrapper: the table scrolls in the tab body
    // (flex-1 min-h-0 overflow-auto), so the sticky header sticks to the pane
    // top and reads as a static banner instead of scrolling away with a nested
    // scroll container.
    return (
        <table className="dt">
            <thead>
                <tr>
                    {MAPPING_COLS.map(col => (
                        <th key={col.key} className="sortable" tabIndex={0}
                            aria-sort={sort.key === col.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}
                            onKeyDown={e => {
                                if (!rowKeyAllowed(e.nativeEvent) || e.shiftKey || !['Enter', ' '].includes(e.key)) return;
                                e.preventDefault();
                                sortBy(col.key);
                            }}
                            onClick={() => sortBy(col.key)}>
                            {col.label}
                            {sort.key === col.key ? <span className="sort-arrow">{sort.dir > 0 ? '▲' : '▼'}</span> : null}
                        </th>
                    ))}
                </tr>
            </thead>
            <tbody onKeyDown={e => {
                const row = e.target;
                if (!(row instanceof HTMLTableRowElement) || !rowKeyAllowed(e.nativeEvent) || e.shiftKey) return;
                const index = row.sectionRowIndex;
                const next = movementIndex(e.key, index, view.length, row);
                if (next !== null) {
                    e.preventDefault();
                    focusRow(e.currentTarget.rows[next]);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    openMappingValue(view[index].value);
                }
            }}>
                {view.map((r: any) => (
                    <tr key={`${r.scope}:${r.variable}`} className="cursor-pointer" title="Enter or double-click for the full value"
                        tabIndex={r === (focused ?? view[0]) ? 0 : -1} onFocus={() => setFocused(r)}
                        onDoubleClick={() => openMappingValue(r.value)}>
                        <td className="w-[108px]">{r.scope}</td>
                        <td className="mono w-[30%]">{r.variable}</td>
                        <td className="mono whitespace-pre-wrap break-all">{r.value}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

/* Plain-text popout (mapping values, error blocks): the same content-sized
   modal as the stage popout, with Copy — for text that needs no highlighting
   or Format toggle. */
function openTextPopout(title: any, text: any, display = text) {
    modal({
        title,
        size: 'fit',
        body: h('pre', { class: 'content-pre flex-1 min-h-[108px] max-h-none m-2.5', tabindex: '0', role: 'region', 'aria-label': title }, display),
        buttons: [
            { label: 'Copy', onClick: () => { copyText(text); return false; } },
            { label: 'Close', primary: true }
        ]
    });
}

/* Double-clicking a mappings row opens just that value, read-only — the Swing
   ViewContentDialog ("Mapping Value"), which also renders tabs as newlines.
   Copy takes the value itself — the tab→newline swap is display-only. */
function openMappingValue(value: any) {
    const text = String(value ?? '');
    openTextPopout('Mapping Value', text, text.replace(/\t/g, '\n'));
}

/* ---- attachments ------------------------------------------------------------------ */

function isTextualAttachment(type: any) {
    return /^text\/|json|xml|x-www-form-urlencoded/i.test(String(type || ''));
}

function attachmentExtension(type: any) {
    const subtype = String(type || '').split(';')[0].split('/')[1] || '';
    if (subtype === 'plain') return '.txt';
    const cleaned = subtype.replace(/[^\w]+/g, '').slice(0, 8);
    return cleaned ? `.${cleaned}` : '.bin';
}

async function exportAttachment(channelId: any, message: any, attachment: any, session?: () => void) {
    let assertSession: () => void;
    try { assertSession = session || captureEngineSession(); assertSession(); }
    catch { return; }
    const listType = displayValue(attachment.type) || 'application/octet-stream';
    let contentLoaded = false;
    try {
        await saveFile(`attachment-${displayValue(attachment.id)}${attachmentExtension(listType)}`, listType, async () => {
            const full = await api.messages.attachment(channelId, message.messageId, attachment.id);
            assertSession();
            const type = displayValue(full?.type ?? attachment.type) || 'application/octet-stream';
            let content: any = full?.content ?? full;
            if (typeof content !== 'string') content = displayValue(content);
            contentLoaded = true;
            try {
                // Attachment content arrives Base64-encoded; decode to bytes,
                // then to text for textual types or a binary blob otherwise.
                const binary = atob((content as any).replace(/\s+/g, ''));
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                return isTextualAttachment(type) ? new TextDecoder().decode(bytes) : new Blob([bytes], { type });
            } catch { return content; /* not Base64 — save as-is */ }
        }, assertSession);
        assertSession();
        if (contentLoaded) toast('Attachment exported');
    } catch (e: any) {
        try { assertSession(); } catch { return; }
        toast(`Failed to export attachment: ${e.message}`, 'error');
    }
}

/* Fallback block for attachments no viewer claims: Id/Type plus the classic
   Fetch Content + Export controls. */
function AttachmentFallback({ channelId, message, attachment }: any) {
    const [content, setContent] = useState<any>(null);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const fetchContent = async () => {
        try {
            const full = await api.messages.attachment(channelId, message.messageId, attachment.id);
            if (!mounted.current) return;
            let c: any = full?.content ?? full;
            if (typeof c === 'string') {
                try { c = atob(c); } catch { /* keep base64 */ }
            }
            setContent(displayValue(c));
        } catch (e: any) {
            if (mounted.current) toast(`Failed to fetch attachment: ${e.message}`, 'error');
        }
    };
    return (
        <div className="mt-[13px]">
            <dl className="kv">
                <dt>Id</dt><dd>{displayValue(attachment.id)}</dd>
                <dt>Type</dt><dd>{displayValue(attachment.type)}</dd>
            </dl>
            <div className="mt-[13px] flex gap-2">
                <button className="btn" onClick={fetchContent}><Icon name="eye" />Fetch Content</button>
                <TaskButton label="Export" icon="export" task="doExportAttachment" group="message"
                    onClick={() => exportAttachment(channelId, message, attachment)} />
            </div>
            {content != null && <pre className="content-pre mt-[13px]" tabIndex={0} role="region" aria-label="Attachment content">{content}</pre>}
        </div>
    );
}

type AttachmentGroup = { automatic?: AttachmentViewer; attachments: OieObject[] };

/* The checkbox is shared across attachments and the separate dialog root.
   Once shown, keep this chooser open for the rest of the view so changing
   the default never hides an override already in use. */
function AttachmentChooser({ matched, children }: { matched: boolean; children: ReactNode }) {
    const showChooser = useSyncExternalStore(onPrefsChange, () => getPref('messageBrowserShowAttachmentTypeDialog') !== false);
    const [expanded, setExpanded] = useState(showChooser);
    useEffect(() => {
        if (showChooser) setExpanded(true);
    }, [showChooser]);

    if (!matched) return <>{children}</>;
    if (!expanded) {
        return <button type="button" className="btn btn-sm" onClick={() => setExpanded(true)}>Open with…</button>;
    }
    return (
        <>
            {children}
            <label className="check" title="Hide the chooser for future MIME matches. You can change this in Settings → Administrator.">
                <input type="checkbox" checked={!showChooser} onChange={e => {
                    try { captureEngineSession(); } catch { return; }
                    setPrefs({ messageBrowserShowAttachmentTypeDialog: !e.target.checked });
                }} />
                Always choose viewer automatically from MIME type
            </label>
        </>
    );
}

/* Keep the choice local to this block and this open tab/dialog. A grouped
   viewer always gets the same representative attachment. Only a manual
   single-attachment viewer uses the selected fragment. */
function AttachmentBlock({ platform, channelId, message, group, choices }: {
    platform: Platform; channelId: string; message: OieObject;
    group: AttachmentGroup; choices: Map<string, AttachmentViewer>;
}) {
    const { automatic, attachments } = group;
    const [choice, setChoice] = useState('');
    const [targetId, setTargetId] = useState('');
    const manual = choices.get(choice);
    const viewer = manual ?? automatic;
    const attachment = manual
        ? attachments.find(a => displayValue(a.id) === targetId) ?? attachments[0]
        : attachments[0];
    return (
        <div className="mt-[13px]">
            {choices.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-text-dim">
                    <AttachmentChooser matched={!!automatic}>
                        <label className="inline-flex items-center max-w-full gap-2 whitespace-nowrap">
                            Open with
                            <select className="min-w-0" value={manual?.id ?? ''} onChange={e => setChoice(e.target.value)}>
                                <option value="">{automatic?.handleMultiple ? 'Automatic (whole message)' : 'Automatic'}</option>
                                {Array.from(choices.values(), v => <option key={v.id} value={v.id}>{v.manualLabel}</option>)}
                            </select>
                        </label>
                        {manual && attachments.length > 1 && (
                            <label className="inline-flex items-center max-w-full gap-2 whitespace-nowrap">
                                Attachment
                                <select className="min-w-0" value={displayValue(attachment.id)} onChange={e => setTargetId(e.target.value)}>
                                    {attachments.map(a => <option key={displayValue(a.id)} value={displayValue(a.id)}>{displayValue(a.id)}</option>)}
                                </select>
                            </label>
                        )}
                    </AttachmentChooser>
                    {viewer && <span className="truncate">{displayValue(attachment.type)}{attachments.length === 1 && ` · ${displayValue(attachment.id)}`}</span>}
                </div>
            )}
            {viewer ? (
                <ErrorBoundary compact label="Attachment viewer failed" key={JSON.stringify([manual?.id, attachment.id])}>
                    <PluginSlot def={viewer} ctx={{ attachment, channelId, messageId: message.messageId, platform, manual: !!manual }} />
                </ErrorBoundary>
            ) : <AttachmentFallback channelId={channelId} message={message} attachment={attachment} />}
        </div>
    );
}

/* The message's attachments: fetch (reusing the message's cached list), then one
   block per attachment. A whole-message viewer (handleMultiple, e.g. DICOM — it
   reassembles the full object from the message) renders ONCE for all its
   attachments, not once per pixel-data attachment. Used by both the detail
   pane's Attachments tab and the View Attachment modal — React owns the viewer
   lifecycles in both. */
function AttachmentList({ platform, channelId, message }: any) {
    const [fetched, setState] = useState<any>({ status: 'loading' });
    // A retry can replace the attachment metadata while this tab stays mounted.
    const state = message.__attachmentsLoading ? { status: 'loading' }
        : message.__attachmentsError ? { status: 'error', error: message.__attachmentsError }
        : message.__attachments ? { status: 'ready', attachments: message.__attachments } : fetched;
    useEffect(() => {
        if (message.__attachmentsError || message.__attachments) return undefined;
        let stale = false;
        (async () => {
            try {
                const attachments = message.__attachments ?? await api.messages.attachments(channelId, message.messageId);
                message.__attachments = attachments;   // cache for Export Attachment et al.
                if (!stale) setState({ status: 'ready', attachments });
            } catch (e: any) {
                if (!stale) setState({ status: 'error', error: e.message });
            }
        })();
        return () => { stale = true; };
    }, [channelId, message]);

    if (state.status === 'loading') return <Loading text="Loading attachments…" />;
    if (state.status === 'error') return <div className="text-text-faint">{`Failed to load attachments: ${(state as any).error}`}</div>;
    if (!(state as any).attachments.length) return <div className="text-text-faint">No attachments</div>;

    const viewers: AttachmentViewer[] = platform.attachmentViewers().filter((v: AttachmentViewer) => typeof v?.component === 'function');
    const choices = new Map<string, AttachmentViewer>();
    for (const viewer of viewers) {
        if (!viewer.handleMultiple && typeof viewer.manualLabel === 'string' && viewer.manualLabel.trim()
            && typeof viewer.id === 'string' && viewer.id.trim() && !choices.has(viewer.id)) {
            choices.set(viewer.id, viewer);
        }
    }
    const groups = new Map<string, AttachmentGroup>();
    for (const attachment of state.attachments) {
        const automatic = viewers.find(v => { try { return v.canHandle(attachment); } catch { return false; } });
        const key = automatic?.handleMultiple ? `viewer:${automatic.id}` : `attachment:${displayValue(attachment.id)}`;
        const group = groups.get(key);
        if (group) group.attachments.push(attachment);
        else groups.set(key, { automatic, attachments: [attachment] });
    }
    return Array.from(groups, ([key, group]) => (
        <AttachmentBlock key={JSON.stringify([channelId, message.messageId, key])}
            platform={platform} channelId={channelId} message={message} group={group} choices={choices} />
    ));
}

// View Attachment (Swing MESSAGE_VIEW_IMAGE) — modal listing the message's
// attachments via the same <AttachmentList>; the modal owns the React root and
// tears it down on close, independent of the detail pane.
function viewAttachmentsModal(platform: any, channelId: any, m: any) {
    const host = h('div', { class: 'w-full min-w-0 max-h-[60vh] overflow-auto' });
    const teardown = mountReact(host, <AttachmentList platform={platform} channelId={channelId} message={m} />);
    modal({
        title: `Attachments — Message ${m.messageId}`, size: 'wide', body: host, buttons: [{ label: 'Close' }],
        onClose: () => { try { teardown(); } catch { /* ignore */ } }
    });
}

// Export Attachment (Swing MESSAGE_EXPORT_ATTACHMENT) — export directly when
// there's exactly one, otherwise open the viewer to pick.
async function exportAttachmentTask(platform: any, channelId: any, m: any) {
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); }
    catch { return; }
    try {
        const attachments = m.__attachments ?? await api.messages.attachments(channelId, m.messageId);
        assertSession();
        m.__attachments = attachments;
        if (!attachments.length) { toast('No attachments on this message', 'warn'); return; }
        if (attachments.length === 1) { await exportAttachment(channelId, m, attachments[0], assertSession); return; }
        viewAttachmentsModal(platform, channelId, m);
    } catch (e: any) {
        try { assertSession(); } catch { return; }
        toast(`Failed to load attachments: ${e.message || e}`, 'error');
    }
}

/* Detail tab strip sized to the pane: fixed bar, scrolling body. Only the
   active tab's content is mounted (leaving a tab unmounts its viewers, matching
   the legacy teardown-on-switch). The body is KEYED by the active tab so
   switching between two same-type tabs (Raw → Transformed, both <ContentView>)
   remounts instead of reusing the instance — each tab re-derives its Format
   default and HL7 descriptions, and the scroll position resets (legacy parity).
   The parent keys this component by connector so switching rows resets to the
   first tab. */
function DetailTabs({ defs, anchorType, onActiveStage, onStageMenu }: any) {
    const [active, setActive] = useState(0);
    const current = defs.length ? defs[Math.min(active, defs.length - 1)] : null;
    /* Tell the view which stage is on screen, so the task rail's "Select for
       Compare" captures what the user is actually looking at rather than guessing
       a stage. onActiveStage is stable (useCallback up the tree), so this only
       runs when the tab itself changes. */
    useEffect(() => { if (onActiveStage) onActiveStage(current); }, [current, onActiveStage]);
    if (!current) return null;
    const stageMenu = onStageMenu ? (def: any) => (e: any) => onStageMenu(def, e) : () => undefined;
    return (
        <TabsPrimitive.Root value={String(active)} onValueChange={(v: any) => setActive(Number(v))}
            className="flex-1 min-h-0 flex flex-col">
            <TabsPrimitive.List className="tabs flex-none" aria-label="Message sections">
                {defs.map((def: any, i: any) => (
                    <TabsPrimitive.Trigger key={def.label} value={String(i)}
                        onContextMenu={stageMenu(def)}
                        onKeyDown={e => {
                            if (def.contentType && menuKey(e.nativeEvent)) {
                                e.preventDefault();
                                onStageMenu(def, rowPoint(e.currentTarget));
                            }
                        }}
                        className={'tab' + (i === active ? ' active' : '')
                            + (anchorType && def.contentType === anchorType ? ' compare-anchor' : '')}>
                        {def.label}
                    </TabsPrimitive.Trigger>
                ))}
            </TabsPrimitive.List>
            {/* The content pane carries the same menu as its tab: right-clicking
                what you are reading is the shortest path to comparing it. */}
            <TabsPrimitive.Content key={current.label} value={String(active)}
                onContextMenu={stageMenu(current)}
                className="flex-1 min-h-0 overflow-auto">{current.node}</TabsPrimitive.Content>
        </TabsPrimitive.Root>
    );
}

/* Tab set for one connector message (content stages, errors, mappings,
   attachments) — mirrors the Swing browser's per-connector tabs. */
function ConnectorTabs({ message, cm, channelId, channelName, platform, anchor, onActiveStage, onStageMenu }: any) {
    const contentDefs = [
        ['Raw', 'raw'], ['Processed Raw', 'processedRaw'], ['Transformed', 'transformed'],
        ['Encoded', 'encoded'], ['Sent', 'sent'], ['Response', 'response'],
        ['Response Transformed', 'responseTransformed'], ['Processed Response', 'processedResponse']
    ];
    // Which of these tabs Compare understands (the six pipeline stages).
    const comparable = new Map(COMPARE_STAGES.map(s => [s.key, s.type]));

    /* The tabs speak in labels; compare speaks in references. Both conversions
       happen here, where the loaded connector message is in hand — so the stage
       list and the data-type hints are the message's own truth, not a guess from
       the channel's storage mode. */
    const refForDef = useCallback((def: any) => (def && def.contentType
        ? refFromConnectorMessage({ id: channelId, name: channelName }, message.messageId, cm, def.contentType)
        : null), [channelId, channelName, message, cm]);
    const activeStage = useCallback((def: any) => { if (onActiveStage) onActiveStage(refForDef(def)); },
        [onActiveStage, refForDef]);
    const stageMenu = useCallback((def: any, e: any) => {
        const ref = refForDef(def);
        if (ref && onStageMenu) onStageMenu(ref, e);
    }, [onStageMenu, refForDef]);

    // The anchor's stage, when the anchor is this very connector message.
    const anchorType = anchor
        && String(anchor.channelId) === String(channelId)
        && Number(anchor.messageId) === Number(message.messageId)
        && Number(anchor.metaDataId) === Number(cm.metaDataId ?? 0)
        ? anchor.contentType : null;

    const defs: any[] = [];
    // Full-screen titles carry the connector: the results tree, which normally
    // says whose content this is, sits behind the modal overlay.
    const connectorLabel = cm.connectorName
        || (Number(cm.metaDataId) === 0 ? 'Source' : `Destination ${cm.metaDataId}`);
    for (const [label, key] of contentDefs) {
        let content = contentOf(cm[key]);
        if (content === null) continue;
        let dataType = cm[key] && cm[key].dataType;
        // Response is always a Response envelope; Processed Response is one only
        // on destinations (on the source it's plain content). Mirrors the Swing browser.
        const responseEnvelope = key === 'response' || (key === 'processedResponse' && Number(cm.metaDataId) > 0);
        // On a destination, "Sent" is a serialized ConnectorProperties object —
        // render it the way the Swing browser does (toFormattedString), as text.
        const destinationSent = key === 'sent' && Number(cm.metaDataId) > 0;
        if (destinationSent) {
            const formatted = formatSentProperties(content);
            if (formatted != null) { content = formatted; dataType = 'TEXT'; }
        }
        defs.push({
            label, contentType: comparable.get(key) ?? null,
            node: <ContentView content={content} dataType={dataType} responseEnvelope={responseEnvelope}
                treeEligible={!destinationSent} channelId={channelId} connectorId={Number(cm.metaDataId)} stage={key}
                popoutTitle={`Message ${message.messageId} — ${connectorLabel} — ${label}`} />
        });
    }

    const errorDefs = [
        ['Processing Error', contentOf(cm.processingErrorContent)],
        ['Postprocessor Error', contentOf(cm.postProcessorErrorContent)],
        ['Response Error', contentOf(cm.responseErrorContent)]
    ].filter(([, content]) => content !== null);
    if (errorDefs.length) {
        defs.push({
            label: 'Errors',
            node: (
                <div className="p-2.5 overflow-auto">
                    {errorDefs.map(([label, content]) => (
                        <div key={label}>
                            {/* Per-block button: an error pops out alone, like a
                                stage — never the whole tab. */}
                            <div className="mt-[13px] flex items-center">
                                <span className="text-text-faint">{label}</span>
                                <button className="btn btn-sm ml-auto" title="Open full screen"
                                    onClick={() => openTextPopout(`Message ${message.messageId} — ${connectorLabel} — ${label}`, content)}>
                                    <Icon name="popout" />Full Screen
                                </button>
                            </div>
                            <pre className="content-pre" tabIndex={0} role="region" aria-label={label ?? 'Message error'}>{content}</pre>
                        </div>
                    ))}
                </div>
            )
        });
    }

    defs.push({ label: 'Mappings', node: <MappingsTable cm={cm} /> });
    // Keep the tab through a failure and retry, including an empty response.
    // Removing the active tab would leave its index without a matching trigger.
    if (message.__attachmentsError || message.__attachmentsRetried || message.__attachments?.length) {
        defs.push({
            label: 'Attachments',
            node: (
                <div className="p-2.5 overflow-auto">
                    <AttachmentList platform={platform} channelId={channelId} message={message} />
                </div>
            )
        });
    }

    return <DetailTabs defs={defs} anchorType={anchorType}
        onActiveStage={activeStage} onStageMenu={stageMenu} />;
}

/* Detail pane content: empty strip / loading / the selected message's header +
   connector tabs. The connector shown is chosen by selecting the source or
   destination row in the tree above, so the header is just the message label —
   no status pill or connector dropdown. */
function DetailBody({ detail, channelId, channelName, channelNames, platform, anchor, onActiveStage, onStageMenu, retry }: any) {
    if (detail.status === 'empty') {
        return <div className="text-text-faint flex-none py-[8px] px-3.5">Select a message to view its contents.</div>;
    }
    if (detail.status === 'loading') {
        return <div className="py-3 px-3.5"><Loading text="Loading message…" /></div>;
    }
    if (detail.status === 'error') {
        return <div className="text-danger py-3 px-3.5" role="alert">{detail.error}
            {retry && <button type="button" className="btn btn-sm ml-2" onClick={retry}>Retry message</button>}
        </div>;
    }
    const { message, metaDataId } = detail;
    const cms = connectorMessagesOf(message);
    if (!cms.length) {
        return (
            <>
                <div className="panel-header flex-none">{`Message ${message.messageId}`}</div>
                <div className="text-text-faint py-3 px-3.5">No connector messages</div>
            </>
        );
    }
    const cm = cms.find(c => Number(c.metaDataId) === Number(metaDataId));
    if (!cm) return null; // showDetail rejects missing connectors before publishing content.
    const chain = sourceChain(message, cm);
    return (
        <>
            <div className="panel-header flex-none">
                {chain.length ? <SourceTrail chain={chain} message={message} channelId={channelId} channelNames={channelNames} />
                    : <div className="msg-trail"><span className="msg-trail-current">{`Message ${message.messageId}`}</span></div>}
            </div>
            <ConnectorTabs key={`${message.messageId}:${cm.metaDataId}`}
                message={message} cm={cm} channelId={channelId} channelName={channelName} platform={platform}
                anchor={anchor} onActiveStage={onActiveStage} onStageMenu={onStageMenu} />
        </>
    );
}

function confirmTextSearch(regex: boolean, signal: AbortSignal): Promise<boolean> {
    const optOut = checkbox("Don't show this message again in the future");
    const warning = regex
        ? 'Regular expression pattern matching may take a long time and be a costly operation, depending on the amount of messages being searched.'
        : 'Text searching may take a long time, depending on the amount of messages being searched.';
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); } catch { return Promise.resolve(false); }
    return new Promise(resolve => {
        let approved = false;
        modal({
            title: 'Select an Option',
            focusPrimary: true,
            signal,
            body: h('div', h('div', { style: { marginBottom: '14px' } },
                warning, h('br'), 'Are you sure you want to proceed?'), optOut.el),
            buttons: [
                { label: 'No' },
                { label: 'Yes', primary: true, onClick: () => { approved = true; } }
            ],
            onClose: () => {
                // Swing remembers the checkbox even on No or dismissal.
                if (signal.aborted) return resolve(false);
                try { assertSession(); } catch { return resolve(false); }
                if (optOut.input.checked) setPrefs({ textSearchWarning: false });
                resolve(approved);
            }
        });
    });
}

/* ---- advanced search dialog ------------------------------------------------------- */

/* Imperative modal (like the other dialogs): self-contained, reads the staged
   criteria passed in and hands the resolved criteria back through onApply. */
function openAdvancedSearch({ channelId, connectors, metaDataColumns, adv, onApply }: any) {
    /* ---- connector inclusion table (Id | Current Connector Name | Included) --
       Mirrors the Swing MessageBrowserAdvancedFilter: all checked = no filter;
       if "Deleted Connectors" (null) stays checked, exclude the unchecked real
       connectors; otherwise include only the checked real connectors. */
    const isConnChecked = (key: any) => {
        if (adv.includedMetaDataIds) return adv.includedMetaDataIds.includes(key);
        if (adv.excludedMetaDataIds) return key === null ? true : !adv.excludedMetaDataIds.includes(key);
        return true;
    };
    const connRows: any[] = [];
    const connTbody = h('tbody');
    for (const c of [...connectors, { metaDataId: null, name: 'Deleted Connectors' }]) {
        const input = h('input', { type: 'checkbox', 'aria-label': `Include ${c.name}`, checked: isConnChecked(c.metaDataId) });
        connRows.push({ key: c.metaDataId, input });
        connTbody.appendChild(h('tr',
            h('td', { class: 'w-[45px]' }, c.metaDataId === null ? '--' : String(c.metaDataId)),
            h('td', c.name),
            h('td', { class: 'text-center w-[81px]' }, input)));
    }
    const setAllConn = (v: any) => connRows.forEach(r => { r.input.checked = v; });
    const connBlock = h('div',
        h('div', { class: 'flex justify-end gap-2.5 mb-1.5' },
            h('button', { type: 'button', class: 'link-btn', onClick: () => setAllConn(true) }, 'Select All'),
            h('span.text-text-faint', '|'),
            h('button', { type: 'button', class: 'link-btn', onClick: () => setAllConn(false) }, 'Deselect All')),
        h('div.dt-wrap', { class: 'max-h-[135px] overflow-auto' },
            h('table.dt',
                h('thead', h('tr', h('th', 'Id'), h('th', 'Current Connector Name'), h('th', 'Included'))),
                connTbody)));

    /* ---- id / numeric ranges (stacked "label: min – max" rows) ---- */
    const num = (value: any) => h('input', { type: 'number', value, class: 'flex-1 min-w-0 max-w-[135px]' });
    const inputs = {
        minMessageId: num(adv.minMessageId), maxMessageId: num(adv.maxMessageId),
        minOriginalId: num(adv.minOriginalId), maxOriginalId: num(adv.maxOriginalId),
        minImportId: num(adv.minImportId), maxImportId: num(adv.maxImportId),
        minSendAttempts: num(adv.minSendAttempts), maxSendAttempts: num(adv.maxSendAttempts),
        serverId: h('input', { type: 'text', value: adv.serverId, class: 'flex-1' })
    };
    const lbl = (text: any) => h('label', { class: 'w-[99px] flex-none text-right text-text-dim' }, text);
    const rangeRow = (label: string, a: HTMLElement, b: HTMLElement) => {
        a.setAttribute('aria-label', 'Minimum ' + label.slice(0, -1));
        b.setAttribute('aria-label', 'Maximum ' + label.slice(0, -1));
        return h('div', { class: 'flex items-center gap-2 mb-2' }, lbl(label), a, h('span.text-text-faint', '–'), b);
    };
    const singleRow = (label: string, el: HTMLElement) => {
        el.setAttribute('aria-label', label.slice(0, -1));
        return h('div', { class: 'flex items-center gap-2 mb-2' }, lbl(label), el);
    };

    const attachmentCheck = checkbox('Has Attachment', adv.attachment);
    const errorCheck = checkbox('Has Error', adv.error);

    /* ---- selectable search tables ---- */
    function makeSelectableTable(head: string[], label: string) {
        const tbody = h('tbody');
        const rows: any[] = [];
        let selected: any = null;
        const newBtn = h('button.btn', { type: 'button' }, 'New');
        const delBtn = h('button.btn.btn-sm', { type: 'button', disabled: true }, 'Delete') as HTMLButtonElement;
        const actions = h('div', { class: 'flex flex-col gap-1.5' }, newBtn, delBtn);
        // Put Delete immediately after the selected condition's fields. Tabbing
        // to it must never require crossing (and selecting) another condition.
        const sel = (row: any) => {
            if (row === selected) return;
            selected?.tr.classList.remove('selected');
            selected = row;
            row?.tr.classList.add('selected');
            delBtn.disabled = !row;
            delBtn.setAttribute('aria-description', row ? `Delete ${label} condition ${rows.indexOf(row) + 1}` : 'No condition selected');
            (row?.action ?? actions).appendChild(delBtn);
        };
        delBtn.addEventListener('click', () => {
            const i = rows.indexOf(selected);
            if (i < 0) return;
            const restore = selected.tr.contains(document.activeElement);
            selected.tr.remove();
            rows.splice(i, 1);
            sel(rows[Math.min(i, rows.length - 1)] ?? null);
            if (restore) (selected?.tr.querySelector('select,input') ?? newBtn).focus();
        });
        function append(row: any, ...cells: HTMLElement[]) {
            row.action = h('td');
            row.tr = h('tr', { onMousedown: () => sel(row), onFocusin: () => sel(row) }, ...cells, row.action);
            rows.push(row);
            tbody.appendChild(row.tr);
            sel(row);
        }
        const el = (onNew: () => void) => {
            newBtn.addEventListener('click', onNew);
            return h('div', { class: 'flex gap-2 items-start' },
                h('div.dt-wrap', { class: 'flex-1 max-h-[135px] overflow-auto' },
                    h('table.dt', h('thead', h('tr', head.map(l => h('th', l)), h('th', { class: 'w-[81px]' }, 'Action'))), tbody)),
                actions);
        };
        return { rows, append, el };
    }

    /* Content Searches — one repeatable query param per content type. */
    const cs = makeSelectableTable(['Content Type', 'Contains'], 'content search');
    function addContentSearchRow(type = 'rawContentSearch', text = '') {
        const row = {
            type: select(CONTENT_SEARCH_TYPES, type),
            text: h('input', { type: 'text', value: text, class: 'w-full' })
        };
        row.type.setAttribute('aria-label', 'Content type');
        row.text.setAttribute('aria-label', 'Contains');
        cs.append(row, h('td', row.type), h('td', row.text));
        return row;
    }
    adv.contentSearches.forEach((c: any) => addContentSearchRow(c.type, c.text));

    /* Custom Metadata searches — "COLUMN OPERATOR value" strings. */
    const ms = makeSelectableTable(['Metadata', 'Operator', 'Value', 'Ignore Case'], 'metadata search');
    function addMetaSearchRow(column?: any, operator = 'CONTAINS', value = '', ignoreCase = false, remembered = false) {
        const row = {
            remembered,
            column: metaDataColumns.length
                ? select(metaDataColumns.map((c: any) => c.name), column ?? metaDataColumns[0].name)
                : h('input', { type: 'text', value: column ?? '', placeholder: 'COLUMN_NAME' }),
            operator: select(META_SEARCH_OPERATORS, operator),
            value: h('input', { type: 'text', value, class: 'w-full' }),
            ignoreCase: h('input', { type: 'checkbox', checked: ignoreCase, title: 'Ignore case' })
        };
        row.column.setAttribute('aria-label', 'Metadata column');
        row.operator.setAttribute('aria-label', 'Metadata operator');
        row.value.setAttribute('aria-label', 'Metadata value');
        ms.append(row,
            h('td', row.column), h('td', row.operator), h('td', row.value),
            h('td', { class: 'text-center w-[81px]' }, row.ignoreCase));
        return row;
    }
    if (adv.metaDataSearchRows !== null) {
        adv.metaDataSearchRows.forEach((m: MetaSearchRow) => addMetaSearchRow(m.column, m.operator, m.value, m.ignoreCase, m.remembered));
    } else {
        // Nothing staged — pre-populate this channel's remembered keys (empty
        // values), skipping columns the channel no longer has.
        const columns = metaDataColumns.map((c: any) => c.name);
        loadMetaSearchKeys(channelId)
            .filter((k: any) => columns.includes(k.column))
            .forEach((k: any) => addMetaSearchRow(k.column, k.operator, '', k.ignoreCase, true));
    }

    const sectionLabel = (text: any) => h('div', { class: 'font-semibold mt-3.5 mx-0 mb-1.5' }, text);

    modal({
        title: 'Advanced Search Filter',
        size: 'wide',
        body: h('div',
            connBlock,
            h('div', { class: 'mt-3.5' },
                rangeRow('Message Id:', inputs.minMessageId, inputs.maxMessageId),
                rangeRow('Original Id:', inputs.minOriginalId, inputs.maxOriginalId),
                rangeRow('Import Id:', inputs.minImportId, inputs.maxImportId),
                singleRow('Server Id:', inputs.serverId),
                rangeRow('Send Attempts:', inputs.minSendAttempts, inputs.maxSendAttempts)),
            h('div', { class: 'flex gap-6 mt-1' },
                attachmentCheck.el, errorCheck.el),
            sectionLabel('Content Searches'),
            cs.el(() => addContentSearchRow().text.focus()),
            sectionLabel('Custom Metadata Searches'),
            ms.el(() => addMetaSearchRow().value.focus())),
        buttons: [
            {
                label: 'Reset',
                onClick: () => { onApply(defaultAdvancedCriteria()); }
            },
            { label: 'Cancel' },
            {
                label: 'OK', primary: true,
                onClick: () => {
                    // Resolve the connector table into included/excluded ids.
                    let included = null, excluded = null;
                    const checked = connRows.filter(r => r.input.checked);
                    if (checked.length !== connRows.length) {
                        if (connRows.some(r => r.key === null && r.input.checked)) {
                            excluded = connRows.filter(r => !r.input.checked && r.key !== null).map(r => r.key);
                        } else {
                            included = checked.map(r => r.key).filter(k => k !== null);
                        }
                    }
                    const metaRows: MetaSearchRow[] = ms.rows
                        .map(r => ({ column: String(r.column.value).trim(), operator: r.operator.value, value: r.value.value, ignoreCase: r.ignoreCase.checked, remembered: r.remembered }))
                        .filter(r => r.column);
                    // Remember the rows still in the table (keys only); a
                    // pre-populated row left without a value doesn't search.
                    saveMetaSearchKeys(channelId, metaRows);
                    // Stage the criteria + flag the button; the user runs the
                    // search with Search (no auto-search on apply).
                    onApply({
                        minMessageId: (inputs.minMessageId as any).value, maxMessageId: (inputs.maxMessageId as any).value,
                        minOriginalId: (inputs.minOriginalId as any).value, maxOriginalId: (inputs.maxOriginalId as any).value,
                        minImportId: (inputs.minImportId as any).value, maxImportId: (inputs.maxImportId as any).value,
                        serverId: (inputs.serverId as any).value,
                        minSendAttempts: (inputs.minSendAttempts as any).value, maxSendAttempts: (inputs.maxSendAttempts as any).value,
                        error: errorCheck.input.checked,
                        attachment: attachmentCheck.input.checked,
                        includedMetaDataIds: included,
                        excludedMetaDataIds: excluded,
                        contentSearches: cs.rows
                            .map(r => ({ type: r.type.value, text: r.text.value.trim() }))
                            .filter(r => r.text),
                        metaDataSearchRows: metaRows,
                        metaDataSearches: metaRows
                            .filter(r => !(r.remembered && r.value === ''))
                            .map(({ remembered: _, ...r }) => r)
                    });
                }
            }
        ]
    });
}

/* ---- reprocess dialog ------------------------------------------------------------- */

function metadataScope(params: QueryParams) {
    const names = params.textSearchMetaDataColumn;
    return Array.isArray(names) && names.length ? ` Includes custom metadata (${names.join(', ')}).` : '';
}

type ReprocessTarget = { messageId: string | number; metaDataId: number } | { total: number; params: QueryParams };

async function loadMessageDetail(channelId: string, messageId: string | number) {
    const message = await api.messages.get(channelId, messageId);
    if (!message || typeof message !== 'object') throw new Error('Engine returned an invalid message');
    if (String(message.messageId) !== String(messageId)
        || (message.channelId != null && String(message.channelId) !== channelId)) {
        throw new Error('Engine returned a different message');
    }
    return message;
}

// Only full detail can establish absence. Search rows omit content, and a
// destination's raw stage is never the input to the engine's replay task.
async function requireReplaySource(channelId: string, messageId: string | number, detail?: unknown) {
    let source = sourceOf(detail);
    if (!source || (source.raw != null && typeof source.raw.content !== 'string')) {
        try {
            source = sourceOf(await loadMessageDetail(channelId, messageId));
        } catch (e: any) {
            throw new Error(`Could not verify source raw content for message ${messageId}. ${e.message}`);
        }
    }
    if (!source) throw new Error(`Could not verify source raw content for message ${messageId}. The source connector was not returned.`);
    if (source.raw == null) throw new Error(`Message ${messageId} cannot be reprocessed because no source raw content was found.`);
    if (typeof source.raw.content !== 'string') throw new Error(`Could not verify source raw content for message ${messageId}. The raw content is incomplete.`);
}

async function loadReprocessDestinations(channelId: string, assertCurrent: () => void) {
    try {
        return await loadDeployedConnectors(channelId);
    } catch (e) {
        assertCurrent();
        if (!(e instanceof ApiError) || e.status !== 403) throw e;
        // Dashboard access is independent of reprocessing permission.
        // Only trust a saved definition that matches the deployment.
        return permittedDeploymentDestinations(channelId);
    }
}

/* Shared "Reprocessing Options" dialog (Swing ReprocessMessagesDialog) — used
   for both a single message and the whole result set. Overwrite checkbox +
   a "reprocess through the following destinations" table with Select All /
   Deselect All. Source and results default to all deployed destinations.
   A destination row stays scoped to explicit IDs until Select All is used. */
function reprocessDialog({ channelId, target, connectors, notice, originalOnly, onDone, assertCurrent, assertSession }: {
    channelId: string;
    target: ReprocessTarget;
    connectors: { metaDataId: number; name?: string | null }[];
    notice?: string;
    originalOnly: boolean;
    onDone: () => void;
    assertCurrent: () => void;
    assertSession: () => void;
}) {
    const isResults = 'params' in target;
    const selectedMetaDataId = isResults ? 0 : target.metaDataId;
    let explicitlySelectedAll = false;
    const destRows = connectors.filter(c => c.metaDataId > 0).map(c => ({
        metaDataId: c.metaDataId, name: c.name,
        input: h('input', {
            type: 'checkbox', 'aria-label': `Include ${c.name || 'destination ' + c.metaDataId}`,
            checked: selectedMetaDataId === 0 || c.metaDataId === selectedMetaDataId,
            onChange: () => { explicitlySelectedAll = false; }
        }) as HTMLInputElement
    }));
    const overwrite = checkbox('Overwrite existing messages and update statistics', false);
    const setAll = (checked: boolean) => {
        explicitlySelectedAll = checked;
        destRows.forEach(r => { r.input.checked = checked; });
    };

    const destTable = destRows.length ? h('div',
        !originalOnly ? h('div', { class: 'flex justify-end gap-2.5 my-1 mx-0' },
            h('button', { type: 'button', class: 'link-btn', onClick: () => setAll(true) }, 'Select All'),
            h('span.text-text-faint', '|'),
            h('button', { type: 'button', class: 'link-btn', onClick: () => setAll(false) }, 'Deselect All')) : null,
        h('div.dt-wrap', { class: 'max-h-[144px] overflow-auto' },
            h('table.dt',
                h('thead', h('tr', h('th', 'Destination'), h('th', { class: 'w-[81px]' }, 'Included'))),
                h('tbody', destRows.map(d => h('tr', { 'aria-label': d.name || `Destination ${d.metaDataId}` },
                    h('td', d.name || `Destination ${d.metaDataId}`),
                    h('td', { class: 'text-center' }, d.input))))))) : null;

    modal({
        title: 'Reprocessing Options',
        size: 'wide',
        body: h('div',
            isResults ? h('div', {
                class: 'text-err mb-2.5 text-[11px]'
            }, h('b', 'Warning: '), `This will reprocess all ${fmtNumber(target.total)} result(s) for the current search criteria, including those not listed on the current page.${metadataScope(target.params)}`) : null,
            overwrite.el,
            notice ? h('div.mt-[13px]', notice) : null,
            destRows.length ? h('div.mt-[13px]', 'Reprocess through the following destinations:') : null,
            destTable),
        buttons: [
            { label: 'Cancel' },
            {
                label: 'OK', primary: true,
                onClick: async () => {
                    try { assertSession(); } catch { return false; }
                    // Even a single checked row can be the entire list. A redeploy
                    // between opening and dispatch must not widen that selection.
                    const checked = destRows.filter(r => r.input.checked).map(r => r.metaDataId);
                    const filterDestinations = checked.length !== destRows.length || (selectedMetaDataId > 0 && !explicitlySelectedAll);
                    const metaDataIds = filterDestinations ? checked : [];
                    const replace = overwrite.input.checked;
                    // The REPROCESSALL confirmation is gated on the
                    // "Reprocess/remove messages confirmation" preference.
                    if (isResults && getPref('confirmReprocessRemove') !== false) {
                        const answer = await promptDialog('Reprocess Results',
                            'This will reprocess all messages matching the current search criteria. Type REPROCESSALL to continue.');
                        try { assertSession(); } catch { return false; }
                        if (answer === null) return false;
                        if (String(answer).trim() !== 'REPROCESSALL') {
                            toast('You must type REPROCESSALL to reprocess results.', 'warn');
                            return false;
                        }
                    }
                    try {
                        assertSession();
                        assertCurrent();
                        if (!isResults) {
                            // Content may have been pruned while the dialog was open.
                            await requireReplaySource(channelId, target.messageId);
                            assertCurrent();
                        }
                        if (replace && metaDataIds.length) {
                            // The engine deletes history for every explicit ID, even if the destination has been undeployed.
                            const deployed = await loadReprocessDestinations(channelId, assertCurrent);
                            assertCurrent();
                            if (!metaDataIds.every(id => deployed?.some(c => c.metaDataId === id))) {
                                throw new Error('The selected destinations could not be verified. Reopen Reprocessing Options to refresh the destination list.');
                            }
                        }
                        if (isResults) {
                            // Reprocessing a whole result set runs as long as the
                            // engine needs — no client ceiling (timeoutMs: null).
                            await api.post(`/channels/${channelId}/messages/_reprocess`, null, {
                                params: { ...target.params, replace, filterDestinations, metaDataId: metaDataIds },
                                timeoutMs: null
                            });
                            assertSession();
                            toast('Reprocess task submitted');
                        } else {
                            await api.messages.reprocess(channelId, target.messageId, replace, filterDestinations, metaDataIds);
                            assertSession();
                            toast('Reprocess task submitted. Completion has not been confirmed.');
                        }
                        onDone();
                    } catch (e: any) {
                        try { assertSession(); } catch { return false; }
                        toast(`Reprocess failed: ${e.message}`, 'error');
                        return false;
                    }
                }
            }
        ]
    });
}

/* ---- export results dialog -------------------------------------------------------- */

/* Content selectable for export, mirroring the Swing MessageExportPanel
   dropdown. 'xml' is the full serialized (re-importable) message; the rest
   extract one connector content type from the source or destination
   connector message(s). `ct` is the engine ContentType enum name used for
   the server-side _export endpoint. */
const EXPORT_CONTENT_OPTIONS = [
    { value: 'xml', label: 'XML serialized message', xml: true },
    { value: 'src:raw', label: 'Source - Raw', key: 'raw', ct: 'RAW', dest: false },
    { value: 'src:processedRaw', label: 'Source - Processed Raw', key: 'processedRaw', ct: 'PROCESSED_RAW', dest: false },
    { value: 'src:transformed', label: 'Source - Transformed', key: 'transformed', ct: 'TRANSFORMED', dest: false },
    { value: 'src:encoded', label: 'Source - Encoded', key: 'encoded', ct: 'ENCODED', dest: false },
    { value: 'src:response', label: 'Source - Response', key: 'response', ct: 'RESPONSE', dest: false },
    { value: 'dst:raw', label: 'Destination - Raw', key: 'raw', ct: 'RAW', dest: true },
    { value: 'dst:transformed', label: 'Destination - Transformed', key: 'transformed', ct: 'TRANSFORMED', dest: true },
    { value: 'dst:encoded', label: 'Destination - Encoded', key: 'encoded', ct: 'ENCODED', dest: true },
    { value: 'dst:sent', label: 'Destination - Sent', key: 'sent', ct: 'SENT', dest: true },
    { value: 'dst:response', label: 'Destination - Response', key: 'response', ct: 'RESPONSE', dest: true },
    { value: 'dst:processedResponse', label: 'Destination - Processed Response', key: 'processedResponse', ct: 'PROCESSED_RESPONSE', dest: true }
];

/* File Pattern variables (Swing MessageExportPanel variable list). */
const FILE_PATTERN_VARS = [
    ['Message ID', '${message.messageId}'],
    ['Server ID', '${message.serverId}'],
    ['Channel ID', '${message.channelId}'],
    ['Original File Name', '${message.originalFileName}'],
    ['Formatted Message Date', '${message.formattedMessageDate}'],
    ['Formatted Current Date', '${message.formattedCurrentDate}'],
    ['Timestamp', '${message.timestamp}'],
    ['Unique ID', '${message.uniqueId}'],
    ['Count', '${message.count}']
];
const DEFAULT_FILE_PATTERN = '${message.channelId}_message_${message.messageId}.xml';

/* Password-protect algorithms — display name -> { server (EncryptionType),
   strength (core/zip.js generate option) }. */
const ENCRYPTION_ALGORITHMS = [
    { value: 'AES128', label: 'AES-128', strength: 128 },
    { value: 'AES256', label: 'AES-256', strength: 256 },
    { value: 'STANDARD', label: 'Standard', strength: 'standard' }
];

const dateStamp = (millis: any) => (fmtDate(millis) || '').replace(/[:\s]/g, '-');

/* Resolve a Swing-style file pattern for one message (My Computer mode).
   `count` is the 1-based running export index. Illegal filename characters
   are sanitized; '/' is kept so patterns may define sub-folders. */
function applyFilePattern(pattern: any, m: any, count: any, channelId: any) {
    const now = Date.now();
    const vals = {
        'message.messageId': String(m.messageId ?? ''),
        'message.serverId': String(displayValue(m.serverId) ?? ''),
        'message.channelId': String(channelId),
        'message.originalFileName': String(displayValue(m.importId) || m.messageId || ''),
        'message.formattedMessageDate': dateStamp(m.receivedDate),
        'message.formattedCurrentDate': dateStamp(now),
        'message.timestamp': String(now),
        'message.uniqueId': (crypto.randomUUID ? crypto.randomUUID() : `${now}-${count}`),
        'message.count': String(count)
    };
    return (pattern || DEFAULT_FILE_PATTERN)
        .replace(/\$\{([^}]+)\}/g, (_: any, name: any) => {
            const k = String(name).trim();
            return Object.prototype.hasOwnProperty.call(vals, k) ? (vals as any)[k] : '';
        })
        .replace(/[\\:*?"<>|]+/g, '_');
}

/* Insert a value before the last dot of a filename (to disambiguate
   multiple destination files that share one pattern). */
function suffixName(name: any, suffix: any) {
    const dot = name.lastIndexOf('.');
    return dot > name.lastIndexOf('/') ? `${name.slice(0, dot)}_${suffix}${name.slice(dot)}` : `${name}_${suffix}`;
}

/* Swing's XML MessageWriter serializes fetched attachments inside the Message
   object. Keep that exact importer-compatible shape for browser exports. */
function xmlWithAttachments(xml: string, attachments: any[]) {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.querySelector('parsererror') || doc.documentElement.tagName !== 'message') {
        throw new Error('Engine returned invalid message XML');
    }
    const message = doc.documentElement;
    const old = [...message.children].find(child => child.tagName === 'attachments');
    old?.remove();
    if (attachments.length) {
        const container = doc.createElement('attachments');
        for (const attachment of attachments) {
            const element = doc.createElement('attachment');
            const add = (tag: string, value: any) => {
                if (value === null || value === undefined) return;
                const child = doc.createElement(tag);
                child.textContent = typeof value === 'string' ? value : displayValue(value);
                element.appendChild(child);
            };
            add('id', attachment?.id);
            add('content', attachment?.content);
            add('type', attachment?.type);
            add('encrypt', attachment?.encrypt ?? false);
            add('encryptionHeader', attachment?.encryptionHeader);
            container.appendChild(element);
        }
        message.appendChild(container);
    }
    return new XMLSerializer().serializeToString(message);
}

/* Full Swing-style "Export Results" dialog (MessageExportDialog /
   MessageExportPanel). Operates on the whole result set for the current
   search filter. My Computer exports run in the browser (ZIP via the Save
   dialog, or one file per message into a chosen folder); Server export
   defers the whole job to POST /messages/_export (which holds the
   encryption key, so content Encrypt is fully supported there). */
function exportResultsDialog({ channelId, total, lastParams, assertCurrent = () => {}, assertSession }: any) {
    let aborted = false, running = false;
    const currentSession = () => {
        try { assertSession(); return true; }
        catch { return false; }
    };
    const assertActive = () => {
        assertSession();
        if (aborted) throw new Error('cancelled');
        assertCurrent();
    };

    const contentSel = select(EXPORT_CONTENT_OPTIONS, 'xml', { 'aria-label': 'Content', onChange: updateEnabled });
    const encryptCheck = checkbox('Encrypt', false);
    const attachCheck = checkbox('Include Attachments', false);
    const compressionSel = select([{ value: 'none', label: 'None' }, { value: 'zip', label: 'Zip' }], 'none', { 'aria-label': 'Compression', onChange: updateEnabled });

    const radio = (name: any, checked?: any) => h('input', { type: 'radio', name, checked: checked || null, onChange: updateEnabled });
    const radioLabel = (input: any, text: any) => h('label', { class: 'inline-flex items-center gap-1 cursor-pointer' }, input, text);
    const pwYes = radio('exp-pw'); const pwNo = radio('exp-pw', true);
    const algoSel = select(ENCRYPTION_ALGORITHMS, 'AES128', { 'aria-label': 'Encryption algorithm' });
    const pwInput = h('input', { type: 'password', placeholder: 'Password', class: 'w-full' });
    const toServer = radio('exp-to'); const toComputer = radio('exp-to', true);

    const rootInput = h('input', { type: 'text', 'aria-label': 'Root Path', placeholder: '/path/accessible/by/server', class: 'flex-1' });
    const patternInput = h('textarea', { rows: '3', 'aria-label': 'File Pattern', class: 'w-full font-[family-name:var(--mono)] resize-y' });
    (patternInput as any).value = DEFAULT_FILE_PATTERN;

    const insertToken = (token: any) => {
        const s = (patternInput as any).selectionStart ?? (patternInput as any).value.length;
        const e = (patternInput as any).selectionEnd ?? s;
        (patternInput as any).value = (patternInput as any).value.slice(0, s) + token + (patternInput as any).value.slice(e);
        const p = s + token.length;
        patternInput.focus(); (patternInput as any).setSelectionRange(p, p);
    };
    const varList = h('div.tree', { class: 'max-h-[135px] overflow-auto border border-[var(--border)] rounded-[4px] p-1' },
        FILE_PATTERN_VARS.map(([label, token]) => h('button.tree-node', {
            type: 'button',
            title: `Insert ${token}`, draggable: 'true', class: 'cursor-grab',
            onClick: () => insertToken(token),
            onDragstart: (e: any) => { e.dataTransfer.setData('text/plain', token); e.dataTransfer.effectAllowed = 'copy'; }
        }, label)));

    const unbindVariables = actionList(varList);
    const status = h('div.text-text-faint', `${fmtNumber(total)} message(s) match the current search.${metadataScope(lastParams)}`);
    const fill = h('div.progress-fill', { class: 'w-[0%]' });
    // A progressbar, not an anonymous div: an export of tens of thousands of
    // messages is the one long operation in the app, and its state was visual only.
    const barWrap = h('div.progress', {
        style: { display: 'none' },
        role: 'progressbar', 'aria-label': 'Export progress',
        'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': '0'
    }, fill);

    function updateEnabled() {
        const opt = EXPORT_CONTENT_OPTIONS.find(o => o.value === contentSel.value) || EXPORT_CONTENT_OPTIONS[0];
        const server = (toServer as any).checked;
        // My Computer always downloads a single ZIP (the browser's Save dialog
        // chooses the location); Compression only applies to Server export.
        if (!server) compressionSel.value = 'zip';
        compressionSel.disabled = !server;
        const zip = compressionSel.value === 'zip';
        attachCheck.input.disabled = !opt.xml;
        if (!opt.xml) attachCheck.input.checked = false;
        (pwYes as any).disabled = (pwNo as any).disabled = !zip;
        if (!zip) { (pwYes as any).checked = false; (pwNo as any).checked = true; }
        algoSel.disabled = (pwInput as any).disabled = !(zip && (pwYes as any).checked);
        (rootInput as any).disabled = !server;
    }

    // Swing MessageExportPanel layout: a right-aligned label column with its
    // controls, and the file-pattern variable list in a side panel.
    const lbl = (t: any) => h('div', { class: 'text-right whitespace-nowrap self-center' }, t);
    const cell = (...c: any[]) => h('div', { class: 'flex items-center gap-2 flex-wrap' }, ...c);
    const grid = h('div', { class: 'grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-2 items-center' },
        lbl('Content:'), cell(contentSel, encryptCheck.el, attachCheck.el),
        lbl('Compression:'), cell(compressionSel),
        lbl('Password Protect:'), cell(radioLabel(pwYes, 'Yes'), radioLabel(pwNo, 'No'), algoSel),
        lbl('Password:'), cell(pwInput),
        lbl('Export To:'), cell(radioLabel(toServer, 'Server'), radioLabel(toComputer, 'My Computer')),
        lbl('Root Path:'), cell(rootInput, h('span.text-text-faint', { class: 'whitespace-nowrap' }, '/[timestamp].zip')),
        lbl('File Pattern:'), cell(patternInput));

    const dlg = modal({
        title: 'Export Results',
        size: 'wide',
        onClose: () => { aborted = true; unbindVariables(); },
        body: h('div', { class: 'flex flex-wrap gap-[16px]' },
            h('div', { class: 'flex-1 min-w-[234px] flex flex-col gap-2' }, grid, status, barWrap),
            h('div', { class: 'w-full sm:w-[180px] min-w-0 flex flex-col' },
                h('label', { class: 'block mb-0.5' }, 'Variables:'),
                varList)),
        buttons: [
            { label: 'Cancel', onClick: () => { aborted = true; } },
            { label: 'Export', primary: true, onClick: () => { if (!running) runExport(); return false; } }
        ]
    });
    updateEnabled();

    function setDisabled(v: any) {
        for (const c of [contentSel, encryptCheck.input, attachCheck.input, compressionSel, pwYes, pwNo, algoSel, pwInput, toServer, toComputer, rootInput, patternInput]) (c as any).disabled = v;
        const submit = dlg.el.querySelector<HTMLButtonElement>('.modal-foot .btn-primary');
        if (submit) submit.disabled = v;
        if (!v) updateEnabled();
    }
    function progress(done: any) {
        fill.style.width = total ? Math.round((done / total) * 100) + '%' : '0%';
        barWrap.setAttribute('aria-valuenow', String(done));
        status.textContent = `Exporting… ${fmtNumber(done)} / ${fmtNumber(total)}`;
    }

    async function auditExportSuccess(o: any, exportCount: number, rootPath: string) {
        if (exportCount <= 0) return;
        // Completion is still audited if the dialog closed after the export
        // was submitted, but never through a replacement browser session.
        assertSession();
        await api.messages.auditExportSuccess({
            rootPath,
            filePattern: o.pattern,
            exportCount: String(exportCount),
            contentType: o.opt.ct || '',
            encrypted: String(!!o.encryptContent),
            includeAttachments: String(!!o.includeAttachments),
            compressionFormat: o.compression === 'zip' ? 'zip' : '',
            passwordProtected: String(!!o.pwProtect)
        });
    }

    // Stream every export file to `sink(name, content)`; returns counts.
    async function eachFile(sink: any, opt: any, pattern: any, includeAttachments: any) {
        const BATCH = 100;
        let done = 0, files = 0, count = 0;
        for (let off = 0; off < total; off += BATCH) {
            assertActive();
            const rows = await api.messages.search(channelId, { ...lastParams, offset: off, limit: BATCH, includeContent: !opt.xml });
            assertActive();
            for (const m of rows) {
                assertActive();
                count++;
                const base = applyFilePattern(pattern, m, count, channelId);
                if (opt.xml) {
                    const messageId = String(m.messageId);
                    const xml = await api.getXml(`/channels/${channelId}/messages/${messageId}`);
                    assertActive();
                    const attachments = includeAttachments
                        ? await api.messages.attachments(channelId, messageId, true)
                        : [];
                    assertActive();
                    await sink(base, includeAttachments ? xmlWithAttachments(xml, attachments) : xml);
                    files++;
                } else {
                    const cms = connectorMessagesOf(m).filter(cm => opt.dest ? Number(cm.metaDataId) > 0 : Number(cm.metaDataId) === 0);
                    for (const cm of cms) {
                        assertActive();
                        const c = contentOf(cm[opt.key]);
                        if (c == null) continue;
                        await sink(cms.length > 1 ? suffixName(base, cm.metaDataId) : base, c);
                        files++;
                    }
                }
                assertActive();
                done++;
                progress(done);
            }
        }
        return { done, files };
    }

    async function runServerExport(o: any) {
        status.textContent = 'Submitting server export…';
        try {
            const params = { ...lastParams };
            delete params.offset; delete params.limit; delete params.includeContent;
            params.pageSize = 100;
            params.rootFolder = o.rootFolder;
            params.filePattern = o.pattern;
            params.encrypt = o.encryptContent;
            params.includeAttachments = o.includeAttachments;
            if (!o.opt.xml) { params.contentType = o.opt.ct; params.destinationContent = o.opt.dest; }
            if (o.compression === 'zip') {
                params.archiveFormat = 'zip';
                if (o.pwProtect && o.password) { params.password = o.password; params.encryptionType = o.algo.value; }
            }
            // The engine writes every matching message to its filesystem before
            // answering — minutes for a big filter — so no client ceiling.
            const count = toCount(await api.post(`/channels/${channelId}/messages/_export`, null, { params, timeoutMs: null }));
            try {
                await auditExportSuccess(o, count, o.rootFolder);
            } catch (e: any) {
                if (!aborted && currentSession()) {
                    dlg.close();
                    toast(`Messages were exported, but the success audit failed: ${e.message || e}`, 'error');
                }
                return;
            }
            if (aborted || !currentSession()) return;
            dlg.close();
            toast(`Server exported ${fmtNumber(count)} message(s) to ${o.rootFolder}`);
        } catch (e: any) {
            if (aborted || !currentSession()) return;
            toast(`Server export failed: ${e.message}`, 'error');
            running = false; setDisabled(false);
        }
    }

    async function runExport() {
        if (running || aborted || !currentSession()) return;
        try { assertActive(); }
        catch (e: any) { if (!aborted && currentSession()) toast(e.message, 'error'); return; }
        const opt = EXPORT_CONTENT_OPTIONS.find(o => o.value === contentSel.value) || EXPORT_CONTENT_OPTIONS[0];
        const compression = compressionSel.value;
        const pattern = (patternInput as any).value.trim() || DEFAULT_FILE_PATTERN;
        const encryptContent = encryptCheck.input.checked;
        const includeAttachments = attachCheck.input.checked && opt.xml;
        const pwProtect = (pwYes as any).checked && compression === 'zip';
        const algo = ENCRYPTION_ALGORITHMS.find(a => a.value === algoSel.value) || ENCRYPTION_ALGORITHMS[0];
        const password = (pwInput as any).value;
        const server = (toServer as any).checked;
        const rootFolder = (rootInput as any).value.trim();

        if (server && !rootFolder) { toast('Enter a Root Path for server export', 'warn'); return; }

        // My Computer (browser) export.
        if (!server && encryptContent) {
            toast('Content encryption requires "Server" export — the encryption key stays on the server. Switch Export To: Server, or uncheck Encrypt.', 'warn');
            return;
        }
        if (pwProtect && !password) { toast('Enter a password, or turn off Password protect', 'warn'); return; }

        // Claim the operation before auditing. Cancel/close is permanent for
        // this dialog, including while the audit or native picker is pending.
        running = true; setDisabled(true); barWrap.style.display = '';
        try { await api.messages.auditExport({}); assertActive(); }
        catch (e: any) {
            if (aborted || !currentSession()) return;
            toast(`Export audit failed: ${e.message || e}`, 'error');
            running = false; setDisabled(false); barWrap.style.display = 'none';
            return;
        }
        if (server) return runServerExport({ opt, compression, pattern, encryptContent, includeAttachments, pwProtect, algo, password, rootFolder });

        const now = new Date();
        const pad = (n: any) => String(n).padStart(2, '0');
        const archiveName = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}.zip`;
        const buildZip = async () => {
            assertActive();
            const zip = createZip();
            const result = await eachFile((n: any, c: any) => { zip.add(n, c); }, opt, pattern, includeAttachments);
            assertActive();
            if (!result.files) throw new Error('No content of that type found in the results');
            const blob = await zip.generate((pwProtect ? { password, strength: algo.strength } : {}) as any);
            assertActive();
            (buildZip as any).result = result;
            return blob;
        };

        try {
            // My Computer always downloads a single ZIP; the browser's Save
            // dialog (where supported) lets the user choose the location,
            // otherwise it goes to the default download folder.
            await saveFile(archiveName, 'application/zip', buildZip, assertActive);
            // buildZip.result is unset if the user cancelled the Save dialog.
            if ((buildZip as any).result) {
                const r = (buildZip as any).result;
                try {
                    await auditExportSuccess({ opt, compression: 'zip', pattern, encryptContent, includeAttachments, pwProtect }, r.done, 'My Computer');
                } catch (e: any) {
                    if (!aborted && currentSession()) {
                        dlg.close();
                        toast(`Messages were exported, but the success audit failed: ${e.message || e}`, 'error');
                    }
                    return;
                }
                if (aborted || !currentSession()) return;
                dlg.close();
                toast(`Exported ${fmtNumber(r.files)} file(s) from ${fmtNumber(r.done)} message(s)`);
            } else {
                if (aborted || !currentSession()) return;
                running = false; setDisabled(false); barWrap.style.display = 'none';
            }
        } catch (e: any) {
            if (aborted || !currentSession()) return;
            if (e && e.message === 'cancelled') { toast('Export cancelled', 'warn'); dlg.close(); }
            else { toast(`Export failed: ${e.message}`, 'error'); running = false; setDisabled(false); barWrap.style.display = 'none'; }
        }
    }
}

/* ---- the view --------------------------------------------------------------------- */

/* Multi-select status filter — the Swing browser's status checkboxes (any
   combination). A compact dropdown trigger opens a checklist; buildParams()
   emits one `status=` query param per selected status. */
const STATUS_FILTER_ORDER = ['RECEIVED', 'TRANSFORMED', 'FILTERED', 'QUEUED', 'SENT', 'ERROR', 'PENDING'];

function Field({ label, children }: any) {
    return <div className="field"><label>{label}</label>{children}</div>;
}

export function MessagesView({ params, query }: any) {
    const channelId = params.channelId;
    const targetMessageId = messageIdString(query.messageId);
    const invalidTarget = query.messageId != null && !targetMessageId;
    const pendingTargetRef = useRef(targetMessageId);

    /* ---- search-engine state ------------------------------------------------
       Search is an explicit command, so its cursor lives in refs the commands
       mutate synchronously; the render-relevant results mirror into state.
       searchRef re-points to this render's runSearch so dialogs and context
       menus (which outlive the render that opened them) always call a fresh
       closure. */
    const offsetRef = useRef(0);
    const limitRef = useRef(Number(getPref('messagePageSize')) || PREF_DEFAULTS.messagePageSize);
    const totalRef = useRef<any>(null);   // full match count — null until counted (lazy) or auto-resolved on the last page
    const lastParamsRef = useRef<any>({});
    // The displayed rows and every result operation share one successful search.
    const resultRef = useRef<any>(null);
    const viewMounted = useRef(true);
    const searchPendingRef = useRef(false);
    const searchRef = useRef<any>(null);
    // Latest selection mirror: async detail loads guard against a stale row, and
    // task-pane buttons resolve their target at execution time.
    const selectedRef = useRef<any>(null);
    const selectionMenu = useRef<HTMLElement | null>(null);
    const cancelPendingDetail = useRef<(() => void) | null>(null);
    const reprocessGenRef = useRef(0);
    const pendingEdits = useRef(new Set<string>());
    const pendingRemovals = useRef(new Set<string>());
    const [removingMessages, setRemovingMessages] = useState(0);
    const textSearchColumnsRef = useRef<string[]>([]);
    const phiEnabledRef = useRef(false);
    const metaDataReadyRef = useRef(!channelId);
    const metaDataLoadGenRef = useRef(0);
    const metaDataLoadRef = useRef<Promise<boolean> | null>(null);
    const channelNameRef = useRef(channelId);

    // The Dashboard, quick selector and Advanced dialog share one staged filter.
    const [adv, setAdv] = useState<any>(() => {
        const criteria = defaultAdvancedCriteria();
        if (!targetMessageId && query.metaDataId != null && query.metaDataId !== '') {
            return { ...criteria, includedMetaDataIds: [Number(query.metaDataId)] };
        }
        return criteria;
    });
    const advOn = advIsActive(adv);

    /* ---- criteria state ---- */
    const [dates, setDates] = useState(emptyDateRange);
    const [statusSel, setStatusSel] = useState(() => new Set());
    const [textSearch, setTextSearch] = useState('');
    const [regexSupported, setRegexSupported] = useState(false);
    const [textRegex, setTextRegex] = useState(false);
    const [pageSize, setPageSize] = useState(() => String(Number(getPref('messagePageSize')) || PREF_DEFAULTS.messagePageSize));
    const [searchSummary, setSearchSummary] = useState('Current Search: (none — press Search)');
    const [criteriaCollapsed, setCriteriaCollapsed] = useState(false);
    const [filtersOpen, setFiltersOpen] = useState(false);

    /* ---- results + table state ---- */
    const [connectors, setConnectors] = useState([] as any[]);
    const [channelName, setChannelName] = useState(channelId);
    usePaletteContext({
        kind: 'channel', surface: 'messages',
        channelIds: channelId ? [channelId] : [],
        channels: channelId ? [{ id: channelId, name: channelName }] : []
    });
    /* Every channel, for the picker. The browser is reachable without one — the
       bare /messages route — and the picker is how you choose. */
    const [channelList, setChannelList] = useState([] as any[]);
    const [metaDataColumns, setMetaDataColumns] = useState([] as any[]);
    const [metaDataReady, setMetaDataReady] = useState(!channelId);
    const [metaDataError, setMetaDataError] = useState<string | null>(null);
    const [messages, setMessages] = useState([] as any[]);
    const [searching, setSearching] = useState(!!channelId && !invalidTarget);
    const [searchError, setSearchError] = useState<string | null>(invalidTarget ? 'Search not run. Check the message ID.' : null);
    // shown: null = no search has completed yet (blank counts label, legacy
    // parity) — distinct from a completed search with zero rows ('No results').
    const [pager, setPager] = useState<any>({ offset: 0, shown: null, total: null, hasNext: false });
    const [countBusy, setCountBusy] = useState(false);
    const [sort, setSort] = useState<any>({ key: 'id', dir: -1 });   // newest first by default
    const [expandedIds, setExpandedIds] = useState(() => new Set());
    const [allExpanded, setAllExpanded] = useState(false);
    const [selected, setSelected] = useState<any>(null);             // {m, metaDataId}
    const [detail, setDetail] = useState<any>(invalidTarget
        ? { status: 'error', error: 'Invalid message ID.' } : { status: 'empty' });

    /* ---- compare state ------------------------------------------------------
       The anchor lives in core/compare.js (it has to survive this view and be
       resettable by non-React code — the api layer clears it when the session
       dies), so this is a mirror kept in step with its event. The open pair is
       local: the overlay is a component, not a route, so navigating away
       unmounts it and releases the content it holds. */
    const [anchor, setAnchor] = useState<any>(() => getAnchor());
    const [comparePair, setComparePair] = useState<any>(null);
    const stageRequest = useRef(0);
    useEffect(() => on('compare:changed', () => setAnchor(getAnchor())), []);
    // The stage currently on screen in the detail pane, as a reference — what the
    // task-rail buttons act on. Mirrored into a ref for handlers that outlive the
    // render that created them.
    const activeStageRef = useRef<any>(null);
    const [activeStage, setActiveStage] = useState<any>(null);
    /* Compare BY VALUE, not identity. refFromConnectorMessage mints a fresh
       object on every call and <DetailTabs>'s effect calls it on every render
       (its `current` def is rebuilt each time), so storing the new object would
       re-render, which re-runs that effect, which stores another new object —
       React caps the runaway at 50 nested updates and logs "Maximum update
       depth exceeded" on every message selection. Bailing out when the
       reference means the same stage stops the cycle at the source. */
    const onActiveStage = useCallback((ref: any) => {
        activeStageRef.current = ref;
        setActiveStage((prev: any) => (sameStageRef(prev, ref) ? prev : ref));
    }, []);

    /* Column visibility (persisted separately from the manager, matching the
       legacy webadmin-msg-columns store — `def` flags are the fallback). */
    const [columnVis, setColumnVis] = useState(() => {
        try { return JSON.parse(localStorage.getItem('webadmin-msg-columns') || '{}'); } catch { return {}; }
    });
    const saveColumnVis = (v: any) => { try { localStorage.setItem('webadmin-msg-columns', JSON.stringify(v)); } catch { /* private mode */ } };
    const isVisible = (c: any, vis: any) => (c.key in vis) ? !!vis[c.key] : !!c.def;

    // Column order + widths (resizable / reorderable, persisted), like the
    // dashboard. Visibility stays with columnVis above; the manager owns only
    // order + widths. columnsRev bumps after manager mutations to re-render.
    const mgrRef = useRef<any>(null);
    if (!mgrRef.current) mgrRef.current = createColumnManager('messages', MSG_COL_WIDTHS);
    const mgr = mgrRef.current;
    const [columnsRev, setColumnsRev] = useState(0);

    const allCols = useMemo(() => buildColumns(channelName, metaDataColumns), [channelName, metaDataColumns]);
    const channelNames = useMemo(() => new Map(channelList.map((c: any): [string, string] => [c.id, c.name])), [channelList]);
    const visibleCols = useMemo(() => {
        const present = allCols.filter(c => isVisible(c, columnVis));
        return mgr.order(present.map(c => c.key)).map((k: any) => present.find(c => c.key === k));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allCols, columnVis, columnsRev]);

    const sortedMessages = useMemo(() => {
        const col = allCols.find(c => c.key === sort.key);
        if (!col) return messages;
        return [...messages].sort((a: any, b: any) => {
            const va = col.sort(a), vb = col.sort(b);
            return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
        });
    }, [messages, sort, allCols]);

    /* ---- params + summary (built from the live criteria at search time) ---- */

    function buildParams(dateParams: Record<string, string>, text: string) {
        const params: any = { ...dateParams };
        if (statusSel.size) params.status = [...statusSel];
        if (text) {
            params.textSearch = text;
            if (textRegex) params.textSearchRegex = true;
        }
        if (adv.includedMetaDataIds) params.includedMetaDataId = adv.includedMetaDataIds;
        else if (adv.excludedMetaDataIds) params.excludedMetaDataId = adv.excludedMetaDataIds;

        /* ---- advanced criteria (same query params on GET /messages, GET
           /messages/count, DELETE /messages and POST /messages/_reprocess) ---- */
        for (const key of ['minMessageId', 'maxMessageId', 'minOriginalId', 'maxOriginalId',
            'minImportId', 'maxImportId', 'minSendAttempts', 'maxSendAttempts']) {
            const value = String(adv[key]).trim();
            if (value !== '') params[key] = value;
        }
        if (adv.serverId.trim()) params.serverId = adv.serverId.trim();
        if (adv.error) params.error = true;
        if (adv.attachment) params.attachment = true;
        for (const cs of adv.contentSearches) {
            if (!cs.text) continue;
            (params[cs.type] = params[cs.type] || []).push(cs.text);
        }
        for (const ms of adv.metaDataSearches) {
            if (!ms.column) continue;
            // "COLUMN OPERATOR value" — MetaDataSearchParamConverterProvider format.
            const key = ms.ignoreCase ? 'metaDataCaseInsensitiveSearch' : 'metaDataSearch';
            (params[key] = params[key] || []).push(`${ms.column} ${ms.operator} ${ms.value}`);
        }
        return params;
    }

    // Keep a Dashboard selection visible even if connector names couldn't load.
    const included: number[] | null = adv.includedMetaDataIds;
    const connectorOptions = [...connectors];
    for (const id of included ?? []) {
        if (!connectors.some(c => c.metaDataId === id)) connectorOptions.push({ metaDataId: id, name: 'Unknown connector' });
    }
    const connectorVal = included?.length === 1 ? String(included[0])
        : included || adv.excludedMetaDataIds ? 'custom' : '';

    function selectConnector(value: string) {
        setAdv({
            ...adv,
            includedMetaDataIds: value === '' ? null : [Number(value)],
            excludedMetaDataIds: null
        });
    }

    function describeConnectors() {
        const nameOf = (id: any) => {
            const c = connectors.find(x => String(x.metaDataId) === String(id));
            return c ? c.name : `Id ${id}`;
        };
        if (adv.includedMetaDataIds) return adv.includedMetaDataIds.length ? adv.includedMetaDataIds.map(nameOf).join(', ') : '(none)';
        if (adv.excludedMetaDataIds) return `all except ${adv.excludedMetaDataIds.map(nameOf).join(', ')}`;
        return '(any)';
    }

    /* Human-readable "Current Search" summary (Swing's labeled box) rather than a
       raw key=value dump. Statuses / Date Range / Connectors always show (with
       "(any)"); the rest appear only when set. */
    function describeSearch(dateParams: Record<string, string>, text: string) {
        const range = (lo: any, hi: any) => {
            lo = String(lo ?? '').trim(); hi = String(hi ?? '').trim();
            if (lo && hi) return `${lo}–${hi}`;
            if (lo) return `≥ ${lo}`;
            if (hi) return `≤ ${hi}`;
            return null;
        };
        const dt = (v?: string) => v ? v.slice(0, 16).replace('T', ' ') : '(any)';
        const parts: any[] = [];
        parts.push(`Statuses: ${statusSel.size ? [...statusSel].join(', ') : '(any)'}`);
        parts.push(`Date Range: ${dt(dateParams.startDate)} to ${dt(dateParams.endDate)}`);
        if (text) parts.push(`Text Search: "${text}"${textRegex ? ' (regex)' : ''}`);
        parts.push(`Connectors: ${describeConnectors()}`);
        let r: any;
        if ((r = range(adv.minMessageId, adv.maxMessageId))) parts.push(`Message Id: ${r}`);
        if ((r = range(adv.minOriginalId, adv.maxOriginalId))) parts.push(`Original Id: ${r}`);
        if ((r = range(adv.minImportId, adv.maxImportId))) parts.push(`Import Id: ${r}`);
        if (adv.serverId.trim()) parts.push(`Server Id: ${adv.serverId.trim()}`);
        if ((r = range(adv.minSendAttempts, adv.maxSendAttempts))) parts.push(`Send Attempts: ${r}`);
        for (const cs of adv.contentSearches) {
            if (!cs.text) continue;
            const label = (CONTENT_SEARCH_TYPES.find(t => t.value === cs.type) || {}).label || cs.type;
            parts.push(`${label} contains "${cs.text}"`);
        }
        for (const ms of adv.metaDataSearches) {
            if (!ms.column) continue;
            parts.push(`${ms.column} ${ms.operator} ${ms.value}${ms.ignoreCase ? ' (ignore case)' : ''}`);
        }
        if (adv.attachment) parts.push('Has Attachment');
        if (adv.error) parts.push('Has Error');
        return parts.join(' · ');
    }

    /* ---- search (explicit command) ---- */

    function loadMetaDataColumns(): Promise<boolean> {
        if (!channelId || metaDataReadyRef.current) return Promise.resolve(true);
        // Bootstrap and explicit searches share discovery, so an older response
        // cannot overwrite a successful retry or strand a search waiting on it.
        if (metaDataLoadRef.current) return metaDataLoadRef.current;
        const gen = ++metaDataLoadGenRef.current;
        const load = (async () => {
            try {
                const cols = (await api.channels.metaDataColumns(channelId)).filter(c => c && c.name);
                if (gen !== metaDataLoadGenRef.current) return false;
                setMetaDataColumns(cols);
                textSearchColumnsRef.current = cols.filter(col => col.type === 'STRING').map(col => String(col.name));
                phiEnabledRef.current = cols.some(col => String(col.name).toLowerCase() === 'patient_id');
                metaDataReadyRef.current = true;
                setMetaDataReady(true);
                setMetaDataError(null);
                return true;
            } catch (e: any) {
                if (gen !== metaDataLoadGenRef.current) return false;
                const error = String(e.message || e);
                metaDataReadyRef.current = false;
                setMetaDataReady(false);
                setMetaDataError(error);
                toast(`Failed to load channel metadata: ${error}`, 'error');
                return false;
            }
        })().finally(() => {
            if (gen === metaDataLoadGenRef.current) metaDataLoadRef.current = null;
        });
        metaDataLoadRef.current = load;
        return load;
    }

    // Search responses can resolve out of order (a slow page-1 landing after a
    // fast page-2); only the newest issued search may write results.
    const searchGenRef = useRef(0);
    const searchWarningRef = useRef<AbortController | null>(null);

    async function runSearch(resetOffset: any, { automatic = false, refresh = false, offset = offsetRef.current, afterWrite = false }: any = {}) {
        if (!channelId) return;
        // Swing accepts a three-digit page size, applied only on a new search.
        // Validate before invalidating the active search or requesting metadata.
        const dateParams = resetOffset ? calendarRange(dates) : {};
        const invalidSize = resetOffset && (!/^\d{1,3}$/.test(pageSize) || Number(pageSize) < 1);
        if (invalidSize || !dateParams) {
            if (afterWrite && resultRef.current) return runSearch(false, { offset: 0, afterWrite });
            const error = invalidSize ? 'Page size must be a whole number from 1 to 999.'
                : 'Start date cannot be after the end date.';
            // Bootstrap is finished even when validation prevents its first search.
            if (automatic && searchGenRef.current === 0) {
                setSearching(false);
                setSearchError(invalidSize ? 'Search not run. Enter a page size from 1 to 999.' : `Search not run. ${error}`);
            }
            toast(error, 'error');
            return;
        }
        // Text typed during discovery belongs to the next explicit search.
        const text = automatic ? '' : textSearch.trim();
        // Compare the submitted fields before discovery adds metadata and a message ID boundary.
        // Paging keeps the criteria of the last successful search.
        const criteria = resetOffset ? buildParams(dateParams, text) : null;
        const criteriaKey = resetOffset ? JSON.stringify([criteria, Number(pageSize)]) : resultRef.current?.criteriaKey;
        const repeatRefresh = refresh && criteriaKey === resultRef.current?.criteriaKey;
        const repeatAfterWrite = afterWrite && text === lastParamsRef.current.textSearch
            && textRegex === !!lastParamsRef.current.textSearchRegex;
        if (resetOffset && text && !repeatRefresh && !repeatAfterWrite && getPref('textSearchWarning') !== false) {
            // A write must refresh the displayed result even when another search is staged.
            if (afterWrite && resultRef.current) return runSearch(false, { offset: 0, afterWrite });
            if (searchWarningRef.current) return;
            const controller = new AbortController();
            searchWarningRef.current = controller;
            const approved = await confirmTextSearch(textRegex, controller.signal);
            searchWarningRef.current = null;
            if (!approved || controller.signal.aborted) return;
        }
        const gen = ++searchGenRef.current;
        searchPendingRef.current = true;
        setSearching(true);
        setSearchError(null);
        // A navigation target positions the opening page; it never becomes a
        // search filter. Explicit Search/Refresh supersedes that navigation.
        const openingTarget = automatic ? pendingTargetRef.current : null;
        if (!automatic) {
            pendingTargetRef.current = null;
            if (resetOffset && query.messageId != null) {
                history.replaceState(history.state, '', routeUrl(`/messages/${encodeURIComponent(channelId)}`));
            }
        }
        const params = openingTarget ? {} : structuredClone(criteria ?? lastParamsRef.current);
        // An empty inclusion list has no query-parameter representation. The
        // engine treats its omission as unrestricted, so resolve it locally.
        const emptyConnectorSelection = Array.isArray(params.includedMetaDataId) && !params.includedMetaDataId.length;
        const candidate = {
            params,
            criteriaKey,
            emptyConnectorSelection,
            offset: resetOffset ? 0 : offset,
            limit: resetOffset ? Number(pageSize) : limitRef.current,
            summary: openingTarget ? 'Current Search: All messages'
                : resetOffset ? `Current Search: ${describeSearch(dateParams, text)}` : resultRef.current?.summary,
            total: resetOffset || afterWrite ? null : totalRef.current
        };
        try {
            if (!metaDataReadyRef.current && !await loadMetaDataColumns()) {
                if (gen === searchGenRef.current) setSearchError('Search could not start. Channel metadata failed to load. Try Search again.');
                return;
            }
            if (gen !== searchGenRef.current) return;
            // Discovery may have completed during this search, before React renders the columns.
            if (resetOffset && params.textSearch && textSearchColumnsRef.current.length) {
                params.textSearchMetaDataColumn = textSearchColumnsRef.current;
                candidate.summary += metadataScope(params);
            }
            // Swing suppresses only the search it runs automatically while opening the
            // channel browser. A user-submitted search is audited even when it first has
            // to recover from a failed metadata-column load.
            const auditQuery = !!resetOffset && phiEnabledRef.current && !automatic;
            // Swing bounds an unbounded search at the engine's current message ID.
            // Keep that bound for every result operation, excluding later arrivals.
            if (!emptyConnectorSelection && candidate.params.maxMessageId == null) {
                const maximum = await api.messages.maxMessageId(channelId);
                if (maximum == null || !/^\d+$/.test(String(maximum)) || (typeof maximum === 'number' && !Number.isSafeInteger(maximum))) {
                    throw new Error('Unable to determine the current message ID boundary');
                }
                candidate.params.maxMessageId = String(maximum);
            }
            if (gen !== searchGenRef.current) return;
            // Engine pages are ordered by descending message ID. Count through
            // the target (inclusive), not ID differences: deleted IDs leave gaps.
            // Keep this positioning range out of the result/search criteria.
            const targetOffset = async () => {
                if (!openingTarget || BigInt(openingTarget) >= BigInt(candidate.params.maxMessageId)) return 0;
                const raw: any = await api.messages.count(channelId, {
                    maxMessageId: candidate.params.maxMessageId, minMessageId: openingTarget
                });
                const value = raw && typeof raw === 'object' ? raw.long ?? raw.int ?? raw.integer : raw;
                const count = Number(value);
                const position = Math.floor(Math.max(0, count - 1) / candidate.limit) * candidate.limit;
                if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(count) || position > 2147483647) {
                    throw new Error('Unable to determine the message page');
                }
                return position;
            };
            if (openingTarget) {
                candidate.offset = await targetOffset();
                if (gen !== searchGenRef.current) return;
            }
            // Fetch one extra row to learn whether a next page exists, instead of
            // paying for a COUNT on every search (Swing's lazy-count model).
            const search = emptyConnectorSelection ? []
                : api.messages.search(channelId, { ...candidate.params, offset: candidate.offset, limit: candidate.limit + 1 });
            // Swing starts loading the page and immediately audits the submitted
            // filter. Do not wait for the result: failed and superseded searches
            // are still PHI queries initiated by the user.
            if (auditQuery) {
                const attributes: Record<string, string> = {
                    channel: `Channel[id=${channelId},name=${channelNameRef.current}]`,
                    filter: JSON.stringify(candidate.params)
                };
                for (const key of ['metaDataSearch', 'metaDataCaseInsensitiveSearch']) {
                    for (const criterion of api.asList(candidate.params[key])) {
                        const match = String(criterion).match(/^PATIENT_ID\s*=\s*(.*)$/i);
                        if (match) attributes.patientId = match[1];
                    }
                }
                api.messages.auditQueriedPHI(attributes).catch((e: any) =>
                    toast(`Unable to audit queried PHI: ${e.message || e}`, 'error'));
            }
            let rows = await search;
            if (gen !== searchGenRef.current) return;   // superseded by a newer search
            const isTarget = (m: any) => String(m?.messageId) === openingTarget && String(m?.channelId) === String(channelId);
            if (openingTarget && !rows.slice(0, candidate.limit).some(isTarget)) {
                // Pruning between count and fetch can move the target to another
                // page. Reposition once within the same arrival boundary.
                const correctedOffset = await targetOffset();
                if (gen !== searchGenRef.current) return;
                if (correctedOffset !== candidate.offset) {
                    candidate.offset = correctedOffset;
                    rows = await api.messages.search(channelId, { ...candidate.params, offset: candidate.offset, limit: candidate.limit + 1 });
                    if (gen !== searchGenRef.current) return;
                }
            }
            const list = rows.filter(m => m && typeof m === 'object');
            const hasNext = list.length > candidate.limit;
            if (hasNext) list.pop();   // drop the probe row
            // Last (or empty) page → the total is known for free; no COUNT needed.
            if (!hasNext) candidate.total = candidate.offset + list.length;
            // Commit the completed search as one snapshot. A failed replacement
            // leaves rows, filter, cursor, summary, and count together.
            resultRef.current = candidate;
            offsetRef.current = candidate.offset;
            limitRef.current = candidate.limit;
            totalRef.current = candidate.total;
            lastParamsRef.current = candidate.params;
            setSearchSummary(candidate.summary);
            const previous = selectedRef.current;
            clearSelection();
            // Destinations expanded by default, matching the Swing browser.
            const exp = new Set();
            for (const m of list) {
                if (connectorMessagesOf(m).some(cm => Number(cm.metaDataId) > 0)) exp.add(String(m.messageId));
            }
            setExpandedIds(exp);
            setAllExpanded(true);
            setMessages(list);
            setPager({ offset: offsetRef.current, shown: list.length, total: totalRef.current, hasNext });
            if (previous && repeatRefresh) {
                const retained = list.find(m => String(m.messageId) === String(previous.m.messageId));
                if (retained && connectorMessageOf(retained, previous.metaDataId)) {
                    selectMessage(retained, previous.metaDataId, 'keyboard');
                }
            }
            const targetId = pendingTargetRef.current;
            if (targetId) {
                const target = list.find(m => String(m.messageId) === targetId && String(m.channelId) === String(channelId));
                if (target && sourceOf(target)) {
                    pendingTargetRef.current = null;
                    selectMessage(target, 0);
                } else {
                    setDetail({ status: 'error', error: `Message ${targetId} could not be located in the current results.` });
                }
            }
        } catch (e: any) {
            if (gen !== searchGenRef.current) return;   // superseded — its results are on screen
            setSearchError(resetOffset ? 'Search failed. Try Search again.' : 'Search failed.');
            toast(`Search failed: ${e.message}`, 'error');
        } finally {
            if (gen === searchGenRef.current) {
                searchPendingRef.current = false;
                setSearching(false);
            }
        }
    }
    searchRef.current = runSearch;

    function goToPage(offset: number) {
        // Only paging is paused: post-write refreshes must still supersede a
        // pending request that may contain rows from before the write.
        if (searchPendingRef.current) return;
        runSearch(false, { offset });
    }

    /* The total match count is resolved lazily (Swing's Count button): a COUNT is
       expensive on large tables, so we don't run one on every search. */
    function captureResult() {
        const result = resultRef.current;
        const gen = searchGenRef.current;
        const assertCurrent = () => {
            if (!result || result !== resultRef.current || gen !== searchGenRef.current || searchPendingRef.current) {
                throw new Error('Search changed or is still loading. Wait for results and try the action again.');
            }
        };
        assertCurrent();
        return { result, assertCurrent };
    }

    async function ensureTotal(snapshot = captureResult()) {
        const { result, assertCurrent } = snapshot;
        assertCurrent();
        if (result.total != null) return result.total;
        const n = toCount(await api.messages.count(channelId, result.params));
        assertCurrent();
        result.total = totalRef.current = n;
        return n;
    }
    async function doCount() {
        if (searchPendingRef.current || !resultRef.current) return;
        const gen = searchGenRef.current;
        setCountBusy(true);
        let n;
        try { n = await ensureTotal(); }
        catch (e: any) {
            if (gen === searchGenRef.current) toast(`Count failed: ${e.message}`, 'error');
            return;
        }
        finally { setCountBusy(false); }
        if (gen !== searchGenRef.current) return;   // superseded — the newer search owns the pager
        setPager((p: any) => ({ ...p, total: n }));
    }

    /* ---- selection + detail ---- */

    function invalidateSelection() {
        cancelPendingDetail.current?.();
        // A pending refresh may remove or replace this exact row while the
        // menu is open. Invalidate its children and bulk commands together.
        if (selectionMenu.current?.isConnected) closeContextMenu();
        selectionMenu.current = null;
    }

    function clearSelection() {
        invalidateSelection();
        selectedRef.current = null;
        setSelected(null);
        setDetail({ status: 'empty' });
        onActiveStage(null);
    }

    function selectMessage(m: any, metaDataId: number, source: 'pointer' | 'move' | 'keyboard' = 'pointer', retry = false) {
        const previous = selectedRef.current;
        // Reopening the same row's pointer menu must not invalidate a pending
        // Edit and Send while its duplicate invocation is suppressed.
        if (previous?.m === m && previous.metaDataId === metaDataId && detailRef.current.status !== 'error'
            && (source !== 'pointer' || pendingEdits.current.has(`${m.messageId}:${metaDataId}`))) {
            if (retry && detailRef.current.message?.__attachmentsError && !previous.retryingAttachments) {
                void retryAttachments(previous, detailRef.current);
            }
            return;
        }
        invalidateSelection();
        selectedRef.current = { m, metaDataId };
        setSelected({ m, metaDataId });
        // The detail pane is about to change what it's showing; the compare tasks
        // must not keep acting on the stage that is on its way out.
        onActiveStage(null);
        // The parent (source) row is a placeholder when the source connector
        // message isn't in the result (e.g. a destination-only status filter):
        // there's no connector in context, so show nothing rather than fetching
        // the full message and rendering its source — matching the Swing browser.
        if (Number(metaDataId) === 0 && !sourceOf(m)) setDetail({ status: 'empty' });
        else selectedRef.current.detail = showDetail(m, metaDataId, source);
    }

    // Keep loaded content and its PHI audit intact. Only the attachment list failed.
    async function retryAttachments(selection: any, previous: any) {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        selection.retryingAttachments = true;
        const message = { ...previous.message };
        setDetail({ ...previous, message: { ...message, __attachmentsLoading: true } });
        try {
            message.__attachments = await api.messages.attachments(channelId, selection.m.messageId);
            message.__attachmentsRetried = true;
            delete message.__attachmentsError;
        } catch (e: any) {
            message.__attachmentsError = String(e.message || e);
        } finally {
            selection.retryingAttachments = false;
        }
        try { assertSession(); } catch { return; }
        if (selectedRef.current === selection) setDetail({ ...previous, message });
    }

    async function showDetail(row: any, metaDataId: number, source: 'pointer' | 'move' | 'keyboard') {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        // The selection object is unique per click: A -> B -> A must not let
        // the first A request replace the last, even when both use the same row.
        const selection = selectedRef.current;
        setDetail({ status: 'loading' });
        const isCurrentSelection = () => {
            try { assertSession(); } catch { return false; }
            return selectedRef.current === selection;
        };
        // Keep selection and the loading state immediate. Coalesce held arrows
        // before hitting detail, attachments and the engine's PHI audit endpoint.
        // Resolve cancelled waits so a dependent Send/Reprocess can also exit.
        if (source === 'move') {
            await new Promise<void>(resolve => {
                const done = () => { cancelPendingDetail.current = null; resolve(); };
                const timer = window.setTimeout(done, 75);
                cancelPendingDetail.current = () => { window.clearTimeout(timer); done(); };
            });
            if (!isCurrentSelection()) return;
        }
        let message: any;
        try {
            message = await loadMessageDetail(channelId, row.messageId);
            if (!connectorMessageOf(message, metaDataId)) {
                throw new Error(`Connector ${metaDataId} is unavailable for message ${row.messageId}.`);
            }
        } catch (e: any) {
            if (!isCurrentSelection()) return;
            const error = `Failed to load message content: ${e.message || e}`;
            if (source === 'pointer') toast(error, 'error');
            setDetail({ status: 'error', error });
            return;
        }
        if (!isCurrentSelection()) return; // row or connector changed while loading
        try {
            const attachments = await api.messages.attachments(channelId, row.messageId);
            message.__attachments = Array.isArray(attachments) ? attachments : [];
        } catch (e: any) {
            if (!isCurrentSelection()) return;
            message.__attachments = [];
            message.__attachmentsError = String(e.message || e);
            if (source === 'pointer') toast(`Failed to load attachments: ${e.message || e}`, 'error');
        }
        if (!isCurrentSelection()) return;
        setDetail({ status: 'ready', message, metaDataId });
        if (phiEnabledRef.current) {
            const connector = connectorMessagesOf(message)
                .find(cm => Number(cm.metaDataId) === Number(metaDataId));
            if (connector) {
                api.messages.auditAccessedPHI({
                    patientId: String(metaOfCm(connector, 'PATIENT_ID') || ''),
                    channel: `Channel[id=${channelId},name=${channelNameRef.current}]`,
                    messageId: String(connector.messageId ?? message.messageId)
                }).catch((e: any) => toast(`Unable to audit accessed PHI: ${e.message || e}`, 'error'));
            }
        }
        return message;
    }

    /* Detail pane height: the global .split-handle mutates style.height directly
       during drags, so React never renders the height — a layout effect applies
       the 36px collapsed strip / restored expanded height only on transitions,
       preserving the user-dragged height across selections (legacy parity). */
    // Latest detail mirror, for menus built outside the render that loaded it
    // (the compare stage submenu asks what the open message actually stored).
    const detailRef = useRef<any>(detail);
    detailRef.current = detail;

    /* ---- table interactions ---- */

    function toggleAll() {
        const next = !allExpanded;
        if (!next && selectedRef.current?.metaDataId > 0) clearSelection();
        setAllExpanded(next);
        const exp = new Set();
        if (next) for (const m of messages) {
            if (connectorMessagesOf(m).some(cm => Number(cm.metaDataId) > 0)) exp.add(String(m.messageId));
        }
        setExpandedIds(exp);
    }

    function openColumnMenu(e: { clientX: number; clientY: number }, actions: MenuEntry[] = []) {
        const items: MenuEntry[] = allCols.map(c => ({
            label: (isVisible(c, columnVis) ? '✓  ' : '    ') + c.label,
            disabled: visibleCols.length <= 1 && isVisible(c, columnVis),
            onClick: () => setColumnVis((vis: any) => {
                const next = { ...vis, [c.key]: !isVisible(c, vis) };
                saveColumnVis(next);
                return next;
            })
        }));
        if (actions.length) items.push('-', ...actions);
        items.push('-', { label: 'Restore Default', onClick: () => { saveColumnVis({}); setColumnVis({}); } });
        contextMenu(e.clientX, e.clientY, items);
    }

    /* ---- compare ------------------------------------------------------------
       Two entry points. From a content tab we already hold the loaded connector
       message, so the reference is exact. From a row we may not — the search
       results carry no content — so the stage submenu offers what the loaded
       detail knows and the choice is validated against a FRESH fetch, which is
       also what tells us whether the content is still there. */

    // The connector message currently loaded in the detail pane, when it is the
    // one being asked about. The only stored-stage knowledge available without
    // going back to the engine.
    function loadedConnectorMessage(row: any, metaDataId: any) {
        const d = detailRef.current;
        if (!d || d.status !== 'ready') return null;
        if (String(d.message?.messageId) !== String(row.messageId)) return null;
        return connectorMessagesOf(d.message).find(cm => Number(cm.metaDataId) === Number(metaDataId)) || null;
    }

    function takeAnchor(ref: any) {
        ++stageRequest.current;
        selectForCompare(ref);
    }

    /* These guards use cornerToast rather than toast(msg,'warn'): they answer a
       mis-click ("you picked the same content twice"), and the app's warn
       notification is an acknowledge-to-dismiss dialog, which would land on top
       of the row the user was aiming at and have to be dismissed before they
       could correct themselves. Engine failures below still use toast(). */
    function offerCandidate(ref: any) {
        ++stageRequest.current;
        const result = proposeCompare(ref);
        if (result === 'none') { cornerToast('Select content for compare first', 'warn'); return; }
        // Diffing content against itself is never the question being asked, so
        // this stops before the modal rather than after it.
        if (result === 'same') { cornerToast('Same content already selected for compare', 'warn'); return; }
        openCompareConfirm();
    }

    /* The confirm step. Titled for content, not messages: two stages of ONE
       message is a first-class case (what did the transformer change?), and
       "compare these two messages" would read as a mistake there. */
    function openCompareConfirm() {
        const left = getAnchor();
        const right = getPending();
        if (!left || !right) return;
        // The confirmation is removed before the diff can close. Return to
        // the original stage, row or task instead of its Compare button.
        const restoreFocus = rememberOpener();
        let confirmed = false;
        const sideRow = (side: any, ref: any, tone: any) => h('div.compare-confirm-row',
            h('span', { class: 'tag ' + tone }, side),
            h('span.mono', describeRef(ref)));
        modal({
            title: 'Compare selected content?',
            body: h('div',
                sideRow('Left', left, 'accent'),
                sideRow('Right', right, 'amber'),
                /* Same CHANNEL and message: ids are a per-channel sequence, so
                   comparing message 5 of two channels is not one message's pipeline. */
                sameMessage(left, right)
                    ? h('div.compare-confirm-note', 'Two stages of the same message — this traces what the pipeline changed.')
                    : null),
            /* Cancel, Esc and a click on the scrim all land here, and all mean the
               same thing: drop the SECOND selection, keep the anchor — the usual
               reason to back out is having picked the wrong second side. */
            onClose: () => {
                if (confirmed) return;
                cancelPending();
                toast('Cancelled — second selection discarded');
            },
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Compare', primary: true, onClick: () => {
                        confirmed = true;
                        const pair = confirmCompare();
                        if (pair) setComparePair({ ...pair, restoreFocus });
                    }
                }
            ]
        });
    }

    /* Row-menu path: resolve the stage against a fresh fetch. Deliberately not
       cached — the message may have been reprocessed or pruned since it was
       listed, and the engine re-checks authorization on every read. */
    async function pickRowStage(row: any, metaDataId: any, contentType: any, mode: any) {
        // The menu closes before this fetch completes. Moving to a different
        // connector or making a newer choice must supersede this one.
        const selection = selectedRef.current;
        if (selection?.m !== row || selection.metaDataId !== metaDataId) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        const generation = ++stageRequest.current;
        const previousAnchor = getAnchor();
        const current = () => {
            try { assertSession(); } catch { return false; }
            return viewMounted.current && generation === stageRequest.current &&
                selectedRef.current === selection && previousAnchor === getAnchor() &&
                platform.checkTask('message', mode === 'select' ? 'doSelectForCompare' : 'doCompareWithSelection');
        };
        if (!current()) return;
        let message;
        try {
            message = await api.messages.get(channelId, row.messageId);
        } catch (e: any) {
            if (current()) toast(`Failed to load message content: ${e.message}`, 'error');
            return;
        }
        if (!current()) return;
        const cm = connectorMessagesOf(message).find(c => Number(c.metaDataId) === Number(metaDataId));
        if (!cm) { cornerToast(`Connector ${metaDataId} is no longer part of message ${row.messageId}`, 'warn'); return; }
        if (!storedContentTypes(cm).includes(contentType)) {
            cornerToast(`${stageLabel(contentType)} content is not stored for message ${row.messageId}`, 'warn');
            return;
        }
        const ref = refFromConnectorMessage({ id: channelId, name: channelName }, row.messageId, cm, contentType);
        mode === 'select' ? takeAnchor(ref) : offerCandidate(ref);
    }

    /* The stage submenu. Stages the engine did not store are greyed with the
       reason, when the detail pane has told us which those are; before it has,
       every stage is offered and pickRowStage answers with the truth. */
    function compareStageItems(row: any, metaDataId: any, mode: any) {
        const cm = loadedConnectorMessage(row, metaDataId);
        const stored = cm ? storedContentTypes(cm) : null;
        return COMPARE_STAGES
            // The source connector has no Sent stage — it is not "not stored", it
            // does not exist, so it is not offered at all.
            .filter(s => !(s.type === 'SENT' && Number(metaDataId) === 0))
            .map(s => ({
                label: s.label + (stored && !stored.includes(s.type) ? '  (not stored)' : ''),
                disabled: !!stored && !stored.includes(s.type),
                onClick: () => pickRowStage(row, metaDataId, s.type, mode)
            }));
    }

    /* Tab-context capture: the reference is for exactly what is on screen. */
    function stageContextMenu(ref: any, e: any) {
        e.preventDefault?.();
        selectionMenu.current = contextMenu(e.clientX, e.clientY, [
            { header: true, label: 'Compare', sub: `${ref.connectorName} · ${stageLabel(ref.contentType)}` },
            {
                label: 'Select for Compare', icon: 'compare', task: 'doSelectForCompare', group: 'message',
                onClick: () => takeAnchor(ref)
            },
            {
                label: 'Compare to Selection', icon: 'compare', task: 'doCompareWithSelection', group: 'message',
                disabled: !getAnchor(), onClick: () => offerCandidate(ref)
            }
        ]);
    }

    function selectForCompareTask() {
        const ref = activeStageRef.current;
        if (!ref) { cornerToast('Open a message and choose a content tab, or right-click a row, to pick what to compare', 'warn'); return; }
        takeAnchor(ref);
    }

    function compareWithSelectionTask() {
        const ref = activeStageRef.current;
        if (!ref) { cornerToast('Open a message and choose a content tab, or right-click a row, to pick what to compare', 'warn'); return; }
        offerCandidate(ref);
    }

    // Plugin-contributed per-message actions (platform.registerMessageAction) —
    // the message browser's twin of the Channels view's channelActions merge.
    // One registration feeds both the row menu and the Message Tasks pane; the
    // row is passed explicitly for the same reason the built-in items take it.
    function messageActionItems(m: any, metaDataId: any): any[] {
        const id = Number(metaDataId);
        const ctx = {
            platform, channelId, message: m, metaDataId: id,
            connectorMessage: connectorMessagesOf(m).find((cm: any) => Number(cm.metaDataId) === id) ?? null
        };
        return platform.messageActions()
            .filter((a: any) => (a.isEnabled ? a.isEnabled(ctx) : true))
            .map((a: any): any => ({
                id: a.id || a.label, label: a.label, icon: a.icon, task: a.task, group: a.group || 'message',
                onClick: () => {
                    const selection = selectedRef.current;
                    if (selection?.m === m && selection.metaDataId === id && (!a.isEnabled || a.isEnabled(ctx))) a.onInvoke(m, ctx);
                }
            }));
    }

    // Right-click parity with the Swing Message Browser (Frame.messagePopupMenu —
    // the full Message Tasks list). Per-message items take this row explicitly —
    // the menu outlives the render that opened it, so it never reads selection
    // state that may have moved on.
    function messageRowMenu(m: any, metaDataId: number, e: { clientX: number; clientY: number }, keyboard = false) {
        selectMessage(m, metaDataId, keyboard ? 'keyboard' : 'pointer');
        const selection = selectedRef.current;
        const pluginItems = messageActionItems(m, metaDataId);
        selectionMenu.current = contextMenu(e.clientX, e.clientY, [
            { label: 'Refresh', icon: 'refresh', task: 'doRefreshMessages', group: 'message', onClick: () => searchRef.current(true, { refresh: true }) },
            { label: 'Send Message', icon: 'send', task: 'doSendMessage', group: 'message', onClick: () => sendMessageTask() },
            ...(connectorMessageOf(m, metaDataId) ? [
                { label: 'Edit and Send Message…', icon: 'edit', task: 'doSendMessage', group: 'message',
                    disabled: pendingEdits.current.has(`${m.messageId}:${metaDataId}`), onClick: () => openMessageRow(m, metaDataId) }
            ] : []),
            '-',
            { label: 'Import Messages', icon: 'import', task: 'doImportMessages', group: 'message', onClick: () => importMessagesTask() },
            { label: 'Export Results', icon: 'export', task: 'doExportMessages', group: 'message', onClick: () => exportResultsTask() },
            '-',
            { label: 'Reprocess Results', icon: 'transform', task: 'doReprocessFilteredMessages', group: 'message', onClick: () => reprocessResultsTask() },
            { label: 'Reprocess Message', icon: 'transform', task: 'doReprocessMessage', group: 'message', onClick: () => reprocessTask(selection) },
            '-',
            { label: 'View Attachment', icon: 'eye', task: 'viewImage', group: 'message', onClick: () => viewAttachmentsModal(platform, channelId, m) },
            { label: 'Export Attachment', icon: 'export', task: 'doExportAttachment', group: 'message', onClick: () => exportAttachmentTask(platform, channelId, m) },
            '-',
            {
                label: 'Select for Compare', icon: 'compare', task: 'doSelectForCompare', group: 'message',
                items: compareStageItems(m, metaDataId, 'select')
            },
            {
                label: 'Compare to Selection', icon: 'compare', task: 'doCompareWithSelection', group: 'message',
                disabled: !getAnchor(), items: compareStageItems(m, metaDataId, 'compare')
            },
            ...(pluginItems.length ? ['-', ...pluginItems] : []),
            '-',
            ...(connectorMessageOf(m, metaDataId) ? [
                { label: 'Remove Message', icon: 'trash', danger: true, task: 'doRemoveMessage', group: 'message',
                    disabled: pendingRemovals.current.has(`${m.messageId}:${metaDataId}`), onClick: () => removeMessageTask({ m, metaDataId }) }
            ] : []),
            { label: 'Remove Results', icon: 'trash', danger: true, task: 'doRemoveFilteredMessages', group: 'message', onClick: () => removeResultsTask() },
            { label: 'Remove All Messages', icon: 'trash', danger: true, task: 'doRemoveAllMessages', group: 'message', onClick: () => removeAllTask() }
        ]);
    }

    /* ---- tasks ---- */

    async function openMessageRow(row: any, metaDataId: number) {
        const selection = selectedRef.current;
        const key = `${row.messageId}:${metaDataId}`;
        if (selection?.m !== row || selection.metaDataId !== metaDataId || !selection.detail
            || pendingEdits.current.has(key) || !platform.checkTask('message', 'doSendMessage')) return;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        // Shared by double-click and the row menu. The view owns one channel.
        pendingEdits.current.add(key);
        try {
            await editAndSend(selection, assertSession);
        } finally {
            pendingEdits.current.delete(key);
        }
    }

    async function editAndSend(selection: any, assertSession: () => void) {
        const { metaDataId } = selection;
        const message = await selection.detail;
        const assertCurrent = () => {
            assertSession();
            if (!viewMounted.current || !platform.checkTask('message', 'doSendMessage')) {
                throw new Error('Message browser closed or Send Message permission changed');
            }
        };
        try { assertCurrent(); } catch { return; }
        if (!message || selectedRef.current !== selection) return;
        const cm = connectorMessageOf(message, metaDataId);
        if (cm?.raw?.content == null) {
            cornerToast('Raw content is unavailable for this connector message', 'warn');
            return;
        }
        await discoverSendMessage(platform, channelId, () => searchRef.current(false), assertCurrent, {
            raw: String(cm.raw.content), dataType: cm.raw.dataType, metaDataId, sourceMap: api.asList((mapNode(cm.sourceMapContent) as OieObject | null)?.entry)
        }, () => selectedRef.current === selection);
    }

    function sendMessageTask() {
        openSendMessageDialog(platform, channelId, () => searchRef.current(false));
    }

    function reprocessTask(selection = selectedRef.current) {
        if (!selection) { toast('Select a message first', 'warn'); return; }
        return openReprocessDialog(selection);
    }

    async function openReprocessDialog(selection: { m: any; metaDataId: number; detail?: Promise<unknown> } | null) {
        const isResults = selection === null;
        const selectedMetaDataId = Number(selection?.metaDataId ?? 0);
        const generation = ++reprocessGenRef.current;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); }
        catch { return; }
        const current = () => {
            try { assertSession(); } catch { return false; }
            return viewMounted.current && generation === reprocessGenRef.current
                && (isResults || selectedRef.current === selection);
        };
        try {
            let target: ReprocessTarget;
            let assertResult: (() => void) | undefined;
            if (selection) {
                target = { messageId: selection.m.messageId, metaDataId: selectedMetaDataId };
            } else {
                const snapshot = captureResult();
                if (snapshot.result.emptyConnectorSelection) return;
                target = { total: await ensureTotal(snapshot), params: snapshot.result.params };
                assertResult = snapshot.assertCurrent;
            }
            const assertCurrent = () => {
                if (!current()) throw new Error('Message selection changed. Reopen Reprocessing Options.');
                if (selection && !platform.checkTask('message', 'doReprocessMessage')) {
                    throw new Error('Reprocess Message permission changed.');
                }
                assertResult?.();
            };
            assertCurrent();
            if (selection) {
                const detail = await selection.detail;
                assertCurrent();
                await requireReplaySource(channelId, selection.m.messageId, detail);
                assertCurrent();
            }
            let deployed = await loadReprocessDestinations(channelId, assertCurrent);
            assertCurrent();
            const originalOnly = !deployed && selectedMetaDataId > 0;
            let notice;
            if (!deployed) {
                // Without either read permission, keep a row replay pinned to its
                // historical ID. Never infer all destinations from saved names.
                deployed = originalOnly ? [{
                    metaDataId: selectedMetaDataId,
                    name: connectorMessageOf(selection?.m, selectedMetaDataId)?.connectorName
                }] : connectors;
                notice = originalOnly
                    ? 'Deployment status is unavailable. Only the original destination is shown.'
                    : 'Deployment status is unavailable. Saved destinations are shown. The default includes all deployed destinations.';
            } else if (selectedMetaDataId > 0 && !deployed.some(c => c.metaDataId === selectedMetaDataId)) {
                notice = 'The original destination is no longer deployed. Choose destinations or reprocess the source only.';
            }
            reprocessDialog({
                channelId, target, connectors: deployed, notice, originalOnly, assertCurrent, assertSession,
                onDone: () => searchRef.current(false)
            });
        } catch (e: any) {
            if (current()) toast(`Cannot reprocess messages: ${e.message}`, 'error');
        }
    }

    async function removeMessageTask(selection = selectedRef.current, opener?: HTMLButtonElement) {
        if (!selection) { toast('Select a message first', 'warn'); return; }
        // Capture the row and connector before confirmation; later selection
        // changes must not broaden a destination removal to the whole message.
        const { messageId } = selection.m;
        const metaDataId = Number(selection.metaDataId);
        const key = `${messageId}:${metaDataId}`;
        const available = () => viewMounted.current && !pendingRemovals.current.has(key)
            && platform.checkTask('message', 'doRemoveMessage');
        if (!available()) return;
        const connector = connectorMessageOf(selection.m, metaDataId);
        // Swing's synthetic parent is inactive when no source connector is in
        // the result. It cannot be removed, even if its message ID is visible.
        if (!connector) return;
        const target = metaDataId > 0
            ? `destination "${connector?.connectorName || metaDataId}" (ID ${metaDataId}) from message ${messageId}`
            : `message ${messageId} and all its destinations`;
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        // Swing always confirms a single removal; the preference controls the
        // extra warnings for operations over the whole filtered result set.
        if (!await confirmDialog('Remove message', `Permanently remove ${target} from ${describeTargets('channel', [{ id: channelId, name: channelName }])}? The channel must be stopped for an unfinished message to be removed. WARNING: Removing a Source message will remove all of its destinations. This cannot be undone.`, { danger: true, okLabel: 'Remove' })) return;
        if (!available()) return;
        let submitted = false;
        try {
            assertSession();
            submitted = true;
            pendingRemovals.current.add(key);
            setRemovingMessages(count => count + 1);
            // The task button becomes disabled before the confirmation can return
            // focus. Let the results table recover its own successor on refresh.
            if (opener) requestAnimationFrame(() => {
                if (!viewMounted.current || (document.activeElement !== document.body && document.activeElement !== opener)
                    || document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"]')) return;
                focusRow(resultsRef.current?.querySelector('tbody tr[tabindex="0"],.dt-empty[tabindex]') ?? null);
            });
            await api.messages.remove(channelId, messageId, metaDataId);
            assertSession();
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(`Remove failed: ${e.message}`, 'error');
        } finally {
            if (submitted) {
                pendingRemovals.current.delete(key);
                setRemovingMessages(count => count - 1);
            }
        }
        try { assertSession(); } catch { return; }
        // Swing refreshes when its worker completes, including after a failed
        // request. A changed session or departed view must not refresh here.
        if (submitted) searchRef.current(false);
    }

    async function removeAllTask() {
        // An undeployed channel has no dashboard status (404) and is safe to
        // treat like a stopped channel for message removal.
        let state: string | null = null;
        try {
            const status: any = await api.status.one(channelId);
            state = status?.state ? String(status.state).toUpperCase() : null;
        } catch (e: any) {
            if (e?.status !== 404) {
                toast(`Could not determine channel state: ${e.message}`, 'error');
                return;
            }
        }
        openRemoveAllMessagesDialog({
            channels: [{ channelId, name: channelName, state }],
            onDone: () => searchRef.current(true, { afterWrite: true })
        });
    }

    /* ---- results operations (operate on the current search filter) ---- */

    async function removeResultsTask() {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); }
        catch { return; }
        let total, snapshot;
        try { snapshot = captureResult(); total = await ensureTotal(snapshot); assertSession(); }
        catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(`Count failed: ${e.message}`, 'error'); return;
        }
        if (snapshot.result.emptyConnectorSelection) return;
        try {
            snapshot.assertCurrent();
            const target = describeTargets('channel', [{ id: channelId, name: channelName }]);
            if (!await confirmDialog('Remove Results',
                `Permanently remove all ${fmtNumber(total)} message(s) matching the current search from ${target}? ` +
                'This includes queued messages and results on other pages. Removing a Source message also removes all its destinations. ' +
                'The channel must be stopped to remove unfinished messages. This cannot be undone. ' +
                snapshot.result.summary, { danger: true, okLabel: 'Remove' })) return;
            assertSession();
            snapshot.assertCurrent();

            if (getPref('confirmReprocessRemove') !== false) {
                const text = await promptDialog('Remove Results', 'Type REMOVEALL to remove the confirmed results.');
                if (text === null) return;
                assertSession();
                snapshot.assertCurrent();
                if (text !== 'REMOVEALL') {
                    toast('You must type REMOVEALL to remove results.', 'warn');
                    return;
                }
            }

            // DELETE /channels/{id}/messages is the query-param twin of POST
            // _remove (which takes a MessageFilter body); it accepts the exact
            // search params already built for GET /messages. Removing a whole
            // result set can outlast the default ceiling — no client timeout.
            await api.del(`/channels/${channelId}/messages`, snapshot.result.params, { timeoutMs: null });
            assertSession();
            toast('Messages removed');
            searchRef.current(true, { afterWrite: true });
        } catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(`Remove results failed: ${e.message}`, 'error');
        }
    }

    function reprocessResultsTask() {
        return openReprocessDialog(null);
    }

    function importMessagesTask() {
        return withEditorSave(importMessagesUnlocked, 'Importing messages…');
    }

    async function importMessagesUnlocked() {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); } catch { return; }
        let imported = 0;
        let failed = 0;
        let lastError: any = null;
        let writeAttempted = false;
        try {
            const source = await messageImportDialog(assertSession);
            assertSession();
            if (!source) return;
            if ('path' in source) {
                writeAttempted = true;
                const response = await api.post(`/channels/${channelId}/messages/_importFromPath`, source.path, {
                    contentType: 'text/plain', params: { includeSubfolders: source.recursive }, timeoutMs: null
                });
                assertSession();
                const result = response?.messageImportResult || response;
                imported = Number(result?.successCount);
                const total = Number(result?.totalCount);
                if (!Number.isInteger(imported) || !Number.isInteger(total) || imported < 0 || total < imported) {
                    throw new Error('The server returned an invalid import result. Refresh to check the imported messages.');
                }
                failed = total - imported;
                toast(`${imported} out of ${total} message(s) have been successfully imported from ${source.path}.`, failed ? 'warn' : undefined);
            } else {
                for await (const file of readMessageFiles(source.files, source.recursive, assertSession)) {
                    assertSession();
                    // Preserve the serialized engine message and its original
                    // importId; the engine assigns the newly imported message ID.
                    const blocks = file.content.match(/<message>[\s\S]*?<\/message>/g) || [];
                    for (const xml of blocks) {
                        try {
                            assertSession();
                            writeAttempted = true;
                            await api.post(`/channels/${channelId}/messages/_import`, xml, { contentType: 'application/xml' });
                            assertSession();
                            imported++;
                        } catch (error: any) {
                            assertSession();
                            failed++;
                            lastError = error;
                        }
                    }
                }
                if (!imported && !failed) toast('No messages were found to import', 'warn');
                else if (failed) toast(`Imported ${imported} message(s); ${failed} failed: ${lastError.message}`, 'error');
                else toast(`Imported ${imported} message(s)`);
            }
        } catch (error: any) {
            try { assertSession(); } catch { return; }
            toast(`Import failed${imported || failed ? ` after ${imported} imported and ${failed} failed message(s)` : ''}: ${error.message || error}`, 'error');
        } finally {
            try {
                assertSession();
                if (writeAttempted) searchRef.current(true, { afterWrite: true });
            } catch { /* an expired session must not trigger another request */ }
        }
    }

    async function exportResultsTask() {
        let assertSession: () => void;
        try { assertSession = captureEngineSession(); }
        catch { return; }
        let total, snapshot;
        try { snapshot = captureResult(); total = await ensureTotal(snapshot); assertSession(); }
        catch (e: any) {
            try { assertSession(); } catch { return; }
            toast(`Count failed: ${e.message}`, 'error'); return;
        }
        if (!total) { toast('No results to export', 'warn'); return; }
        exportResultsDialog({ channelId, total, lastParams: snapshot.result.params, assertCurrent: snapshot.assertCurrent, assertSession });
    }

    /* ---- status filter dropdown (imperative checklist over the trigger) ---- */

    const [statusMenuOpen, setStatusMenuOpen] = useState(false);

    /* The status filter is a checklist, not a list of commands, so its items are
       Radix menuitemcheckboxes — announced with their checked state, and operable
       with the arrows/type-ahead/Escape the hand-built version never had. */
    function closeStatusMenu() { setStatusMenuOpen(false); }

    /* Reset clears every criterion (main bar + advanced) without running a search
       — matching Swing's resetSearchCriteria. The Current Search box keeps showing
       the last executed search until the next Search. */
    function resetSearch() {
        setDates(emptyDateRange);
        setStatusSel(new Set());
        closeStatusMenu();
        setTextSearch('');
        setTextRegex(false);
        setPageSize(String(Number(getPref('messagePageSize')) || PREF_DEFAULTS.messagePageSize));
        setAdv(defaultAdvancedCriteria());
    }

    function openAdvanced() {
        // The imperative dialog keeps its opening column list. Wait for a
        // successful load so remembered rows are validated before it opens.
        if (!metaDataReady) return;
        // Close the narrow Filters popover first, so it doesn't float over the modal.
        setFiltersOpen(false);
        openAdvancedSearch({
            channelId, connectors: connectorOptions, metaDataColumns, adv, onApply: setAdv
        });
    }

    /* ---- filters popover (narrow layout) ---- */

    /* Wide, the criteria are an inline block the "Search Criteria" heading
       collapses; narrow, they move behind the Filters button as a popover. Radix
       positions and portals a popover, so it cannot also be the inline block —
       hence the threshold the container query used to apply is measured here. */
    const criteriaPanelRef = useRef<any>(null);
    const [narrowCriteria, setNarrowCriteria] = useState(false);
    useLayoutEffect(() => {
        const el = criteriaPanelRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        const ro = new ResizeObserver(([entry]) => setNarrowCriteria(entry.contentRect.width <= CRITERIA_INLINE_MIN));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    /* ---- bootstrap ---- */

    useEffect(() => {
        let cancelled = false;
        viewMounted.current = true;
        // Swing enables regex only for these databases. Discovery must not block ordinary searches.
        if (channelId) api.server.about().then(about => {
            const database = mapEntries(about.map ?? about).find(([key]) => key === 'database')?.[1];
            if (!cancelled) setRegexSupported(['postgres', 'oracle', 'mysql'].includes(database));
        }).catch(() => { /* Unknown database: leave regex disabled. */ });
        (async () => {
            if (channelId) {
                try {
                    const names = await api.channels.connectorNames(channelId);
                    if (!cancelled) setConnectors(connectorEntries(names));
                } catch (e: any) {
                    toast(`Failed to load connectors: ${e.message}`, 'error');
                }
                if (!cancelled) await loadMetaDataColumns();
            }
            try {
                const map = await api.channels.idsAndNames();
                const pairs = idNamePairs(map);
                if (!cancelled) setChannelList(pairs.slice().sort((a: any, b: any) => a.name.localeCompare(b.name)));
                const found = pairs.find(c => c.id === channelId);
                if (found && !cancelled) {
                    setChannelName(found.name);
                    channelNameRef.current = found.name;
                    // route:changed resets the banner to the static route title after
                    // this async handler returns; defer past it (rAF runs after that
                    // microtask, before paint) so the channel name sticks without a flash.
                    window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('webadmin:set-title', {
                        detail: { title: `Channel Messages - ${found.name}` }
                    })));
                }
            } catch (e: any) { toast(`Failed to load channels: ${e.message || e}`, 'error'); }
            // Nothing to search until a channel is chosen.
            if (!cancelled && channelId && metaDataReadyRef.current && !invalidTarget && searchGenRef.current === 0) {
                searchRef.current(true, { automatic: true });
            } else if (!cancelled && searchGenRef.current === 0) {
                setSearching(false);
                if (channelId && !metaDataReadyRef.current && !invalidTarget) {
                    setSearchError('Search could not start. Channel metadata failed to load. Try Search again.');
                }
            }
        })();
        if (channelId && query.send === '1') setTimeout(() => { if (!cancelled) sendMessageTask(); }, 200);
        // Invalidate searches and metadata discovery, including work started since mount.
        return () => {
            cancelled = true;
            viewMounted.current = false;
            searchWarningRef.current?.abort();
            // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidate the latest generation, not the mount-time value
            ++searchGenRef.current;
            // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidate the latest generation, not the mount-time value
            ++metaDataLoadGenRef.current;
            metaDataLoadRef.current = null;
            searchRef.current = () => {};
            cancelPendingDetail.current?.();
            selectedRef.current = null;
            resultRef.current = null;
            closeStatusMenu();
        };
        // Build once; channelId is stable for the view's lifetime (route remount on change).
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* ---- render ---- */

    useShortcut('search', () => { setFiltersOpen(false); return runSearch(true); }, !!channelId && !searching);
    const enterSearch = (e: React.KeyboardEvent) => {
        if (!channelId || e.key !== 'Enter' || e.shiftKey || e.defaultPrevented || !rowKeyAllowed(e.nativeEvent)) return;
        e.preventDefault();
        runSearch(true);
    };
    const resultsRef = useRef<HTMLDivElement>(null);
    const statusLabel = statusSel.size === 0 ? 'Any'
        : statusSel.size === 1 ? [...statusSel][0]
            : `${statusSel.size} selected`;
    const totalStr = pager.total == null ? '?' : fmtNumber(pager.total);
    const hasSel = !!selected;
    const emptyConnectorSelection = resultRef.current?.emptyConnectorSelection;
    const canRemoveSelected = hasSel && !!connectorMessageOf(selected.m, selected.metaDataId);

    /* Defined once and mounted inline or in the popover — two homes, not two copies. */
    /* WHICH channel, as opposed to what to search for — so it belongs beside the
       panel heading rather than in the criteria grid, and stays reachable while
       the criteria are collapsed. Changing it navigates, keeping the URL the
       thing that identifies a search and re-bootstrapping the view against the
       new channel's connectors and metadata columns. */
    const channelPicker = (
        <label className="msg-channel">
            <span>Channel</span>
            <select value={channelId || ''} aria-label="Channel"
                onChange={(e: any) => {
                    const id = e.target.value;
                    router.navigate(id ? `/messages/${id}` : '/messages');
                }}>
                <option value="">Select a channel…</option>
                {channelList.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
        </label>
    );

    const searchFeedback = channelId && <div role="status" aria-live="polite" aria-atomic="true"
        className={`msg-search-feedback ${searchError && !searching ? 'text-text' : 'text-text-dim'}`}>
        {searching ? <span className="spinner msg-search-spinner" aria-hidden="true" />
            : searchError ? <span className="flex-none text-err" aria-hidden="true"><Icon name="warning" /></span>
                : pager.shown != null ? <span className="flex-none" aria-hidden="true"><Icon name="check" /></span> : null}
        <span>
            {searching ? 'Searching messages…'
                : searchError || (pager.shown == null ? 'Search not run.'
                    : pager.shown > 0 ? 'Search complete.'
                        : pager.offset > 0 ? 'Search complete. No messages on this page.' : 'Search complete. No messages found.')}
        </span>
    </div>;

    const criteria = (
        <>
                        <div className="form-row">
                            <DateRangeFields value={dates} onChange={setDates} unit="Date" />
                            <Field label="Status">
                                <DropdownMenu.Root open={statusMenuOpen} onOpenChange={setStatusMenuOpen}>
                                    <DropdownMenu.Trigger asChild>
                                        <button type="button" aria-label={`${statusLabel} status`} className="btn justify-between min-w-[119px] font-normal">
                                            <span className="truncate">{statusLabel as any}</span>
                                            <span className="text-text-faint ml-2" aria-hidden="true">▾</span>
                                        </button>
                                    </DropdownMenu.Trigger>
                                    <DropdownMenu.Portal>
                                        <DropdownMenu.Content className="ctx-surface min-w-[144px]"
                                            align="start" sideOffset={4} collisionPadding={8}>
                                            {STATUS_FILTER_ORDER.map((st: any) => (
                                                <DropdownMenu.CheckboxItem key={st} className="ctx-item"
                                                    checked={statusSel.has(st)}
                                                    /* Ticking one status shouldn't shut the list — you
                                                       nearly always pick more than one. */
                                                    onSelect={(e: any) => e.preventDefault()}
                                                    onCheckedChange={(on: any) => setStatusSel((prev: any) => {
                                                        const next = new Set(prev);
                                                        on ? next.add(st) : next.delete(st);
                                                        return next;
                                                    })}>
                                                    {/* The slot is always there — ItemIndicator itself
                                                        unmounts when unchecked, which would shuffle the labels. */}
                                                    <span className="ctx-check" aria-hidden="true">
                                                        <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
                                                    </span>
                                                    {st}
                                                </DropdownMenu.CheckboxItem>
                                            ))}
                                            <DropdownMenu.Separator className="ctx-sep" />
                                            <DropdownMenu.Item className="ctx-item"
                                                onSelect={() => setStatusSel(new Set())}>Clear (Any)</DropdownMenu.Item>
                                        </DropdownMenu.Content>
                                    </DropdownMenu.Portal>
                                </DropdownMenu.Root>
                            </Field>
                            {/* The Regex checkbox rides on the label line (top-right of the
                                field) so it costs no slot in the criteria row. */}
                            <div className="field relative">
                                <label>Text Search</label>
                                <label className="check field-toggle"
                                    title="Search all message content for a match to the regular expression pattern. Regex matching could be a very costly operation and should be used with caution, specially with large amount of messages. Any message content that was encrypted by this channel will not be searchable. Only supported on PostgreSQL, Oracle and MySQL databases.">
                                    <input type="checkbox" disabled={!regexSupported} checked={textRegex} onChange={(e: any) => setTextRegex(e.target.checked)} />
                                    Regex
                                </label>
                                <input type="text" aria-label="Text Search" placeholder="Search message content…" title="Search message content and custom STRING metadata" className="w-[198px]"
                                    value={textSearch} onChange={(e: any) => setTextSearch(e.target.value)}
                                    onKeyDown={enterSearch} />
                            </div>
                            <Field label="Connector">
                                <select aria-label="Connector" value={connectorVal} title={describeConnectors()}
                                    onChange={e => selectConnector(e.target.value)}>
                                    <option value="">Any</option>
                                    {connectorVal === 'custom' && <option value="custom" disabled>
                                        {adv.excludedMetaDataIds ? 'Advanced' : included?.length ? 'Multiple' : 'None'}
                                    </option>}
                                    {connectorOptions.map(c => (
                                        <option key={c.metaDataId} value={String(c.metaDataId)}>{`${c.name} (${c.metaDataId})`}</option>
                                    ))}
                                </select>
                            </Field>
                            <Field label="Page Size">
                                <input type="number" min="1" max="999" step="1" aria-label="Page Size"
                                    className="w-[74px]" title="Changes take effect on a new search."
                                    value={pageSize} onChange={(e: any) => setPageSize(e.target.value)}
                                    onKeyDown={enterSearch} />
                            </Field>
                            <button className="btn btn-primary" aria-busy={searching} disabled={!channelId} onClick={() => runSearch(true)}>
                                {searching ? <span className="spinner msg-search-spinner" aria-hidden="true" /> : <Icon name="search" />}Search
                            </button>
                            <button className="btn" onClick={resetSearch}>Reset</button>
                            {/* The Advanced… button carries a dot whenever any advanced
                                criterion is staged. Applying advanced criteria does NOT
                                auto-search — the user runs it with Search (Swing parity). */}
                            <button className="btn" onClick={openAdvanced} disabled={!channelId || !metaDataReady}
                                title={!metaDataReady
                                    ? (metaDataError ? 'Press Search to retry loading channel metadata' : 'Loading channel metadata…')
                                    : advOn ? 'Advanced filter applied — press Search to run it' : undefined}>
                                <Icon name="filter" />Advanced…
                                {advOn && <span className="inline-block w-[6px] h-[6px] ml-[6px] rounded-full bg-accent" />}
                            </button>
                        </div>
                        <div className="text-text-faint mt-1.5">{searchSummary}</div>
        </>
    );

    return (
        <div className="view">
            {/* Every task here acts on a channel (or a selection within one), so the
                pane stays empty until one is chosen rather than offering actions
                that cannot run. */}
            {channelId && <ViewTasks>
                <RailPane title="Message Tasks" paneKey="tasks:Message Tasks" group="message">
                    <div className="taskbar" data-pane-title="Message Tasks">
                        <TaskButton label="Refresh" icon="refresh" task="doRefreshMessages" onClick={() => runSearch(true, { refresh: true })} />
                        <TaskButton label="Send Message" icon="send" primary task="doSendMessage" onClick={sendMessageTask} />
                        <TaskButton label="Import Messages" icon="import" task="doImportMessages" onClick={importMessagesTask} />
                        <TaskButton label="Export Results" icon="export" task="doExportMessages" disabled={emptyConnectorSelection} onClick={exportResultsTask} />
                        <TaskButton label="Remove All Messages" icon="trash" danger task="doRemoveAllMessages" onClick={removeAllTask} />
                        <TaskButton label="Remove Results" icon="trash" danger task="doRemoveFilteredMessages" disabled={emptyConnectorSelection} onClick={removeResultsTask} />
                        {canRemoveSelected && <TaskButton label="Remove Message" icon="trash" danger task="doRemoveMessage"
                            disabled={pendingRemovals.current.has(`${selected.m.messageId}:${selected.metaDataId}`)}
                            onClick={(event: React.MouseEvent<HTMLButtonElement>) => removeMessageTask(selectedRef.current, event.currentTarget)} />}
                        {removingMessages > 0 && <div role="status" className="text-text-dim">Removing message...</div>}
                        <TaskButton label="Reprocess Results" icon="transform" task="doReprocessFilteredMessages" disabled={emptyConnectorSelection} onClick={reprocessResultsTask} />
                        {hasSel && <TaskButton label="Reprocess Message" icon="transform" task="doReprocessMessage" onClick={() => reprocessTask()} />}
                        <TaskButton label="Select for Compare" icon="compare" task="doSelectForCompare"
                            onClick={selectForCompareTask}
                            title={activeStage ? `Select ${describeRef(activeStage)} for comparison` : undefined} />
                        {/* Greyed rather than hidden: the task exists, it just has
                            nothing to compare against yet (Swing's task-rail idiom). */}
                        <TaskButton label="Compare to Selection" icon="compare" task="doCompareWithSelection"
                            disabled={!anchor} onClick={compareWithSelectionTask}
                            title={anchor ? `Compare against ${describeRef(anchor)}` : 'Select content for compare first'} />
                        {/* Plugin message actions for the selected row — selection-gated
                            like Remove/Reprocess Message, and the row menu's twins. */}
                        {hasSel && messageActionItems(selected.m, selected.metaDataId).map((a: any) => (
                            <TaskButton key={a.id} label={a.label} icon={a.icon} task={a.task} onClick={a.onClick} />
                        ))}
                    </div>
                </RailPane>
            </ViewTasks>}
            <div className="view-body flush flex flex-col h-full min-h-0">
                {metaDataError && <div className="panel border-danger text-danger mx-[13px] mt-3" role="alert">
                    Failed to load channel metadata: {metaDataError}. Search will retry this request.
                </div>}
                {/* Wide: click the "Search Criteria" heading to collapse the criteria
                    in place. Narrow: they collapse into a "Filters" popover. */}
                {/* Wide: the "Search Criteria" heading is a real disclosure over the
                    inline criteria. Narrow: the same criteria move behind the Filters
                    button, where Radix owns Escape, outside-click and focus return. */}
                <div ref={criteriaPanelRef} data-region="filter" className="panel filter-collapse flex-none mx-[13px] mt-3 mb-3">
                    {narrowCriteria ? (
                        <div className="panel-header flex flex-wrap items-center gap-2">
                            <span className="criteria-heading inline-flex items-center gap-1.5">Search Criteria</span>
                            {channelPicker}
                            <Popover.Root open={filtersOpen} onOpenChange={setFiltersOpen}>
                                <Popover.Trigger asChild>
                                    <button className="btn filter-toggle" type="button">
                                        <Icon name="filter" /><span>Filters</span><Icon name="chevD" />
                                    </button>
                                </Popover.Trigger>
                                <Popover.Portal>
                                    <Popover.Content aria-label="Message filters" className="panel-body filter-popover filter-popover-pop"
                                        align="start" sideOffset={6} collisionPadding={12}>
                                        {criteria}
                                    </Popover.Content>
                                </Popover.Portal>
                            </Popover.Root>
                            {channelId && <div className="basis-full">{searchFeedback}</div>}
                        </div>
                    ) : (
                        <Collapsible.Root open={!criteriaCollapsed}
                            onOpenChange={(open: any) => setCriteriaCollapsed(!open)}>
                            <div className="panel-header flex flex-wrap items-center gap-2">
                                <Collapsible.Trigger asChild>
                                    <button type="button" className="criteria-heading inline-flex items-center gap-1.5">
                                        <span aria-hidden="true">{criteriaCollapsed ? '▸' : '▾'}</span>
                                        Search Criteria
                                    </button>
                                </Collapsible.Trigger>
                                {channelPicker}
                                {searchFeedback}
                            </div>
                            <Collapsible.Content className="panel-body filter-popover">
                                {criteria}
                            </Collapsible.Content>
                        </Collapsible.Root>
                    )}
                </div>

                <div ref={resultsRef} data-region="results" role="region" aria-label="Message results" aria-busy={searching}
                    className="flex-1 min-h-28 flex flex-col overflow-hidden oie-tablecard px-[13px] pt-3 pb-3">
                    {!channelId ? (
                        <div className="dt-empty">
                            <div className="empty-icon"><Icon name="messages" size={30} /></div>
                            Choose a channel to search its messages.
                        </div>
                    ) : (
                    <ResultsTable
                        focusScope={targetMessageId ? undefined : `messages:${channelId}`}
                        cols={visibleCols} mgr={mgr} rows={sortedMessages} loading={searching}
                        emptyText={searchError ? 'Search did not complete.' : pager.shown == null ? 'Run a search to find messages.'
                            : pager.offset > 0 ? 'No messages on this page' : 'No messages found'}
                        expandedIds={expandedIds} allExpanded={allExpanded}
                        selKey={selected ? `${selected.m.messageId}:${selected.metaDataId}` : null}
                        anchorKey={anchor && String(anchor.channelId) === String(channelId)
                            ? `${anchor.messageId}:${anchor.metaDataId}` : null}
                        sortKey={sort.key} sortDir={sort.dir}
                        onSort={(key: any) => setSort((s: any) => s.key === key ? { key, dir: -s.dir } : { key, dir: 1 })}
                        onToggleAll={toggleAll}
                        onToggleRow={(id: string) => {
                            const current = selectedRef.current;
                            if (expandedIds.has(id) && current?.metaDataId > 0 && String(current.m.messageId) === id) clearSelection();
                            const next = new Set(expandedIds);
                            next.has(id) ? next.delete(id) : next.add(id);
                            setExpandedIds(next);
                            setAllExpanded(messages.every(m => next.has(String(m.messageId))
                                || !connectorMessagesOf(m).some(cm => Number(cm.metaDataId) > 0)));
                        }}
                        onSelect={selectMessage}
                        onOpen={openMessageRow}
                        onRowMenu={messageRowMenu}
                        onColumnMenu={openColumnMenu}
                        onColumnsChange={() => setColumnsRev(r => r + 1)} />
                    )}
                </div>

                <div className="filterbar flex-none panel overflow-visible mx-[13px]">
                    <button className="btn" disabled={searching || pager.offset <= 0}
                        onClick={() => goToPage(0)}>« First</button>
                    <button className="btn" disabled={searching || pager.offset <= 0}
                        onClick={() => goToPage(Math.max(0, offsetRef.current - limitRef.current))}>‹ Prev</button>
                    <button className="btn" disabled={searching || !pager.hasNext}
                        onClick={() => goToPage(offsetRef.current + limitRef.current)}>Next ›</button>
                    {/* Can't jump to the last page without a total. */}
                    <button className="btn" disabled={searching || pager.total == null}
                        onClick={() => {
                            goToPage(Math.max(0, Math.floor(Math.max(0, totalRef.current - 1) / limitRef.current) * limitRef.current));
                        }}>Last »</button>
                    <span className="counts">
                        {pager.shown == null ? ''
                            : pager.shown === 0 ? 'No results'
                                : `${fmtNumber(pager.offset + 1)}–${fmtNumber(pager.offset + pager.shown)} of ${totalStr}`}
                    </span>
                    {/* Nothing left to count once the total is known. */}
                    <button className="btn" disabled={searching || pager.shown == null || pager.total != null || countBusy} onClick={doCount}>Count</button>
                </div>

                <div {...splitter('Message details', 'horizontal')} className="split-handle mx-[13px]" data-orient="v" data-resize="next" />
                <div data-region="detail" role="region" aria-label="Message details"
                    className="shrink! h-[38%] min-h-12 overflow-hidden flex flex-col panel mx-[13px] mb-3">
                    <span className="sr-only" role="status">{selected
                        ? `Selected message ${selected.m.messageId}, connector ${selected.metaDataId}. ${detail.status === 'ready' ? 'Details loaded.' : ''}`
                        : 'No message selected'}</span>
                    <DetailBody detail={detail} channelId={channelId} channelName={channelName} channelNames={channelNames} platform={platform}
                        retry={selected ? () => {
                            const current = selectedRef.current;
                            if (!current || current.m !== selected.m || current.metaDataId !== selected.metaDataId) return;
                            focusRow(resultsRef.current?.querySelector('tbody tr[aria-selected="true"]') ?? null);
                            selectMessage(current.m, current.metaDataId, 'keyboard');
                        } : undefined}
                        anchor={anchor} onActiveStage={onActiveStage} onStageMenu={stageContextMenu} />
                </div>
            </div>
            <CompareChip />
            {/* Mounted INSIDE the view: navigating away unmounts it, which is the
                teardown path that releases the fetched content. */}
            {comparePair && (
                <CompareOverlay pair={comparePair}
                    onClose={(info: any) => {
                        setComparePair(null);
                        // A session that ended is already telling the user what
                        // happened on the login screen; don't stack a toast on it.
                        if (info?.sessionEnded) return;
                        /* Closing keeps the anchor so the next comparison can reuse
                           it, which is easy to miss once a full-viewport overlay
                           disappears — so the toast names what is still live rather
                           than what went away. */
                        const kept = info?.cleared ? null : getAnchor();
                        toast(kept
                            ? `Comparison closed — ${describeRef(kept)} is still selected for compare`
                            : 'Comparison closed');
                    }} />
            )}
        </div>
    );
}
