import { editorRows } from '../../core/editor-rows.js';
import { rowKeyAllowed, rowPoint } from '../../core/row-navigation.js';
import { useShortcut } from '../shortcuts.js';
/*
 * Settings view — server configuration with the same tabs as the Swing
 * Administrator's Settings panel: Server, Administrator, Tags, Configuration
 * Map, Database Tasks, Resources, plus any panels registered through
 * platform.registerSettingsPanel (e.g. Data Pruner), which append after the
 * built-ins.
 *
 * Every built-in tab body is a React component (controlled forms/grids +
 * DataTableHost tables), mounted through the SAME mountReact wrapper the
 * plugin panels use — the ctx contract (setTasks with DOM taskButton items,
 * markDirty/markClean/setSave) is unchanged, so plugin settings panels are
 * unaffected. The per-tab task pane is portaled into the rail via <ViewTasks>;
 * switching tabs swaps the pane (and title) reactively, no route change. Only
 * the active tab is mounted, and re-activating a tab reloads it.
 *
 * All writes round-trip the object shapes fetched from the engine so that XStream
 * "@class"/"@version" attributes and unknown keys survive. The per-tab Save lives
 * inside each tab's own task pane (Server/Tags/Configuration Map/Resources/Data
 * Pruner save; Administrator is localStorage-only; Database Tasks has no Save).
 */

import { withEditorSave } from '../save-lock.js';
import { loadConfigurationMapImport, serializeConfigurationMap } from './configuration-map-import.js';
import { useId, useState, useLayoutEffect, useEffect, useRef, useReducer, useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { h, icon, toast, taskButton, confirmDialog, promptDialog, modal, field, textInput, checkbox, saveFile, pickFile, contextMenu, createCodeEditor } from '@oie/web-ui';
import { registerUnsavedCheck } from '../../core/unsaved.js';
import { detectType } from '../../core/content-highlight.js';
import { captureEngineSession } from '../../core/engine-fetch.js';
import api from '@oie/web-api';
import { platform } from '@oie/web-shell';
import { getPref, setPrefs, resetPrefs, onPrefsChange, PREF_DEFAULTS, DASHBOARD_REFRESH_SECONDS } from '../../core/prefs.js';
import { checkImportedMetaData } from './channel-export.js';
import { parseMessageDocument } from '../../core/message-xml.js';
import { checkImportVersionFromDoc } from '../../core/import-guard.js';
import { setTheme, setTableDensity, setFontUi, setFontMono, FONT_UI_OPTIONS, FONT_MONO_OPTIONS, getState, setState } from '../../core/store.js';
import { ViewTasks, mountReact } from '../mount.jsx';
import { canViewSettingsTab, settingsTabId } from '../../core/settings-navigation.js';
import { ActionMenuButton, useStoreKey, applyEnvironmentColor, environmentColorVars, darkSurfaceTint, parseColorPref, serializeColorPref } from '../bridges.jsx';
import { PluginSlot } from '../plugin-slot.jsx';
import { AccessDeniedView } from '../access-denied.jsx';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { RailPane, DataTableHost } from '../ui.jsx';
import { apiUrl } from '../../core/deployment.js';
import { engineFetch, assertEngineResponse } from '../../core/engine-fetch.js';

const DIRECTORY_RESOURCE_CLASS = 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties';
const CONFIGURATION_PROPERTY_CLASS = 'com.mirth.connect.util.ConfigurationProperty';


/* ---- java.util.Properties helpers --------------------------------------------
   XStream serializes Properties as {"property":[{"@name":"key","$":"value"}]}.
   Be defensive about singletons, {entry:...} maps and plain objects, and keep
   every property (known or not) so saves never drop server-side keys. */

function listToProps(list: any) {
    return { property: list.map((p: any) => ({ '@name': p.name, $: String(p.value ?? '') })) };
}

/* ---- java.awt.Color helpers ({red, green, blue, alpha}) ---- */

function colorCss(c: any) {
    if (c && typeof c === 'object' && c.red !== undefined) {
        return `rgb(${Number(c.red) || 0}, ${Number(c.green) || 0}, ${Number(c.blue) || 0})`;
    }
    return 'rgb(192, 192, 192)';
}

function colorToHex(c: any, fallback = '#c0c0c0') {
    const part = (v: any) => Math.max(0, Math.min(255, Number(v) || 0)).toString(16).padStart(2, '0');
    if (!c || typeof c !== 'object') return fallback;
    return '#' + part(c.red) + part(c.green) + part(c.blue);
}

function hexToColor(hex: any, alpha = 255) {
    const m = String(hex || '').match(/^#?([0-9a-f]{6})$/i);
    if (!m) return { red: 192, green: 192, blue: 192, alpha };
    return {
        red: parseInt(m[1].slice(0, 2), 16),
        green: parseInt(m[1].slice(2, 4), 16),
        blue: parseInt(m[1].slice(4, 6), 16),
        alpha
    };
}

function randomPastel() {
    const c = () => 140 + Math.floor(Math.random() * 116);
    return { red: c(), green: c(), blue: c(), alpha: 255 };
}

function swatch(color: any) {
    return h('span', {
        class: 'inline-block w-[14px] h-[14px] rounded-[3px] border border-line-strong align-middle',
        style: {
            background: colorCss(color)
        }
    });
}

/* ---- misc helpers ---- */

function tabHost() {
    return h('div', { class: 'p-3.5 overflow-auto flex-1' });
}

/* ---- React tab scaffolding ----------------------------------------------------
   Ported tab bodies are React components hosted through the SAME mountReact
   wrapper the plugin settings panels use (teardown tracked on the host node so
   SettingsTab unmounts the root on tab switch). The ctx contract is unchanged:
   React inputs dispatch native input/change events, so SettingsTab's host
   listeners keep driving markDirty; task panes still receive DOM taskButton
   items via ctx.setTasks (the one contract plugin panels share). */

function reactTab(ctx: any, Component: any) {
    const hostEl = tabHost();
    (hostEl as any).__teardown = mountReact(hostEl, <Component ctx={ctx} />);
    return hostEl;
}

/* Radio-group primitives (same DOM as the Swing-era builders: .radio-group.inline-row). */
let reactRadioSeq = 0;
function RadioGroup({ options, value, onChange }: any) {
    const nameRef = useRef<any>(null);
    if (!nameRef.current) nameRef.current = 'settings-rg-' + (reactRadioSeq++);
    return (
        <div className="radio-group inline-row">
            {options.map((o: any) => (
                <label key={String(o.value)}>
                    <input type="radio" name={nameRef.current} value={o.value}
                        checked={String(o.value) === String(value)}
                        onChange={() => onChange(o.value)} />
                    {o.label}
                </label>
            ))}
        </div>
    );
}

function YesNo({ value, onChange }: any) {
    return <RadioGroup value={value ? 'yes' : 'no'} onChange={(v: any) => onChange(v === 'yes')}
        options={[{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} />;
}

function TabLoadFailed({ error }: any) {
    return (
        <div className="dt-empty">
            <div className="empty-icon">{/* warning glyph, same as loadFailed() */}
                <span className="inline-flex" ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon('warning', 30)); }} />
            </div>
            <div>Failed to load</div>
            <div className="text-text-faint mt-[14px]">{String(error)}</div>
        </div>
    );
}

function Field({ label, children, className = '' }: any) {
    const id = useId();
    return <div className={'field ' + className} ref={host => {
        const input = host?.querySelector('input:not([type=hidden]),textarea,select');
        if (input && !input.closest('label') && !input.matches('[aria-label],[aria-labelledby]')) {
            input.setAttribute('aria-labelledby', id);
        }
    }}><label id={id}>{label}</label>{children}</div>;
}

/* Stacked label-left / control-right row (Swing settings layout; one preference
   per line). Module scope on purpose: defining it inside a tab would mint a new
   component type every render and remount each row — dropping input focus per
   keystroke and closing the native color picker mid-adjustment. */
function PrefRow({ label, children }: any) {
    return (
        <div className="flex items-center gap-4 py-2.5 px-0 border-b border-line">
            <label className="flex-1 m-0">{label}</label>
            <div className="flex-none">{children}</div>
        </div>
    );
}

/* =============================================================================
   Tab 1 — Server settings
   ServerSettings fields (verified in server/src/.../model/ServerSettings.java):
   environmentName, serverName, clearGlobalMap, queueBufferSize,
   defaultMetaDataColumns (List<MetaDataColumn> {name,type,mappingName}),
   defaultAdministratorBackgroundColor (java.awt.Color), smtpHost, smtpPort,
   smtpTimeout, smtpFrom, smtpSecure ('none'|'tls'|'ssl'), smtpAuth,
   smtpUsername, smtpPassword, loginNotificationEnabled,
   loginNotificationMessage, administratorAutoLogoutIntervalEnabled,
   administratorAutoLogoutIntervalField.
   ============================================================================ */

const DEFAULT_META_COLUMNS = {
    SOURCE: { name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' },
    TYPE: { name: 'TYPE', type: 'STRING', mappingName: 'mirth_type' },
    VERSION: { name: 'VERSION', type: 'STRING', mappingName: 'mirth_version' }
};

// Routed React roots can finish requests after logout or a tab switch. Keep
// their settings callbacks attached to the tab and session that started them.
function useSettingsSession() {
    const mounted = useRef(true);
    const [current] = useState(() => {
        const assertSession = captureEngineSession();
        return () => {
            if (!mounted.current) return false;
            try { assertSession(); return true; } catch { return false; }
        };
    });
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    return current;
}

function ServerTab({ ctx }: any) {
    const current = useSettingsSession();
    // Preserve unknown fields from the loaded settings on each save.
    const settingsRef = useRef<any>(null);        // ServerSettings
    const [form, setForm] = useState<any>(null);  // null = loading
    const [loadError, setLoadError] = useState<any>(null);
    const patch = (p: any) => setForm((f: any) => ({ ...f, ...p }));

    async function load() {
        if (!current()) return;
        setForm(null);
        setLoadError(null);
        try {
            const settings = await api.server.settings();
            if (!current()) return;
            settingsRef.current = settings || {};
        } catch (e: any) {
            if (!current()) return;
            toast(`Failed to load server settings: ${e.message}`, 'error');
            setLoadError(String(e.message || e));
            return;
        }
        const s = settingsRef.current;
        const metaCols = api.asList(s.defaultMetaDataColumns, 'metaDataColumn')
            .filter(c => c && typeof c === 'object');
        const hasCol = (n: any) => metaCols.some(c => String(c.name || '').toUpperCase() === n);
        setForm({
            envName: s.environmentName ?? '',
            srvName: s.serverName ?? '',
            bgColor: colorToHex(s.defaultAdministratorBackgroundColor, '#2a75b2'),
            autoLogout: s.administratorAutoLogoutIntervalEnabled === true,
            autoLogoutInterval: String(s.administratorAutoLogoutIntervalField ?? 5),
            clearMap: s.clearGlobalMap === true,
            queueBuffer: String(s.queueBufferSize ?? ''),
            metaCols,
            metaSource: hasCol('SOURCE'), metaType: hasCol('TYPE'), metaVersion: hasCol('VERSION'),
            smtpHost: s.smtpHost ?? '', smtpPort: s.smtpPort ?? '',
            smtpTimeout: s.smtpTimeout ?? '', smtpFrom: s.smtpFrom ?? '',
            smtpSecure: String(s.smtpSecure || 'none').toLowerCase(),
            smtpAuth: s.smtpAuth === true,
            smtpUsername: s.smtpUsername ?? '', smtpPassword: s.smtpPassword ?? '',
            loginNotification: s.loginNotificationEnabled === true,
            loginNotificationMessage: s.loginNotificationMessage ?? ''
        });
    }

    function save() { return withEditorSave(saveUnlocked); }

    async function saveUnlocked() {
        if (!current()) return false;
        const f = formRef.current;
        if (!f || !settingsRef.current) return;
        const settings = { ...settingsRef.current };
        // Swing accepts up to two digits and checks the range only when enabled.
        const interval = /^\d{1,2}$/.test(f.autoLogoutInterval) ? Number(f.autoLogoutInterval) : null;
        if (f.autoLogout && (interval === null || interval < 1 || interval > 60)) {
            toast('Auto Logout Interval must be a whole number from 1 to 60 minutes.', 'warn');
            return false;
        }
        try {
            settings.environmentName = f.envName;
            settings.serverName = f.srvName;
            const alpha = settings.defaultAdministratorBackgroundColor?.alpha ?? 255;
            settings.defaultAdministratorBackgroundColor = hexToColor(f.bgColor, alpha);
            settings.administratorAutoLogoutIntervalEnabled = f.autoLogout;
            if (interval === null) delete settings.administratorAutoLogoutIntervalField;
            else settings.administratorAutoLogoutIntervalField = interval;

            settings.clearGlobalMap = f.clearMap;
            if (String(f.queueBuffer) !== '') settings.queueBufferSize = parseInt(f.queueBuffer, 10);
            else delete settings.queueBufferSize;

            /* Rebuild defaultMetaDataColumns: known columns follow the
               checkboxes, unknown entries are preserved untouched. */
            const next: any[] = [];
            for (const name of ['SOURCE', 'TYPE', 'VERSION']) {
                const on = { SOURCE: f.metaSource, TYPE: f.metaType, VERSION: f.metaVersion }[name];
                if (!on) continue;
                next.push(f.metaCols.find((c: any) => String(c.name || '').toUpperCase() === name) || (DEFAULT_META_COLUMNS as any)[name]);
            }
            for (const c of f.metaCols) {
                const n = String(c.name || '').toUpperCase();
                if (n !== 'SOURCE' && n !== 'TYPE' && n !== 'VERSION') next.push(c);
            }
            settings.defaultMetaDataColumns = Array.isArray(settings.defaultMetaDataColumns)
                ? next : { metaDataColumn: next };

            settings.smtpHost = f.smtpHost;
            settings.smtpPort = f.smtpPort;
            settings.smtpTimeout = f.smtpTimeout;
            settings.smtpFrom = f.smtpFrom;
            settings.smtpSecure = f.smtpSecure;
            settings.smtpAuth = f.smtpAuth;
            settings.smtpUsername = f.smtpUsername;
            settings.smtpPassword = f.smtpPassword;

            settings.loginNotificationEnabled = f.loginNotification;
            settings.loginNotificationMessage = f.loginNotificationMessage;

            await api.server.setSettings(settings);
            if (!current()) return false;
            // Re-tint the rail + topbar live with the saved color.
            applyEnvironmentColor(settings.defaultAdministratorBackgroundColor);
            toast('Server settings saved');
            ctx.markClean();
            return true;
        } catch (e: any) {
            if (!current()) return false;
            toast(`Save failed: ${e.message}`, 'error');
            return false;
        }
    }

    // The task pane + ctx.setSave are registered ONCE (mount); they run the
    // LATEST load/save/form through refs.
    const formRef = useRef<any>(null);
    formRef.current = form;
    const loadRef = useRef(load);
    loadRef.current = load;
    const saveRef = useRef(save);
    saveRef.current = save;

    function sendTestEmail() {
        if (!current()) return;
        const f = formRef.current;
        if (!f) return;
        /* Properties keys verified against SettingsPanelServer.sendTestEmail():
           port, encryption, host, timeout, authentication, username,
           password, toAddress, fromAddress. */
        const toInput = textInput(f.smtpFrom);
        modal({
            title: 'Send Test Email',
            body: field('To address', toInput),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Send', primary: true,
                    onClick: async () => {
                        if (!current()) return;
                        try {
                            const props = listToProps([
                                { name: 'port', value: f.smtpPort },
                                { name: 'encryption', value: f.smtpSecure },
                                { name: 'host', value: f.smtpHost },
                                { name: 'timeout', value: f.smtpTimeout },
                                { name: 'authentication', value: String(f.smtpAuth) },
                                { name: 'username', value: f.smtpUsername },
                                { name: 'password', value: f.smtpPassword },
                                { name: 'toAddress', value: toInput.value },
                                { name: 'fromAddress', value: f.smtpFrom }
                            ]);
                            const response = await api.server.testEmail(props);
                            if (!current()) return;
                            const message = (response && typeof response === 'object' ? response.message : response) || 'Test email sent';
                            const failed = response && typeof response === 'object' && response.type && response.type !== 'SUCCESS';
                            toast(String(message), failed ? 'error' : 'info');
                        } catch (e: any) {
                            if (!current()) return;
                            toast(`Test email failed: ${e.message}`, 'error');
                            return false;
                        }
                    }
                }
            ]
        });
    }

    async function backupConfig() {
        if (!current()) return;
        try {
            // Open the Save dialog within the click gesture; fetch inside the callback.
            await saveFile('server-configuration.xml', 'application/xml', async () => {
                const res = await engineFetch(apiUrl('/server/configuration'), {
                    headers: { 'Accept': 'application/xml', 'X-Requested-With': 'OpenIntegrationEngine-WebAdmin' },
                    credentials: 'same-origin'
                });
                if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
                const text = await res.text();
                assertEngineResponse(res);
                return text;
            }, () => { if (!current()) throw new Error('The settings editor is no longer active.'); });
        } catch (e: any) {
            if (current()) toast(`Backup failed: ${e.message}`, 'error');
        }
    }

    // Swing alertInformation / "Select an Option" dialogs (pre-line renders \n).
    function migrationDialog(verdict: any) {
        if (verdict.action === 'block') {
            return new Promise((resolve: any) => modal({
                title: 'Information',
                body: h('div', { style: 'white-space: pre-line' }, verdict.message),
                onClose: () => resolve(false),
                buttons: [{ label: 'OK', primary: true, onClick: () => resolve(false) }]
            }));
        }
        return new Promise((resolve: any) => modal({
            title: 'Select an Option',
            body: h('div', { style: 'white-space: pre-line' }, verdict.message),
            onClose: () => resolve(false),
            buttons: [
                { label: 'No', onClick: () => resolve(false) },
                { label: 'Yes', primary: true, onClick: () => resolve(true) }
            ]
        }));
    }

    async function restoreConfig() {
        if (!current()) return;
        let file;
        try { file = await pickFile('.xml'); }
        catch (e: any) { if (current()) toast(`Restore failed: ${e.message}`, 'error'); return; }
        if (!current() || !file) return;
        // Swing promptObjectMigration("server configuration") before the restore prompt.
        let doc: XMLDocument;
        try {
            doc = parseMessageDocument(String(file.content || '').trim());
            checkImportedMetaData(doc.documentElement);
        } catch (e: any) {
            toast(`Restore failed: ${e.message}`, 'error');
            return;
        }
        const verdict = checkImportVersionFromDoc(doc, 'server configuration');
        if (verdict.action !== 'ok' && !await migrationDialog(verdict)) return;
        if (!current()) return;
        // Match the Swing import prompt: deploy ON by default, overwrite config map OFF.
        const deployCheck = checkbox('Deploy all channels after import', true);
        const overwriteCheck = checkbox('Overwrite Configuration Map', false);
        // Swing labels the prompt with the configuration's saved date; fall back to the file name.
        const dateMatch = String(file.content || '').match(/<date>([^<]*)<\/date>/);
        const source = (dateMatch && dateMatch[1].trim()) || file.name;
        modal({
            title: 'Restore Server Configuration',
            body: h('div',
                h('div.mb-[14px]',
                    `Import configuration from ${source}? WARNING: This will overwrite all current channels, ` +
                    'alerts, server properties, and plugin properties.'),
                deployCheck.el,
                overwriteCheck.el),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'Restore', danger: true,
                    onClick: async () => {
                        if (!current()) return;
                        try {
                            await api.put('/server/configuration', file.content, {
                                contentType: 'application/xml',
                                params: {
                                    deploy: deployCheck.input.checked,
                                    overwriteConfigMap: overwriteCheck.input.checked
                                }
                            });
                            if (!current()) return;
                            toast('Server configuration restored');
                            loadRef.current();
                        } catch (e: any) {
                            if (!current()) return;
                            toast(`Restore failed: ${e.message}`, 'error');
                            return false;
                        }
                    }
                }
            ]
        });
    }

    async function clearAllStatistics() {
        if (!current()) return;
        if (await confirmDialog('Clear All Statistics',
            'Clear the statistics (received, filtered, sent, errored) for all channels and connectors? This cannot be undone.',
            { danger: true, okLabel: 'Clear' })) {
            if (!current()) return;
            try {
                await api.statistics.clearAll();
                if (!current()) return;
                toast('All statistics cleared');
            } catch (e: any) {
                if (!current()) return;
                toast(`Clear failed: ${e.message}`, 'error');
            }
        }
    }

    useEffect(() => {
        ctx.setSave(() => saveRef.current());
        ctx.setTasks('Server Tasks', [
            taskButton('Refresh', 'refresh', () => loadRef.current(), { task: 'doRefresh', group: 'settings_Server' }),
            taskButton('Save', 'save', () => saveRef.current(), { primary: true, task: 'doSave', group: 'settings_Server' }),
            '-',
            taskButton('Backup Config', 'export', backupConfig, { task: 'doBackup', group: 'settings_Server' }),
            taskButton('Restore Config', 'import', restoreConfig, { task: 'doRestore', group: 'settings_Server' }),
            taskButton('Clear All Statistics', 'clear', clearAllStatistics, { danger: true, task: 'doClearAllStats', group: 'settings_Server' })
        ]);
        loadRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (loadError) return <TabLoadFailed error={loadError} />;
    if (!form) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    /* Live preview of the rail + topbar tint in both light and dark mode
       (Swing's color-chooser Preview panel), updating as the color changes. */
    const previewColor = hexToColor(form.bgColor, 255);
    const miniPreview = (dark: boolean) => {
        const palette = environmentColorVars(previewColor, dark)!;
        const surf = dark ? darkSurfaceTint(previewColor) : null;
        const paneBg = surf ? surf['--bg1'] : (dark ? '#111922' : '#f4f7fa');
        return (
            <div className="w-[190px]">
                <div className="text-[10px] text-text-faint mb-[3px] uppercase tracking-[0.1em]">{dark ? 'Dark mode' : 'Light mode'}</div>
                <div className="border border-line rounded overflow-hidden" style={{ background: palette.railBg, color: palette.fg }}>
                    <div className="py-[5px] px-[9px] text-[11px] font-[650]">Settings</div>
                    <div className="flex min-h-16">
                        <div className="py-[7px] px-2 w-16 text-[10px]">
                            <div className="font-bold tracking-[0.14em] mb-[3px]">TASKS</div>
                            <div className="px-1">Channels</div>
                            <div className="px-1">Messages</div>
                            <div className="px-1 rounded-sm font-[640]" style={{ background: 'color-mix(in srgb, currentColor 16%, transparent)', boxShadow: 'inset 2px 0 0 currentColor' }}>Settings</div>
                        </div>
                        <div className="flex-1 p-2 text-[11px]" style={{ color: dark ? '#c8d4e0' : '#33414f', background: paneBg }}>Sample Text</div>
                    </div>
                </div>
            </div>
        );
    };

    return (
        <>
            <div className="panel">
                <div className="panel-header">General</div>
                <div className="panel-body"><div className="form-grid">
                    <Field label="Environment name">
                        <input type="text" value={form.envName} onChange={(e: any) => patch({ envName: e.target.value })} />
                    </Field>
                    <Field label="Server name">
                        <input type="text" value={form.srvName} onChange={(e: any) => patch({ srvName: e.target.value })} />
                    </Field>
                    <Field label="Default Background Color">
                        <div className="flex items-center">
                            <input type="color" className="w-[60px] p-0.5 h-8" value={form.bgColor}
                                onChange={(e: any) => patch({ bgColor: e.target.value })} />
                            {/* Reset the picker to the engine default (ServerSettings.DEFAULT_COLOR = 0x2A75B2). */}
                            <button type="button" className="btn ml-2" title="Reset to the default background color"
                                onClick={() => patch({ bgColor: '#2a75b2' })}>Restore Default</button>
                        </div>
                    </Field>
                    <div className="field span-2">
                        <label>Preview</label>
                        <div className="flex gap-3.5 flex-wrap">{miniPreview(false)}{miniPreview(true)}</div>
                    </div>
                    <Field label="Enable Auto Logout">
                        <YesNo value={form.autoLogout} onChange={(v: any) => patch({ autoLogout: v })} />
                    </Field>
                    <Field label="Auto Logout Interval (minutes)">
                        <input type="number" min="1" max="60" step="1" disabled={!form.autoLogout} value={form.autoLogoutInterval}
                            onChange={(e: any) => patch({ autoLogoutInterval: e.target.value })} />
                    </Field>
                </div></div>
            </div>
            <div className="panel">
                <div className="panel-header">Channel</div>
                <div className="panel-body"><div className="form-grid">
                    <Field label="Clear global map on redeploy">
                        <YesNo value={form.clearMap} onChange={(v: any) => patch({ clearMap: v })} />
                    </Field>
                    <Field label="Default Queue Buffer Size">
                        <input type="number" min="1" value={form.queueBuffer}
                            onChange={(e: any) => patch({ queueBuffer: e.target.value })} />
                    </Field>
                    <Field label="Default Metadata Columns">
                        <div className="radio-group inline-row">
                            <label className="check"><input type="checkbox" checked={form.metaSource} onChange={(e: any) => patch({ metaSource: e.target.checked })} />Source</label>
                            <label className="check"><input type="checkbox" checked={form.metaType} onChange={(e: any) => patch({ metaType: e.target.checked })} />Type</label>
                            <label className="check"><input type="checkbox" checked={form.metaVersion} onChange={(e: any) => patch({ metaVersion: e.target.checked })} />Version</label>
                        </div>
                    </Field>
                </div></div>
            </div>
            <div className="panel">
                <div className="panel-header">Email</div>
                <div className="panel-body"><div className="form-grid">
                    <Field label="SMTP Host">
                        <div className="flex items-center gap-2">
                            <input type="text" value={form.smtpHost} onChange={(e: any) => patch({ smtpHost: e.target.value })} />
                            <button type="button" className="btn whitespace-nowrap" onClick={sendTestEmail}>
                                <span className="inline-flex" ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon('mail')); }} />Send Test Email
                            </button>
                        </div>
                    </Field>
                    <Field label="SMTP Port">
                        <input type="text" value={form.smtpPort} onChange={(e: any) => patch({ smtpPort: e.target.value })} />
                    </Field>
                    <Field label="Send Timeout (ms)">
                        <input type="text" value={form.smtpTimeout} onChange={(e: any) => patch({ smtpTimeout: e.target.value })} />
                    </Field>
                    <Field label="Default From Address">
                        <input type="text" value={form.smtpFrom} onChange={(e: any) => patch({ smtpFrom: e.target.value })} />
                    </Field>
                    <Field label="Secure Connection">
                        <RadioGroup value={form.smtpSecure} onChange={(v: any) => patch({ smtpSecure: v })} options={[
                            { value: 'none', label: 'None' },
                            { value: 'tls', label: 'STARTTLS' },
                            { value: 'ssl', label: 'SSL' }
                        ]} />
                    </Field>
                    <Field label="Require Authentication">
                        <YesNo value={form.smtpAuth} onChange={(v: any) => patch({ smtpAuth: v })} />
                    </Field>
                    <Field label="Username">
                        <input type="text" disabled={!form.smtpAuth} value={form.smtpUsername}
                            onChange={(e: any) => patch({ smtpUsername: e.target.value })} />
                    </Field>
                    <Field label="Password">
                        {/* SMTP relay credential, not the user's own login — don't
                            let the browser save or autofill it (#24). */}
                        <input type="password" autoComplete="off" disabled={!form.smtpAuth} value={form.smtpPassword}
                            onChange={(e: any) => patch({ smtpPassword: e.target.value })} />
                    </Field>
                </div></div>
            </div>
            <div className="panel">
                <div className="panel-header">Notification</div>
                <div className="panel-body">
                    <Field label="Require Login Notification and Consent">
                        <YesNo value={form.loginNotification} onChange={(v: any) => patch({ loginNotification: v })} />
                    </Field>
                    <Field label="Login Notification">
                        <textarea disabled={!form.loginNotification} value={form.loginNotificationMessage}
                            onChange={(e: any) => patch({ loginNotificationMessage: e.target.value })} />
                    </Field>
                </div>
            </div>
        </>
    );
}

/* =============================================================================
   Tab 2 — Channel tags
   ChannelTag: { id, name, channelIds (set of string), backgroundColor (Color) }
   ============================================================================ */

function fixTagName(name: any) {
    const fixed = String(name || '').replace(/[^a-zA-Z_0-9\-\s]/g, '').slice(0, 24);
    return fixed.trim() === '' ? '_' : fixed;
}

function channelIdNamePairs(raw: any) {
    const out: any[] = [];
    if (raw && typeof raw === 'object' && raw.entry !== undefined) {
        for (const e of api.asList(raw.entry)) {
            if (!e || typeof e !== 'object') continue;
            const s = e.string;
            if (Array.isArray(s)) out.push({ id: String(s[0] ?? ''), name: String(s[1] ?? s[0] ?? '') });
            else if (s !== undefined) out.push({ id: String(s), name: String(s) });
        }
    } else if (raw && typeof raw === 'object') {
        for (const [id, name] of Object.entries(raw)) {
            if (id.startsWith('@')) continue;
            out.push({ id, name: String(name ?? id) });
        }
    }
    out.sort((a: any, b: any) => a.name.localeCompare(b.name));
    return out;
}

/* =============================================================================
   Tab 2 — Administrator (browser preferences)
   The web-admin equivalent of the Swing SettingsPanelAdministrator, slimmed to
   the settings that actually apply to a browser client (System / User
   Preferences); stored per-browser via core/prefs.js.
   ============================================================================ */

function AdministratorTab({ ctx }: any) {
    const current = useSettingsSession();
    // Message dialogs can change these preferences in another tab. Keep only an
    // explicit edit in the form so unrelated saves never replay an old value.
    const warnOnSearch = useSyncExternalStore(onPrefsChange, () => getPref('textSearchWarning') !== false);
    const showChooser = useSyncExternalStore(onPrefsChange, () => getPref('messageBrowserShowAttachmentTypeDialog') !== false);
    const [form, setForm] = useState<any>(null);
    // An explicit edit still counts when the user returns to the initial
    // value. Another tab may have changed that same preference meanwhile.
    const edits = useRef<Record<string, unknown>>({});
    const patch = (p: any) => {
        Object.assign(edits.current, p);
        setForm((f: any) => ({ ...f, ...p }));
    };
    const loadSequence = useRef(0);
    const userId = getState('user')?.id;

    const yesNoAskValue = (val: any) => (['yes', 'no', 'ask'].includes(val) ? val : 'ask');
    const builderValue = (val: any) => (['ask', 'classic', 'guided'].includes(val) ? val : 'ask');
    const fontUiValue = (val: any) => (FONT_UI_OPTIONS.includes(val) ? val : 'inter');
    const fontMonoValue = (val: any) => (FONT_MONO_OPTIONS.includes(val) ? val : 'jetbrains');

    function localPreferences(f: any) {
        const values = {
            dashboardRefreshSeconds: f.dashRefresh === undefined ? undefined
                : Math.max(1, parseInt(f.dashRefresh, 10) || DASHBOARD_REFRESH_SECONDS),
            messagePageSize: f.msgPageSize === undefined ? undefined : Number(f.msgPageSize),
            eventPageSize: f.evtPageSize === undefined ? undefined : Number(f.evtPageSize),
            formatMessages: f.formatMsgs,
            messageBrowserShowAttachmentTypeDialog: f.showAttachmentTypeDialog,
            textSearchWarning: f.textSearchWarning,
            confirmReprocessRemove: f.confirmReprocess,
            filterTransformerShowIteratorDialog: f.showIteratorDialog,
            importLibrariesWithChannels: f.importLibs,
            exportLibrariesWithChannels: f.exportLibs,
            newChannelDefault: f.newChannelDefault,
            newAlertDefault: f.newAlertDefault,
            showViewSwitch: f.showViewSwitch,
            tableDensity: f.tableDensity,
            fontUi: f.fontUi,
            fontMono: f.fontMono
        };
        return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    }

    async function load() {
        if (!current()) return;
        const sequence = ++loadSequence.current;
        const initial = {
            dashRefresh: String(getPref('dashboardRefreshSeconds') ?? ''),
            msgPageSize: String(Number(getPref('messagePageSize')) || PREF_DEFAULTS.messagePageSize),
            evtPageSize: String(Number(getPref('eventPageSize')) || PREF_DEFAULTS.eventPageSize),
            formatMsgs: getPref('formatMessages') !== false,
            confirmReprocess: getPref('confirmReprocessRemove') !== false,
            showIteratorDialog: getPref('filterTransformerShowIteratorDialog') !== false,
            importLibs: yesNoAskValue(getPref('importLibrariesWithChannels')),
            exportLibs: yesNoAskValue(getPref('exportLibrariesWithChannels')),
            newChannelDefault: builderValue(getPref('newChannelDefault')),
            newAlertDefault: builderValue(getPref('newAlertDefault')),
            showViewSwitch: getPref('showViewSwitch') !== false,
            theme: document.documentElement.dataset.theme || 'light',
            tableDensity: getPref('tableDensity') || 'normal',
            fontUi: fontUiValue(getPref('fontUi')),
            fontMono: fontMonoValue(getPref('fontMono')),
            bgMode: 'loading',
            bgColor: '#2a75b2'
        };
        edits.current = {};
        setForm(initial);
        const [server, preference] = await Promise.all([
            api.server.publicSettings().catch(() => api.server.settings()).catch(() => null),
            userId != null ? api.users.getPreference(userId, 'backgroundColor', { raw: true }).catch(() => null) : null
        ]);
        if (!current() || sequence !== loadSequence.current) return;
        const override = parseColorPref(preference);
        // Local preferences can be edited while the engine supplies the color.
        setForm((f: any) => ({
            ...f,
            bgMode: override ? 'custom' : 'default',
            bgColor: colorToHex(override, '#2a75b2'),
            serverDefaultColor: server?.defaultAdministratorBackgroundColor
        }));
    }

    function save() { return withEditorSave(saveUnlocked); }

    async function saveUnlocked() {
        if (!current()) return false;
        const f = formRef.current;
        if (!f) return false;
        for (const [key, label] of [['msgPageSize', 'Message browser page size'], ['evtPageSize', 'Event browser page size']]) {
            if (!/^\d{1,3}$/.test(f[key]) || Number(f[key]) < 1) {
                toast(`${label} must be a whole number from 1 to 999.`, 'error');
                return false;
            }
        }
        // Merge only edits since load or the last local save. Another tab
        // may have changed untouched fields while this form was open.
        setPrefs(localPreferences(edits.current));
        edits.current = {};
        if (f.showAttachmentTypeDialog !== undefined || f.textSearchWarning !== undefined) {
            setForm((latest: any) => ({ ...latest, showAttachmentTypeDialog: undefined, textSearchWarning: undefined }));
        }
        setTheme(f.theme);
        setTableDensity(f.tableDensity);   // takes effect now, like the theme
        setFontUi(f.fontUi);
        setFontMono(f.fontMono);
        // Persist the per-user color override (or clear it) and re-tint live.
        // Swing (SettingsPanelAdministrator.doSave) writes this as a single
        // preference: setUserPreference(id, "backgroundColor", <awt-color xml>).
        // The whole-map PUT deserializes to a Java Properties server-side and
        // 500s on the <awt-color> value (issue #10), so mirror Swing exactly
        // and set just the one key (stored verbatim, no server-side parsing).
        if (userId != null && f.bgMode !== 'loading') {
            try {
                let effective, value;
                if (f.bgMode === 'custom') {
                    const c = hexToColor(f.bgColor, 255);
                    value = serializeColorPref(c);   // <awt-color> XML (Swing-compatible)
                    effective = c;
                } else {
                    // Swing clears the override by writing ObjectXMLSerializer
                    // .serialize(null) === "<null/>" (NOT an empty string). Match
                    // it: both tools read a non-<awt-color> value as server
                    // default, and a non-empty value avoids an Oracle edge case
                    // where '' -> NULL breaks the insert/update existence check
                    // and can duplicate the preference row.
                    value = '<null/>';
                    effective = f.serverDefaultColor;
                }
                await api.users.setPreference(userId, 'backgroundColor', value);
                if (!current()) return false;
                applyEnvironmentColor(effective);
            } catch (e: any) {
                if (!current()) return false;
                toast(`Could not save background color: ${e.message}`, 'error');
                return false;
            }
        }
        ctx.markClean();
        toast('Preferences saved');
        return true;
    }

    function restoreDefaults() {
        // resetPrefs persists immediately, so keep the live document in the same
        // committed state. Programmatic form changes do not fire the tab host's
        // dirty listeners; this action is complete, not a pending edit.
        resetPrefs();
        setTableDensity(PREF_DEFAULTS.tableDensity);
        setFontUi(PREF_DEFAULTS.fontUi);
        setFontMono(PREF_DEFAULTS.fontMono);
        loadRef.current();
        ctx.markClean();
        toast('Preferences reset to defaults');
    }

    const formRef = useRef<any>(null);
    formRef.current = form;
    const loadRef = useRef(load);
    loadRef.current = load;
    const saveRef = useRef(save);
    saveRef.current = save;

    useEffect(() => {
        ctx.setSave(() => saveRef.current());
        ctx.setTasks('Administrator Tasks', [
            taskButton('Refresh', 'refresh', () => loadRef.current(), { task: 'doRefresh', group: 'settings_Administrator' }),
            taskButton('Save', 'save', () => saveRef.current(), { primary: true, task: 'doSave', group: 'settings_Administrator' }),
            taskButton('Restore Defaults', 'refresh', restoreDefaults, { task: 'doSetAdminDefaults', group: 'settings_Administrator' })
        ]);
        loadRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!form) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    const previewColor = form.bgMode === 'custom' ? hexToColor(form.bgColor) : form.serverDefaultColor;
    const previewDark = form.theme === 'dark';
    const previewPalette = environmentColorVars(previewColor, previewDark);
    const previewStyle = previewPalette ? {
        '--rail-bg': previewPalette.railBg,
        '--rail-fg': previewPalette.fg,
        ...(previewDark ? darkSurfaceTint(previewColor) : null)
    } as CSSProperties : undefined;

    return (
        <>
            <div className="panel">
                <div className="panel-header">System Preferences</div>
                <div className="panel-body">
                    <PrefRow label="Dashboard refresh interval (seconds)">
                        <input type="number" min="1" value={form.dashRefresh}
                            onChange={(e: any) => patch({ dashRefresh: e.target.value })} />
                    </PrefRow>
                    <PrefRow label="Message browser page size">
                        <input type="number" min="1" max="999" step="1" aria-label="Message browser page size"
                            value={form.msgPageSize} onChange={(e: any) => patch({ msgPageSize: e.target.value })} />
                    </PrefRow>
                    <PrefRow label="Event browser page size">
                        <input type="number" min="1" max="999" step="1" aria-label="Event browser page size"
                            value={form.evtPageSize} onChange={(e: any) => patch({ evtPageSize: e.target.value })} />
                    </PrefRow>
                    <PrefRow label="Format text in message browser">
                        <YesNo value={form.formatMsgs} onChange={(v: any) => patch({ formatMsgs: v })} />
                    </PrefRow>
                    <PrefRow label="Message browser attachment type dialog">
                        <div title="Show the viewer chooser for every attachment. Choose No to hide it when the MIME type matches a viewer.">
                            <YesNo value={form.showAttachmentTypeDialog ?? showChooser}
                                onChange={(v: boolean) => patch({ showAttachmentTypeDialog: v })} />
                        </div>
                    </PrefRow>
                    <PrefRow label="Message browser text search confirmation:">
                        <div title="Show a confirmation dialog in the message browser when attempting a text search, warning users that the query may take a long time depending on the amount of messages being searched.">
                            <YesNo value={form.textSearchWarning ?? warnOnSearch}
                                onChange={(v: boolean) => patch({ textSearchWarning: v })} />
                        </div>
                    </PrefRow>
                    <PrefRow label="Reprocess/remove messages confirmation">
                        <YesNo value={form.confirmReprocess} onChange={(v: any) => patch({ confirmReprocess: v })} />
                    </PrefRow>
                    <PrefRow label="Show iterator dialog in filter/transformer editors">
                        <YesNo value={form.showIteratorDialog} onChange={(v: any) => patch({ showIteratorDialog: v })} />
                    </PrefRow>
                    <PrefRow label="Import code template libraries with channels">
                        <select value={form.importLibs} onChange={(e: any) => patch({ importLibs: e.target.value })}>
                            <option value="yes">Yes</option><option value="no">No</option><option value="ask">Ask</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Export code template libraries with channels">
                        <select value={form.exportLibs} onChange={(e: any) => patch({ exportLibs: e.target.value })}>
                            <option value="yes">Yes</option><option value="no">No</option><option value="ask">Ask</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Default new-channel builder">
                        <select value={form.newChannelDefault} onChange={(e: any) => patch({ newChannelDefault: e.target.value })}>
                            <option value="ask">Ask each time</option><option value="classic">Classic editor</option><option value="guided">Wizard</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Default new-alert builder">
                        <select value={form.newAlertDefault} onChange={(e: any) => patch({ newAlertDefault: e.target.value })}>
                            <option value="ask">Ask each time</option><option value="classic">Classic editor</option><option value="guided">Wizard</option>
                        </select>
                    </PrefRow>
                    <PrefRow label={'Show "switch view" in the channel/alert editor'}>
                        <YesNo value={form.showViewSwitch} onChange={(v: any) => patch({ showViewSwitch: v })} />
                    </PrefRow>
                </div>
            </div>
            <div className="panel">
                <div className="panel-header">User Preferences</div>
                <div className="panel-body">
                    {/* The pending choices, before Save applies them to the app.
                        Theme, density and the typeface pair are plain data attributes,
                        and the app's own rules key off them without needing :root — so
                        the very CSS that dresses the app dresses this sample, with no
                        second set of styles to drift. It sits ABOVE the controls
                        because this panel is the last on a long tab: below them it
                        fell off the fold, and a preview you have to scroll to is one
                        nobody sees change. The counts column is .num so the Data font
                        choice is visible here too. */}
                    <div className="pref-preview" data-theme={form.theme}
                        data-table-density={form.tableDensity}
                        data-font-ui={form.fontUi} data-font-mono={form.fontMono}
                        style={previewStyle}>
                        <div className="pref-preview-label">Preview</div>
                        <div className="pref-preview-frame">
                            <div className="pref-preview-rail">
                                <span className="pref-preview-brand" /><span /><span /><span />
                            </div>
                            <table className="dt">
                                <thead>
                                    <tr><th>Status</th><th>Name</th><th className="num">Received</th></tr>
                                </thead>
                                <tbody>
                                    {[
                                        ['ok', 'Started', 'Demo Channel', '48,316'],
                                        ['ok', 'Started', 'HL7 Inbound', '12,004'],
                                        ['warn', 'Paused', 'DICOM Sender', '1,204'],
                                        ['ok', 'Started', 'Web Demonstration', '860'],
                                        ['err', 'Stopped', 'Example - Validate XSD', '0'],
                                        ['ok', 'Started', 'Global Router', '9,431'],
                                        ['ok', 'Started', 'File Drop', '77'],
                                    ].map(([pip, state, name, count]) => (
                                        <tr key={name}>
                                            <td><span className={'pip ' + pip} /> {state}</td>
                                            <td>{name}</td><td className="num">{count}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                    <PrefRow label="Table density">
                        <select value={form.tableDensity} onChange={(e: any) => patch({ tableDensity: e.target.value })}>
                            <option value="compact">Compact</option>
                            <option value="normal">Normal</option>
                            <option value="wide">Wide</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Theme">
                        <select value={form.theme} onChange={(e: any) => patch({ theme: e.target.value })}>
                            <option value="light">Light</option>
                            <option value="dark">Dark</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="UI font">
                        <select value={form.fontUi} onChange={(e: any) => patch({ fontUi: e.target.value })}>
                            <option value="inter">Inter (default)</option>
                            <option value="plex">IBM Plex Sans</option>
                            <option value="b612">B612 — avionics</option>
                            <option value="martian">Martian Mono — terminal</option>
                            <option value="system">System</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Data font">
                        <select value={form.fontMono} onChange={(e: any) => patch({ fontMono: e.target.value })}>
                            <option value="jetbrains">JetBrains Mono (default)</option>
                            <option value="plexmono">IBM Plex Mono</option>
                            <option value="b612mono">B612 Mono — avionics</option>
                            <option value="martian">Martian Mono — terminal</option>
                            <option value="system">System</option>
                        </select>
                    </PrefRow>
                    <PrefRow label="Background color">
                        <div className="flex items-center">
                            <select value={form.bgMode} disabled={form.bgMode === 'loading'}
                                onChange={(e: any) => patch({ bgMode: e.target.value })}>
                                {form.bgMode === 'loading' && <option value="loading">Loading color…</option>}
                                <option value="default">Server Default</option>
                                <option value="custom">Custom</option>
                            </select>
                            <input type="color" className="w-[60px] p-0.5 h-8 ml-2" disabled={form.bgMode !== 'custom'}
                                value={form.bgColor} onChange={(e: any) => patch({ bgColor: e.target.value })} />
                        </div>
                    </PrefRow>
                </div>
            </div>
        </>
    );
}

function TagsTab({ ctx }: any) {
    const current = useSettingsSession();
    /* Edit-session model: tag objects are mutated in place (their identity is
       the setChannelTags payload); mutations bump the container to repaint.
       Modal-driven mutations (add/edit/remove) call ctx.markDirty() explicitly —
       modals live outside the tab host, so their edits never bubble into the
       auto-dirty listeners (the legacy builder silently missed them). */
    const [tags, setTags] = useState<any>(null);          // null = loading
    const tagsNowRef = useRef(tags);
    tagsNowRef.current = tags;
    const loadGenRef = useRef(0);
    const [allChannels, setAllChannels] = useState([] as any[]);
    const [selectedId, setSelectedId] = useState<any>(null);
    const [chFilter, setChFilter] = useState('');
    const [loadError, setLoadError] = useState<any>(null);
    const tableRef = useRef<any>(null);

    const tagChannelIds = (tag: any) => api.asList(tag.channelIds, 'string').map(String);
    const setTagChannelIds = (tag: any, ids: any) => { tag.channelIds = ids.length ? { string: ids } : ''; };
    const channelCount = (tag: any) => tagChannelIds(tag).length;
    const touch = () => setTags((prev: any) => (prev ? prev.slice() : prev));

    const currentTag = (tags || []).find((t: any) => t.id === selectedId) || null;
    const canEdit = (tag?: any) => current() && !getState('editorSave') && !!tagsNowRef.current
        && (!tag || tagsNowRef.current.includes(tag));

    async function load() {
        if (!current()) return;
        // A manual Refresh can supersede the initial read. Only the latest
        // complete pair may authorize a full-set replacement.
        const gen = ++loadGenRef.current;
        setLoadError(null);
        try {
            const [tagList, idsAndNames] = await Promise.all([
                api.server.channelTags(),
                api.channels.idsAndNames()
            ]);
            if (!current() || gen !== loadGenRef.current) return;
            setAllChannels(channelIdNamePairs(idsAndNames));
            setTags(tagList);
            setSelectedId(null);
            tableRef.current?.clearSelection();
        } catch (e: any) {
            if (!current() || gen !== loadGenRef.current) return;
            toast(`Failed to load tags: ${e.message}`, 'error');
            if (!tagsNowRef.current) setLoadError(String(e.message || e));
        }
    }

    function visibleChannels() {
        const filter = chFilter.trim().toLowerCase();
        return filter ? allChannels.filter(c => c.name.toLowerCase().includes(filter)) : allChannels;
    }

    function toggleChannel(tag: any, id: any, on: any) {
        if (!canEdit(tag)) return;
        const cur = new Set(tagChannelIds(tag));
        if (on) cur.add(id); else cur.delete(id);
        setTagChannelIds(tag, [...cur]);
        touch();
    }

    function bulkSelect(checked: any) {
        if (!canEdit()) return;
        const tag = tagsNowRef.current?.find((t: any) => t.id === selectedId) || null;
        if (!tag) { toast('Select a tag first', 'warn'); return; }
        const cur = new Set(tagChannelIds(tag));
        for (const ch of visibleChannels()) {
            if (checked) cur.add(ch.id); else cur.delete(ch.id);
        }
        setTagChannelIds(tag, [...cur]);
        touch();
        ctx.markDirty();
    }

    async function addTag() {
        if (!canEdit()) return;
        const list = tagsNowRef.current;
        const name = await promptDialog('New Tag', 'Tag name');
        if (!canEdit() || tagsNowRef.current !== list || name === null || name.trim() === '') return;
        setTags([...list, {
            id: crypto.randomUUID(),
            name: fixTagName(name),
            channelIds: '',
            backgroundColor: randomPastel()
        }]);
        ctx.markDirty();
    }

    function editTag(tag: any) {
        if (!canEdit(tag)) return;
        const nameInput = textInput(tag.name || '', { maxlength: 24, title: 'Letters, numbers, spaces, - and _ only (max 24 chars)' });
        const colorInput = h('input', { type: 'color', value: colorToHex(tag.backgroundColor), class: 'w-[60px] p-0.5' });
        modal({
            title: 'Edit Tag',
            body: h('div',
                field('Name', nameInput),
                field('Color', colorInput)),
            buttons: [
                { label: 'Cancel' },
                {
                    label: 'OK', primary: true,
                    onClick: () => {
                        if (!canEdit(tag)) return;
                        tag.name = fixTagName(nameInput.value);
                        const alpha = tag.backgroundColor && tag.backgroundColor.alpha !== undefined
                            ? tag.backgroundColor.alpha : 255;
                        tag.backgroundColor = hexToColor((colorInput as any).value, alpha);
                        touch();
                        ctx.markDirty();
                    }
                }
            ]
        });
    }

    async function removeTag(tagArg: any) {
        if (!canEdit(tagArg)) return;
        const tag = tagArg || tagsNowRef.current?.find((t: any) => t.id === selectedId) || null;
        if (!tag) { toast('Select a tag first', 'warn'); return; }
        if (await confirmDialog('Remove Tag', `Remove tag "${tag.name}"? Save to apply.`, { danger: true, okLabel: 'Remove' })) {
            if (!canEdit(tag)) return;
            setTags((prev: any) => prev.filter((t: any) => t !== tag));
            setSelectedId((prev: any) => (prev === tag.id ? null : prev));
            ctx.markDirty();
        }
    }

    function save() { return withEditorSave(saveUnlocked); }

    async function saveUnlocked() {
        if (!current() || !tagsNowRef.current) return false;
        try {
            await api.server.setChannelTags(tagsNowRef.current);
            if (!current()) return false;
            ctx.markClean();
            toast('Tags saved');
            await loadRef.current();
            return current();
        } catch (e: any) {
            if (!current()) return false;
            toast(`Save failed: ${e.message}`, 'error');
            return false;
        }
    }

    const loadRef = useRef(load);
    loadRef.current = load;
    const saveRef = useRef(save);
    saveRef.current = save;
    const addRef = useRef(addTag);
    addRef.current = addTag;
    const editRef = useRef(editTag);
    editRef.current = editTag;
    const removeRef = useRef<any>(removeTag);
    removeRef.current = removeTag;

    // Table config is mount-captured by DataTableHost — every callback routes
    // through the refs above so it always runs the latest closure.
    const columns = useRef([
        { key: 'color', label: '', width: '36px', sortable: false, render: (t: any) => swatch(t.backgroundColor) },
        { key: 'name', label: 'Name', render: (t: any) => t.name || '' },
        { key: 'channels', label: 'Channel Count', className: 'num', width: '130px', sortValue: (t: any) => channelCount(t), render: (t: any) => String(channelCount(t)) }
    ]).current;
    const options = useRef({
        selectable: 'single',
        rowKey: (t: any) => t.id,
        emptyText: 'No tags defined',
        columnsMenu: true,
        columnsMenuKey: 'webadmin-cols-tags',
        onSelect: (rows: any) => setSelectedId(rows[0] ? rows[0].id : null),
        onActivate: (t: any) => { if (platform.checkTask('settings_Tags', 'doSave')) editRef.current(t); },
        onContextMenu: (t: any, e: any) => {
            setSelectedId(t.id);
            if (tableRef.current) { tableRef.current.selected = new Set([t.id]); tableRef.current.render(); }
            // Tag mutations ride settings_Tags/doSave (no Swing constants —
            // same convention as the Config Map Add Row, RBAC.md §3).
            contextMenu(e.clientX, e.clientY, [
                { label: 'New Tag', icon: 'plus', task: 'doSave', group: 'settings_Tags', onClick: () => addRef.current() },
                { label: 'Edit Tag', icon: 'edit', task: 'doSave', group: 'settings_Tags', onClick: () => editRef.current(t) },
                '-',
                { label: 'Remove Tag', icon: 'trash', danger: true, task: 'doSave', group: 'settings_Tags', onClick: () => removeRef.current(t) }
            ]);
        }
    }).current;

    useEffect(() => {
        ctx.setSave(() => saveRef.current());
        loadRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Selection-dependent tasks only show when a tag is selected.
    const ready = tags !== null;
    useEffect(() => {
        ctx.setTasks('Tag Tasks', [
            taskButton('Refresh', 'refresh', () => withEditorSave(loadRef.current, 'Loading tags…'), { task: 'doRefresh', group: 'settings_Tags' }),
            taskButton('Save', 'save', () => saveRef.current(), { primary: true, disabled: !ready, task: 'doSave', group: 'settings_Tags' }),
            taskButton('Add Tag', 'plus', () => addRef.current(), { disabled: !ready, task: 'doSave', group: 'settings_Tags' }),
            selectedId ? taskButton('Remove Tag', 'trash', () => removeRef.current(), { danger: true, task: 'doSave', group: 'settings_Tags' }) : null
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedId, ready]);

    if (loadError) return <TabLoadFailed error={loadError} />;
    if (!tags) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    const ids = currentTag ? new Set(tagChannelIds(currentTag)) : null;
    const visible = visibleChannels();

    return (
        <>
            <div className="panel"><div className="panel-body flush">
                <DataTableHost columns={columns} options={options} rows={tags}
                    onReady={(t: any) => { tableRef.current = t; }} />
            </div></div>
            <div className="panel">
                <div className="panel-header">Channels</div>
                <div className="panel-body">
                    <div className="hint mb-[14px]">Channel selections will be applied to the currently selected tag.</div>
                    <div className="flex items-center gap-2 mb-[14px]">
                        <input type="text" placeholder="Filter channels" className="max-w-[280px]"
                            value={chFilter} onChange={(e: any) => setChFilter(e.target.value)} />
                        <button type="button" className="btn" onClick={() => bulkSelect(true)}>Select All</button>
                        <button type="button" className="btn" onClick={() => bulkSelect(false)}>Deselect All</button>
                    </div>
                    <div className="max-h-[260px] overflow-auto flex flex-col gap-1.5">
                        {!currentTag ? (
                            <div className="text-text-faint">Select a tag above to edit its channel assignments</div>
                        ) : visible.length === 0 ? (
                            <div className="text-text-faint">No channels match the filter</div>
                        ) : (
                            visible.map((ch: any) => (
                                <label key={ch.id} className="check">
                                    <input type="checkbox" checked={ids!.has!(ch.id)}
                                        onChange={(e: any) => toggleChannel(currentTag, ch.id, e.target.checked)} />
                                    {ch.name}
                                </label>
                            ))
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}

/* =============================================================================
   Tab 3 — Configuration Map
   {entry:[{string: key, 'com.mirth.connect.util.ConfigurationProperty':
            {value, comment}}]}
   ============================================================================ */

let cfgRowSeq = 0;
const newCfgRow = (key = '', value = '', comment = '', propKey = CONFIGURATION_PROPERTY_CLASS, prop = null) =>
    ({ _id: ++cfgRowSeq, key, value, comment, propKey, prop });

function detectConfigLanguage(value: string): string {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return 'text';
    try {
        const kind = detectType(trimmed);
        if (kind === 'json' || kind === 'xml') return kind;
    } catch { /* ignore */ }
    return 'text';
}

interface ConfigurationValueModalHandle {
    rowId: any;
    isDirty: () => boolean;
    getDraft: () => string;
    markSaved: () => void;
    close: () => void;
}

function openConfigurationValueModal(
    row: any,
    onSave: (val: string) => void,
    onCancel?: () => void,
    onDirty?: () => void
): ConfigurationValueModalHandle {
    let draft = String(row.value ?? '');
    let isDirty = false;
    let saved = false;
    const baseTitle = row.key ? `Value — ${row.key}` : 'Value';
    const titleEl = h('span', baseTitle);
    const markDirty = () => {
        if (!isDirty) {
            isDirty = true;
            titleEl.textContent = `${baseTitle} *`;
            onDirty?.();
        }
    };
    let currentLang = detectConfigLanguage(draft);
    let detectTimer: any = null;

    const syncEditorLanguage = (content: string) => {
        const nextLang = detectConfigLanguage(content);
        if (nextLang !== currentLang) {
            currentLang = nextLang;
            try {
                const monaco = (window as any).monaco;
                const model = (editor as any)?.monaco?.getModel();
                if (monaco?.editor?.setModelLanguage && model) {
                    monaco.editor.setModelLanguage(model, nextLang === 'text' ? 'plaintext' : nextLang);
                }
            } catch { /* ignore */ }
        }
    };

    const editor = createCodeEditor({
        value: draft,
        language: currentLang,
        minHeight: '60vh',
        onChange: (v: any) => {
            draft = String(v ?? '');
            markDirty();
            if (detectTimer) clearTimeout(detectTimer);
            detectTimer = setTimeout(() => {
                syncEditorLanguage(draft);
            }, 250);
        }
    });
    let blockOutsideClick: ((e: MouseEvent | PointerEvent) => void) | null = null;
    let blockEscape: ((e: KeyboardEvent) => void) | null = null;
    let overlay: HTMLElement | null = null;
    const dialog = modal({
        title: titleEl,
        size: 'xwide',
        body: editor.el,
        onClose: () => {
            if (overlay && blockOutsideClick) {
                overlay.removeEventListener('pointerdown', blockOutsideClick, true);
                overlay.removeEventListener('mousedown', blockOutsideClick, true);
                overlay.removeEventListener('click', blockOutsideClick, true);
            }
            if (blockEscape) {
                window.removeEventListener('keydown', blockEscape, true);
            }
            if (detectTimer) clearTimeout(detectTimer);
            try { editor.dispose && editor.dispose(); } catch { /* ignore */ }
            if (!saved && onCancel) onCancel();
        },
        buttons: [
            {
                label: 'Open File…',
                onClick: async () => {
                    try {
                        const file = await pickFile();
                        if (file && file.content !== undefined) {
                            draft = String(file.content);
                            editor.setValue(draft);
                            markDirty();
                            if (detectTimer) clearTimeout(detectTimer);
                            syncEditorLanguage(draft);
                        }
                    } catch (e: any) {
                        toast(`Failed to open file: ${e.message || e}`, 'error');
                    }
                    return false;
                }
            },
            { label: 'Cancel' },
            {
                label: 'OK',
                primary: true,
                onClick: () => {
                    saved = true;
                    onSave(draft);
                }
            }
        ]
    });
    overlay = (dialog.el?.closest('.modal-overlay') || dialog.el?.parentElement) as HTMLElement | null;
    if (overlay) {
        blockOutsideClick = (e: MouseEvent | PointerEvent) => {
            if (e.target === overlay && isDirty) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
            }
        };
        overlay.addEventListener('pointerdown', blockOutsideClick, true);
        overlay.addEventListener('mousedown', blockOutsideClick, true);
        overlay.addEventListener('click', blockOutsideClick, true);
    }
    blockEscape = (e: KeyboardEvent) => {
        // Radix checks defaultPrevented on document capture. Block dismissal
        // here, but let the editor dismiss its own suggestions or Find.
        if (e.key === 'Escape' && isDirty && e.target instanceof Element && dialog.el.contains(e.target)
            && !e.target.closest('[role=menu]') && !dialog.el.querySelector('[role=menu]')) {
            e.preventDefault();
        }
    };
    window.addEventListener('keydown', blockEscape, true);
    if (dialog.el.contains(document.activeElement) && !dialog.el.querySelector('.modal-body :focus')) editor.focus?.();
    return {
        rowId: row._id,
        isDirty: () => isDirty,
        getDraft: () => draft,
        markSaved: () => { saved = true; },
        close: () => dialog.close()
    };
}

function ConfigurationMapTab({ ctx }: any) {
    const currentSession = useSettingsSession();
    /* Rows are plain state; inputs are controlled with STABLE per-row keys so
       typing keeps focus across re-renders and insert/delete never re-binds a
       neighboring row's value. Insert/delete positions use the ORIGINAL index
       (the filter only hides rows), exactly like the legacy grid. */
    const [rows, setRows] = useState<any>(null);          // null = loading
    const rowsNowRef = useRef(rows);
    rowsNowRef.current = rows;
    const [loading, setLoading] = useState(false);
    const loadGenRef = useRef(0);
    const [filterText, setFilterText] = useState('');
    const [showValues, setShowValues] = useState(false);
    const [loadError, setLoadError] = useState<any>(null);
    // Bumped on structural changes only (load/insert/delete/add/import). The
    // content filter re-applies on FILTER or STRUCTURE changes — never on a
    // value keystroke, so the row being edited can't vanish under the cursor
    // (and a just-added blank row survives its first characters), matching the
    // legacy grid's re-filter timing.
    const [structureVersion, setStructureVersion] = useState(0);
    const bumpStructure = () => setStructureVersion(v => v + 1);
    const userId = getState('user')?.id;
    const activeModalRef = useRef<ConfigurationValueModalHandle | null>(null);

    async function load() {
        if (!currentSession()) return;
        const gen = ++loadGenRef.current;
        setLoading(true);
        setLoadError(null);
        try {
            const [raw, showValuesPref] = await Promise.all([
                api.server.configurationMap(),
                userId != null
                    ? api.users.getPreference(userId, 'showConfigMapValues').catch(() => null)
                    : Promise.resolve(null)
            ]);
            if (!currentSession() || gen !== loadGenRef.current) return;
            if (showValuesPref !== null && showValuesPref !== undefined) {
                setShowValues(showValuesPref === 'true' || showValuesPref === true);
            }
            const next: any[] = [];
            for (const entry of api.asList(raw && raw.entry)) {
                if (!entry || typeof entry !== 'object') continue;
                const key = Array.isArray(entry.string) ? entry.string[0] : entry.string;
                let propKey = CONFIGURATION_PROPERTY_CLASS;
                let prop = entry[CONFIGURATION_PROPERTY_CLASS];
                if (prop === undefined || prop === null || typeof prop !== 'object') {
                    for (const [k, v] of Object.entries(entry)) {
                        if (k !== 'string' && v && typeof v === 'object') { propKey = k; prop = v; break; }
                    }
                }
                next.push(newCfgRow(
                    String(key ?? ''),
                    String(prop?.value ?? ''),
                    String(prop?.comment ?? ''),
                    propKey,
                    (prop && typeof prop === 'object') ? prop : null));
            }
            setRows(next);
            bumpStructure();
        } catch (e: any) {
            if (!currentSession() || gen !== loadGenRef.current) return;
            toast(`Failed to load configuration map: ${e.message}`, 'error');
            setLoadError(String(e.message || e));
        } finally {
            if (gen === loadGenRef.current) setLoading(false);
        }
    }

    function save() { return withEditorSave(saveUnlocked); }

    async function saveUnlocked() {
        if (!currentSession() || loading) return false;
        try {
            const openModal = activeModalRef.current;
            const baseRows = rowsNowRef.current || [];
            /* Round-trip each entry's property-class key and any extra fields
               the engine put on the ConfigurationProperty. */
            const current = (openModal && openModal.isDirty())
                ? baseRows.map((r: any) => (r._id === openModal.rowId ? { ...r, value: openModal.getDraft() } : r))
                : baseRows;
            if (current.some((row: any) => !row.key.trim() && (row.value.trim() || row.comment.trim()))) {
                toast('Blank keys are not allowed.', 'warn');
                return false;
            }
            const entry = current.filter((r: any) => r.key.trim() !== '').map((r: any) => ({
                string: r.key,
                [r.propKey || CONFIGURATION_PROPERTY_CLASS]: { ...(r.prop || {}), value: r.value, comment: r.comment }
            }));
            await api.server.setConfigurationMap({ entry });
            if (!currentSession()) return false;
            if (openModal && activeModalRef.current === openModal) {
                if (openModal.isDirty()) {
                    rowsNowRef.current = current;
                    setRows(current);
                }
                activeModalRef.current = null;
                openModal.markSaved();
                openModal.close();
            }
            ctx.markClean();
            toast('Configuration map saved');
            return true;
        } catch (e: any) {
            if (!currentSession()) return false;
            toast(`Save failed: ${e.message}`, 'error');
            return false;
        }
    }

    function importMap() { return withEditorSave(importMapUnlocked, 'Importing configuration map…'); }

    async function importMapUnlocked() {
        if (!currentSession() || loading) return;
        if (!rowsNowRef.current) { toast('The configuration map has not loaded yet', 'warn'); return; }
        let file;
        try { file = await pickFile('.properties'); }
        catch (e: any) {
            if (currentSession()) toast(`Import failed: ${e.message}`, 'error');
            return;
        }
        if (!currentSession() || !file) return;
        let imported;
        try {
            imported = await loadConfigurationMapImport(String(file.content), file.name, async include => {
                if (!currentSession()) return undefined;
                const choice = await new Promise<'select' | 'skip' | null>(resolve => modal({
                    title: 'Import Included Properties',
                    body: h('p', `Select "${include.path}", referenced by the configuration map.${include.optional ? ' You can skip this optional file if it does not exist.' : ''}`),
                    onClose: () => resolve(null),
                    buttons: [
                        { label: 'Cancel', onClick: () => resolve(null) },
                        ...(include.optional ? [{ label: 'Skip', onClick: () => resolve('skip') }] : []),
                        { label: 'Select File', primary: true, onClick: () => resolve('select') }
                    ]
                }));
                if (!currentSession() || choice === null) return undefined;
                if (choice === 'skip') return null;
                const included = await pickFile('.properties');
                if (!currentSession() || !included) return undefined;
                return String(included.content);
            });
        }
        catch (e: any) {
            if (currentSession()) toast(`Import failed: ${e.message}`, 'error');
            return;
        }
        if (!currentSession() || imported === null) return;
        const ok = await confirmDialog('Import Configuration Map',
            `Replace the configuration map with ${imported.length} propert${imported.length === 1 ? 'y' : 'ies'} from "${file.name}"? Existing entries and comments will be replaced. Save to apply the imported map.`,
            { okLabel: 'Import' });
        if (!currentSession() || !ok) return;
        setRows(imported.map(imp => newCfgRow(imp.key, imp.value, imp.comment)));
        bumpStructure();
        ctx.markDirty();
        toast(`Imported ${imported.length} propert${imported.length === 1 ? 'y' : 'ies'} — Save to apply`);
    }

    async function exportMap() {
        if (!currentSession()) return;
        const content = serializeConfigurationMap(rowsNowRef.current || []);
        try {
            await saveFile('configuration.properties', 'text/plain', content, () => {
                if (!currentSession()) throw new Error('The settings editor is no longer active.');
            });
        } catch (e: any) {
            if (currentSession()) toast(`Export failed: ${e.message}`, 'error');
        }
    }

    const loadRef = useRef(load);
    loadRef.current = load;
    const saveRef = useRef(save);
    saveRef.current = save;
    const importRef = useRef(importMap);
    importRef.current = importMap;
    const exportRef = useRef(exportMap);
    exportRef.current = exportMap;

    useEffect(() => {
        ctx.setSave(() => saveRef.current());
        ctx.setTasks('Configuration Map Tasks', [
            taskButton('Refresh', 'refresh', () => loadRef.current(), { task: 'doRefresh', group: 'settings_Configuration Map' }),
            taskButton('Save', 'save', () => saveRef.current(), { primary: true, task: 'doSave', group: 'settings_Configuration Map' }),
            taskButton('Import Map', 'import', () => importRef.current(), { task: 'doImportMap', group: 'settings_Configuration Map' }),
            taskButton('Export Map', 'export', () => exportRef.current(), { task: 'doExportMap', group: 'settings_Configuration Map' })
        ]);
        loadRef.current();
        return () => {
            //Close any opened modal when disposing the tab
            if (activeModalRef.current) {
                activeModalRef.current.close();
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* Visible-row set, frozen between filter/structure changes (see above). */
    const visibleIds = useMemo(() => {
        const q = filterText.trim().toLowerCase();
        const matches = (row: any) => {
            if (!q) return true;
            // Blank rows (e.g. a just-added row) always show so adding while
            // filtering isn't hidden.
            if (!row.key && !row.value && !row.comment) return true;
            return row.key.toLowerCase().includes(q)
                || row.value.toLowerCase().includes(q)
                || row.comment.toLowerCase().includes(q);
        };
        return new Set((rowsNowRef.current || []).filter(matches).map((r: any) => r._id));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filterText, structureVersion]);

    const bodyRef = useRef<HTMLTableSectionElement>(null);
    const [attach] = useState(editorRows);
    useLayoutEffect(() => {
        const body = bodyRef.current;
        if (!body || !rows) return;
        const visible = rows.filter((r: any) => visibleIds.has(r._id));
        return attach(body, visible.map((row: any, i: number) => ({
            key: String(row._id), element: body.rows[i], select: () => editValue(row),
            menu: (point: ReturnType<typeof rowPoint>) => openRowMenu(row, point)
        })));
    });

    if (loadError) return <TabLoadFailed error={loadError} />;
    if (!rows) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    const shown = rows.filter((r: any) => visibleIds.has(r._id)).length;
    const patchRow = (id: any, patch: any) => {
        if (loading) return;
        setRows((prev: any) => {
            const next = prev.map((r: any) => (r._id === id ? { ...r, ...patch } : r));
            rowsNowRef.current = next;
            return next;
        });
    };
    const insertAt = (i: any) => { if (loading) return; setRows((prev: any) => { const next = prev.slice(); next.splice(i, 0, newCfgRow()); return next; }); bumpStructure(); ctx.markDirty(); };
    const deleteAt = (i: any) => { if (loading) return; setRows((prev: any) => { const next = prev.slice(); next.splice(i, 1); return next; }); bumpStructure(); ctx.markDirty(); };
    const addRow = () => { if (loading) return; setRows((prev: any) => [...prev, newCfgRow()]); bumpStructure(); ctx.markDirty(); };

    const restoreDirty = (wasDirty: boolean) => {
        if (wasDirty) ctx.markDirty();
        else ctx.markClean();
    };

    const editValue = (row: any) => {
        if (loading || activeModalRef.current) return;
        const wasDirty = Boolean(ctx.isDirty?.());
        const handle = openConfigurationValueModal(
            row,
            (newValue: string) => {
                if (activeModalRef.current === handle) activeModalRef.current = null;
                if (!currentSession()) return;
                patchRow(row._id, { value: newValue });
                ctx.markDirty();
            },
            () => {
                if (activeModalRef.current === handle) activeModalRef.current = null;
                if (!currentSession()) return;
                restoreDirty(wasDirty); //Restore the dirty status previous to the dialog opening
            },
            () => { // Fires as soon as the user types or loads a file into the editor
                if (!currentSession()) return;
                ctx.markDirty();
            }
        );
        activeModalRef.current = handle;
    };

    async function toggleShowValues(val: boolean) {
        setShowValues(val);
        if (userId != null) {
            try {
                await api.users.setPreference(userId, 'showConfigMapValues', String(val));
            } catch (e: any) {
                toast(`Failed to set user preference: ${e.message}`, 'error');
            }
        }
    }

    const canEdit = () => !loading && platform.checkTask('settings_Configuration Map', 'doSave');
    const openRowMenu = (row: any, point: { clientX: number; clientY: number }) => {
        const change = (fn: (i: number) => void) => {
            const index = rowsNowRef.current?.findIndex((item: any) => item._id === row._id);
            if (canEdit() && index >= 0) fn(index);
        };
        const gate = { task: 'doSave', group: 'settings_Configuration Map' };
        contextMenu(point.clientX, point.clientY, [
            { label: 'Edit Value', icon: 'edit', onClick: () => editValue(row) }, '-',
            { ...gate, label: 'Insert Row Above', icon: 'plus', onClick: () => change(insertAt) },
            { ...gate, label: 'Insert Row Below', icon: 'plus', onClick: () => change(i => insertAt(i + 1)) }, '-',
            { ...gate, label: 'Delete Row', icon: 'trash', onClick: () => change(deleteAt) }
        ]);
    };
    const valueType = showValues ? 'text' : 'password';

    return (
        <div className="panel">
            {/* Controls live in the panel header (this app's convention — panels carry
                their tools in .panel-tools), so the filter attaches to the table it acts on. */}
            <div className="panel-header">Configuration Map
                <div className="panel-tools" data-no-dirty>
                    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-[var(--radius)] border border-line-strong bg-bg2 text-text-dim min-w-[260px]">
                        <span className="inline-flex" ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon('search', 15)); }} />
                        <input type="search" placeholder="Filter entries…" autoComplete="off"
                            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-text"
                            value={filterText} onChange={(e: any) => setFilterText(e.target.value)} />
                    </div>
                    <label className={`check ${loading ? 'cursor-not-allowed text-text-faint' : ''}`}>
                        <input
                            type="checkbox"
                            checked={showValues}
                            onChange={(e: any) => toggleShowValues(e.target.checked)}
                            disabled={loading}
                        />
                        Show values
                    </label>
                    {/* Add Row rides the tab's doSave permission — adding a row is
                        meaningless without save rights, so no separate identifier. */}
                    {platform.checkTask('settings_Configuration Map', 'doSave') && (
                        <button type="button" className="btn" disabled={loading} onClick={addRow}>
                            <span className="inline-flex" ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon('plus')); }} />Add Row
                        </button>
                    )}
                </div>
            </div>
            <div className="panel-body flush">
                <div className={`dt-wrap${loading ? ' opacity-50 pointer-events-none select-none' : ''}`} inert={loading || undefined}>
                    <table className="dt">
                        <thead><tr><th>Key</th><th>Value</th><th>Comment</th><th className="w-20">Actions</th></tr></thead>
                        <tbody ref={bodyRef}>
                            {rows.map((row: any, i: any) => visibleIds.has(row._id) && (
                                <tr key={row._id} onContextMenu={e => { e.preventDefault(); openRowMenu(row, e); }}>
                                    <td><input type="text" aria-label="Key" value={row.key} onChange={(e: any) => patchRow(row._id, { key: e.target.value })} /></td>
                                    <td onClick={() => editValue(row)} className="cursor-pointer">
                                        <div className="flex items-center gap-1">
                                            <input
                                                type={valueType}
                                                readOnly
                                                className="cursor-pointer flex-1"
                                                title="Click to edit value" aria-label="Value"
                                                value={row.value}
                                                onKeyDown={(e: any) => {
                                                    if (rowKeyAllowed(e.nativeEvent) && (e.key === 'Enter' || e.key === ' ')) {
                                                        e.preventDefault();
                                                        editValue(row);
                                                    }
                                                }}
                                            />
                                        </div>
                                    </td>
                                    <td><input type="text" aria-label="Comment" value={row.comment} onChange={(e: any) => patchRow(row._id, { comment: e.target.value })} /></td>
                                    <td>
                                        <ActionMenuButton aria-label="Row actions"
                                            onClick={e => openRowMenu(row, rowPoint(e.currentTarget))} />
                                        <button type="button" className="icon-btn" title="Remove row" disabled={!canEdit()} onClick={() => deleteAt(i)}>
                                            <span className="inline-flex" ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon('trash')); }} />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                            {rows.length === 0 ? (
                                <tr><td colSpan={4}><span className="text-text-faint">No configuration map entries</span></td></tr>
                            ) : shown === 0 ? (
                                <tr><td colSpan={4}><span className="text-text-faint">{`No entries match “${filterText.trim().toLowerCase()}”`}</span></td></tr>
                            ) : null}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}

/* =============================================================================
   Tab 4 — Database tasks
   DatabaseTask: { id, name, description, status (IDLE/RUNNING),
                   confirmationMessage, affectedChannels, startDateTime }
   ============================================================================ */

function DatabaseTasksTab({ ctx }: any) {
    const current = useSettingsSession();
    const [taskRows, setTaskRows] = useState<any>(null);   // null = loading
    const [selectedId, setSelectedId] = useState<any>(null);
    const [loadError, setLoadError] = useState<any>(null);
    const tableRef = useRef<any>(null);

    // Status-driven gating (Swing parity): Run only when no task is running;
    // Cancel only for the running task.
    const isRunning = (t: any) => String((t && t.status) || '').toUpperCase() === 'RUNNING';
    const anyRunning = () => (taskRowsNowRef.current || []).some(isRunning);
    const taskRowsNowRef = useRef(taskRows);
    taskRowsNowRef.current = taskRows;

    function normalize(raw: any) {
        const tasks: any[] = [];
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.entry !== undefined) {
            for (const e of api.asList(raw.entry)) {
                if (!e || typeof e !== 'object') continue;
                let task = e.databaseTask;
                if (task === undefined || task === null || typeof task !== 'object') {
                    for (const [k, v] of Object.entries(e)) {
                        if (k !== 'string' && v && typeof v === 'object') { task = v; break; }
                    }
                }
                if (task && typeof task === 'object') tasks.push(task);
            }
            return tasks;
        }
        return api.asList(raw, 'databaseTask').filter(t => t && typeof t === 'object');
    }

    async function load() {
        if (!current()) return;
        try {
            const tasks = await api.databaseTasks.list();
            if (!current()) return;
            setTaskRows(normalize(tasks));
            setLoadError(null);
        } catch (e: any) {
            if (!current()) return;
            toast(`Failed to load database tasks: ${e.message}`, 'error');
            if (taskRowsNowRef.current === null) setLoadError(String(e.message || e));
        }
    }

    async function runTask(task: any) {
        if (!current()) return;
        if (!task) { toast('Select a task first', 'warn'); return; }
        // The engine sends Swing HTML (<html>…<br/>…</html>); the dialog shows plain text.
        const engineMessage = task.confirmationMessage
            ? new DOMParser().parseFromString(String(task.confirmationMessage).replace(/<br\s*\/?>/gi, ' '), 'text/html')
                .body.textContent?.replace(/\s+/g, ' ').trim()
            : '';
        const message = engineMessage
            ? `Database task "${task.name || task.id}": ${engineMessage}`
            : `Run database task "${task.name || task.id}"? This task may take a long time to complete.`;
        if (await confirmDialog('Run Database Task', message, { okLabel: 'Run' })) {
            if (!current()) return;
            try {
                const result = await api.databaseTasks.run(task.id);
                if (!current()) return;
                toast(typeof result === 'string' && result ? result : 'Task started');
            } catch (e: any) {
                if (!current()) return;
                toast(`Run failed: ${e.message}`, 'error');
            }
            loadRef.current();
        }
    }

    async function cancelTask(task: any) {
        if (!current()) return;
        if (!task) { toast('Select a task first', 'warn'); return; }
        if (!isRunning(task)) { toast(`Task "${task.name}" is not currently running.`, 'warn'); return; }
        try {
            await api.databaseTasks.cancel(task.id);
            if (!current()) return;
            toast('Cancel requested');
        } catch (e: any) {
            if (!current()) return;
            toast(`Cancel failed: ${e.message}`, 'error');
        }
        loadRef.current();
    }

    const loadRef = useRef(load);
    loadRef.current = load;
    const runRef = useRef(runTask);
    runRef.current = runTask;
    const cancelRef = useRef(cancelTask);
    cancelRef.current = cancelTask;

    // Table config is mount-captured by DataTableHost — callbacks route through refs.
    const columns = useRef([
        { key: 'name', label: 'Name', render: (t: any) => t.name || '' },
        { key: 'description', label: 'Description', render: (t: any) => t.description || '' },
        {
            key: 'status', label: 'Status', width: '120px',
            render: (t: any) => {
                const running = String(t.status || '').toUpperCase() === 'RUNNING';
                return h('span.status-cell', h(`span.pip${running ? '.busy' : ''}`), running ? 'Running' : 'Idle');
            }
        }
    ]).current;
    const options = useRef({
        selectable: 'single',
        rowKey: (t: any) => t.id,
        emptyText: 'No database tasks — the engine has no cleanup work to do',
        columnsMenu: true,
        columnsMenuKey: 'webadmin-cols-dbtasks',
        onSelect: (rows: any) => setSelectedId(rows[0] ? rows[0].id : null),
        onContextMenu: (row: any, e: any) => {
            setSelectedId(row.id);
            if (tableRef.current) { tableRef.current.selected = new Set([row.id]); tableRef.current.render(); }
            contextMenu(e.clientX, e.clientY, [
                { label: 'Run Task', icon: 'play', hidden: anyRunning(), task: 'doRunDatabaseTask', group: 'settings_Database Tasks', onClick: () => runRef.current(row) },
                { label: 'Cancel Task', icon: 'stop', danger: true, hidden: !isRunning(row), task: 'doCancelDatabaseTask', group: 'settings_Database Tasks', onClick: () => cancelRef.current(row) }
            ]);
        }
    }).current;

    useEffect(() => {
        loadRef.current();
    }, []);

    // Selection/status-gated task pane (no Save — this tab is read/run only).
    const selected = (taskRows || []).find((t: any) => t.id === selectedId) || null;
    useEffect(() => {
        ctx.setTasks('Database Task Tasks', [
            taskButton('Refresh', 'refresh', () => loadRef.current(), { task: 'doRefresh', group: 'settings_Database Tasks' }),
            selected && !anyRunning() ? taskButton('Run Task', 'play', () => runRef.current(selected), { task: 'doRunDatabaseTask', group: 'settings_Database Tasks' }) : null,
            selected && isRunning(selected) ? taskButton('Cancel Task', 'stop', () => cancelRef.current(selected), { danger: true, task: 'doCancelDatabaseTask', group: 'settings_Database Tasks' }) : null
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedId, taskRows]);

    if (loadError) return <TabLoadFailed error={loadError} />;
    if (!taskRows) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    return (
        <div className="panel"><div className="panel-body flush">
            <DataTableHost columns={columns} options={options} rows={taskRows}
                onReady={(t: any) => { tableRef.current = t; }} />
        </div></div>
    );
}

/* =============================================================================
   Tab 5 — Resources
   GET /server/resources returns a list of ResourceProperties subclasses. In
   XStream JSON the entries are keyed by class name (or carry '@class' in an
   array) — normalize to [{className, obj}] and rebuild the same container
   shape on save. DirectoryResourceProperties fields (verified):
   pluginPointName 'Directory Resource', type 'Directory', id, name,
   description, includeWithGlobalScripts, loadParentFirst, directory,
   directoryRecursion (the "include subdirectories" flag).
   Loaded libraries: GET /extensions/directoryresource/resources/{id}/libraries
   (verified in DirectoryResourceServletInterface.java).
   ============================================================================ */

function ResourcesTab({ ctx }: any) {
    const current = useSettingsSession();
    /* Edit-session model: [{ className, obj }] — resource objects are mutated
       in place (checkbox columns, the plugin detail editor) and the container
       identity bumps to repaint; save rebuilds the fetched container shape.
       The detail editor for each resource type comes from a registered
       ResourceClientPlugin (e.g. plugins/directoryresource) — rendered as a
       plain <PluginSlot> child now (no nested mountReact/teardown dance), with
       the SAME ctx contract: { entry, locked, platform, refreshTable }. */
    const [entries, setEntries] = useState<any>(null);        // null = loading
    const entriesNowRef = useRef(entries);
    entriesNowRef.current = entries;
    const loadGenRef = useRef(0);
    const containerIsArrayRef = useRef(false);           // round-trip the fetched container shape
    const [selectedId, setSelectedId] = useState<any>(null);
    const [loadError, setLoadError] = useState<any>(null);
    const tableRef = useRef<any>(null);

    const isDefault = (entry: any) => entry && entry.obj.id === 'Default Resource';
    const touch = () => setEntries((prev: any) => (prev ? prev.slice() : prev));

    function normalize(raw: any) {
        const next: any[] = [];
        containerIsArrayRef.current = Array.isArray(raw);
        if (containerIsArrayRef.current) {
            for (const obj of raw) {
                if (obj && typeof obj === 'object') next.push({ className: obj['@class'] || DIRECTORY_RESOURCE_CLASS, obj });
            }
        } else if (raw && typeof raw === 'object') {
            for (const [className, value] of Object.entries(raw)) {
                if (className.startsWith('@')) continue;
                for (const obj of api.asList(value)) {
                    if (obj && typeof obj === 'object') next.push({ className, obj });
                }
            }
        }
        return next;
    }

    function container(list: any[]) {
        if (containerIsArrayRef.current) return list.map((e: any) => e.obj);
        const out: any = {};
        for (const e of list) {
            if (!out[e.className]) out[e.className] = [];
            out[e.className].push(e.obj);
        }
        return out;
    }

    const [detailVersion, setDetailVersion] = useState(0);
    const pendingRemoval = useRef<Promise<void> | null>(null);

    function askYesNo(title: string, message: string) {
        return new Promise<boolean>(resolve => {
            modal({
                title, body: h('div', message),
                onClose: () => resolve(false),
                buttons: [
                    { label: 'Yes', primary: true, onClick: () => resolve(true) },
                    { label: 'No', onClick: () => resolve(false) }
                ]
            });
        });
    }

    async function refresh() {
        // A reload can finish while Remove Resource is still open. Let the
        // decision update the editor before testing whether a refresh is safe.
        if (pendingRemoval.current) await pendingRemoval.current;
        if (!current()) return false;
        const hasEdits = ctx.isDirty();
        if (hasEdits) {
            const discard = await askYesNo('Warning', 'Any unsaved changes will be lost. Would you like to continue?');
            if (!discard || !current()) return false;
        }
        return withEditorSave(async () => {
            // Swing's alertRefresh clears Save when the user accepts the discard.
            ctx.markClean();
            return load(true, hasEdits);
        }, 'Loading resources…');
    }

    async function load(refreshTable = false, discardEdits = false) {
        if (!current()) return false;
        const gen = ++loadGenRef.current;
        setLoadError(null);
        try {
            const resources = await api.server.resources();
            if (!current() || gen !== loadGenRef.current) return false;
            const next = normalize(resources);
            const table = tableRef.current;
            setEntries(next);
            if (refreshTable && table) {
                // Swing restores the visible row position, falling back to the first row.
                const index = table.sortedRows().findIndex((row: any) => table.selected.has(row.obj.id));
                table.setRows(next);
                const rows = table.sortedRows();
                const id = (rows[index] || rows[0])?.obj.id;
                table.selected = new Set(id == null ? [] : [id]);
                table.render();
                setSelectedId(id ?? null);
                // Recreate the editor and loaded-library list even for the same ID.
                setDetailVersion(version => version + 1);
            } else {
                setSelectedId(null);
                table?.clearSelection();
            }
            return true;
        } catch (e: any) {
            if (!current() || gen !== loadGenRef.current) return false;
            toast(`Error loading resources: ${e.message}`, 'error');
            // Save replaces the entire list. Never let a later save include discarded edits.
            if (discardEdits || !entriesNowRef.current) {
                setEntries(null);
                setSelectedId(null);
                tableRef.current = null;
                setLoadError(String(e.message || e));
            }
            return false;
        }
    }

    // Create a new resource of the (only, for now) registered type, then edit it
    // in the detail panel below — the type plugin supplies the factory + editor.
    function addResource() {
        const list = entriesNowRef.current;
        if (!current() || !list || getState('editorSave')) return;
        const def = platform.resourceTypes()[0];
        if (!def || !def.create) { toast('No resource types are registered', 'warn'); return; }
        const template = list.find((e: any) => e.obj && e.obj['@version']);
        const obj = def.create({ version: template ? template.obj['@version'] : undefined, containerIsArray: containerIsArrayRef.current });
        const entry = { className: def.propertiesClass || DIRECTORY_RESOURCE_CLASS, obj };
        setEntries((prev: any) => [...prev, entry]);
        // Adding SELECTS the new resource everywhere — table highlight, detail
        // pane, and the selection-gated tasks (the legacy opened the detail
        // without selecting the row, leaving the task pane out of sync).
        setSelectedId(obj.id);
        if (tableRef.current) { tableRef.current.selected = new Set([obj.id]); tableRef.current.render(); }
        ctx.markDirty();
    }

    function removeResource(entryArg: any) {
        if (!current() || pendingRemoval.current || getState('editorSave')) return;
        // A context menu can outlive the table rows it was opened on.
        const id = entryArg?.obj.id ?? selectedId;
        const entry = entriesNowRef.current?.find((e: any) => e.obj.id === id);
        if (!entry) { toast('Select a resource first', 'warn'); return; }
        if (isDefault(entry)) { toast('The Default Resource cannot be removed', 'warn'); return; }
        const decision = confirmDialog('Remove Resource', `Remove resource "${entry.obj.name}"? Save to apply.`, { danger: true, okLabel: 'Remove' });
        pendingRemoval.current = decision.then(confirmed => {
            if (!confirmed || !current()) return;
            setEntries((prev: any) => prev.filter((e: any) => e !== entry));
            setSelectedId((prev: any) => (prev === id ? null : prev));
            ctx.markDirty();
        }).finally(() => { pendingRemoval.current = null; });
        return pendingRemoval.current;
    }

    async function reloadResource(entryArg: any) {
        if (!current()) return;
        const entry = entryArg || (entriesNowRef.current || []).find((e: any) => e.obj.id === selectedId) || null;
        if (!entry) { toast('Select a resource first', 'warn'); return; }
        function canReload() {
            if (!current() || !entriesNowRef.current?.includes(entry)) return false;
            if (!ctx.isDirty()) return true;
            toast('You must save before reloading any resources.', 'warn');
            return false;
        }

        if (!canReload()) return;
        const confirmed = await askYesNo('Select an Option',
            'Libraries associated with this resource will be reloaded. Any channels / connectors using those libraries will be affected. ' +
            'Also, a maximum of 1000 files may be loaded into a directory resource, with additional files being skipped. ' +
            'Are you sure you wish to continue?');
        if (!confirmed || !canReload()) return;
        try {
            await api.server.reloadResource(entry.obj.id);
            if (!current()) return;
            const refreshed = await refresh();
            // If the old editor is still mounted, re-read its loaded libraries.
            if (!refreshed && current() && tableRef.current?.selected.has(entry.obj.id)) {
                setDetailVersion(version => version + 1);
            }
        } catch (e: any) {
            if (!current()) return;
            toast(`Error reloading resource: ${e.message}`, 'error');
        }
    }

    function save() { return withEditorSave(saveUnlocked); }

    async function saveUnlocked() {
        if (!current() || !entriesNowRef.current) return false;
        try {
            await api.server.setResources(container(entriesNowRef.current));
            if (!current()) return false;
            ctx.markClean();
            toast('Resources saved');
            await loadRef.current();
            return current();
        } catch (e: any) {
            if (!current()) return false;
            toast(`Save failed: ${e.message}`, 'error');
            return false;
        }
    }

    const loadRef = useRef(load);
    loadRef.current = load;
    const saveRef = useRef(save);
    saveRef.current = save;
    const addRef = useRef(addResource);
    addRef.current = addResource;
    const removeRef = useRef(removeResource);
    removeRef.current = removeResource;
    const reloadRef = useRef(reloadResource);
    reloadRef.current = reloadResource;

    // Table config is mount-captured by DataTableHost — callbacks route through refs.
    // Match Swing's fixed row order so discarded edits cannot move the refresh selection.
    const columns = useRef([
        { key: 'name', label: 'Name', sortable: false, render: (e: any) => e.obj.name || '' },
        { key: 'type', label: 'Type', width: '120px', sortable: false, render: (e: any) => e.obj.type || '' },
        {
            key: 'globalScripts', label: 'Global Scripts', width: '110px',
            sortable: false,
            render: (e: any) => h('input', {
                type: 'checkbox', 'aria-label': 'Global Scripts for ' + e.obj.name, checked: e.obj.includeWithGlobalScripts === true,
                onClick: (ev: any) => ev.stopPropagation(),
                onChange: (ev: any) => { e.obj.includeWithGlobalScripts = ev.target.checked; }
            })
        },
        {
            key: 'loadParentFirst', label: 'Load Parent-First', width: '130px',
            sortable: false,
            render: (e: any) => h('input', {
                type: 'checkbox', 'aria-label': 'Load Parent-First for ' + e.obj.name, checked: e.obj.loadParentFirst === true,
                onClick: (ev: any) => ev.stopPropagation(),
                onChange: (ev: any) => { e.obj.loadParentFirst = ev.target.checked; }
            })
        }
    ]).current;
    const options = useRef({
        selectable: 'single',
        rowKey: (e: any) => e.obj.id,
        emptyText: 'No resources',
        columnsMenu: true,
        columnsMenuKey: 'webadmin-cols-resources',
        onSelect: (rows: any) => setSelectedId(rows[0] ? rows[0].obj.id : null),
        onContextMenu: (row: any, e: any) => {
            setSelectedId(row.obj.id);
            if (tableRef.current) { tableRef.current.selected = new Set([row.obj.id]); tableRef.current.render(); }
            contextMenu(e.clientX, e.clientY, [
                { label: 'Add Resource', icon: 'plus', task: 'doAddResource', group: 'settings_Resources', onClick: () => addRef.current() },
                { label: 'Remove Resource', icon: 'trash', danger: true, hidden: isDefault(row), task: 'doRemoveResource', group: 'settings_Resources', onClick: () => removeRef.current(row) },
                { label: 'Reload Resource', icon: 'refresh', task: 'doReloadResource', group: 'settings_Resources', onClick: () => reloadRef.current(row) }
            ]);
        }
    }).current;

    useEffect(() => {
        ctx.setSave(() => saveRef.current());
        loadRef.current();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Selection-gated task pane (the Default Resource cannot be removed).
    const selected = (entries || []).find((e: any) => e.obj.id === selectedId) || null;
    useEffect(() => {
        ctx.setTasks('Resource Tasks', [
            taskButton('Refresh', 'refresh', () => refresh(), { task: 'doRefresh', group: 'settings_Resources' }),
            taskButton('Save', 'save', () => saveRef.current(), { primary: true, disabled: !entries, task: 'doSave', group: 'settings_Resources' }),
            taskButton('Add Resource', 'plus', () => addRef.current(), { disabled: !entries, task: 'doAddResource', group: 'settings_Resources' }),
            selected && !isDefault(selected) ? taskButton('Remove Resource', 'trash', () => removeRef.current(selected), { danger: true, task: 'doRemoveResource', group: 'settings_Resources' }) : null,
            selected ? taskButton('Reload Resource', 'refresh', () => reloadRef.current(selected), { task: 'doReloadResource', group: 'settings_Resources' }) : null
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedId, entries]);

    if (loadError) return <TabLoadFailed error={loadError} />;
    if (!entries) return <div className="loading-block"><div className="spinner" />Loading…</div>;

    const types = platform.resourceTypes();
    const detailDef = selected ? (types.find(t => t.type === selected.obj.type) || types[0]) : null;

    return (
        <>
            <div className="panel"><div className="panel-body flush">
                <DataTableHost columns={columns} options={options} rows={entries}
                    onReady={(t: any) => { tableRef.current = t; }} />
            </div></div>
            <div className="panel">
                <div className="panel-header">{(types[0] || {}).detailHeader || 'Resource Settings'}</div>
                <div className="panel-body">
                    {!selected ? (
                        <div className="text-text-faint">Select a resource above to edit its settings</div>
                    ) : detailDef && (detailDef as any).component ? (
                        <PluginSlot key={`${detailVersion}:${selected.obj.id}`} def={detailDef} ctx={{
                            entry: selected, locked: isDefault(selected), platform,
                            refreshTable: () => touch()
                        }} />
                    ) : (
                        <div className="text-text-faint">{`No editor registered for resource type "${selected.obj.type || '?'}"`}</div>
                    )}
                </div>
            </div>
        </>
    );
}

/* =============================================================================
   View shell — React tabs + per-tab task pane via <ViewTasks>
   Each tab BODY is a React component mounted via reactTab() (the same wrapper
   plugin panels use); it declares its task pane by calling setTasks(title,
   items) with DOM taskButton items — the one task-pane contract shared with
   plugin panels. The active tab's taskbar DOM is portaled into the rail
   through <RailPane> + <ViewTasks>, with the pane title following the active
   tab — switching tabs swaps the pane (and title) reactively, no route change.
   Only the active tab is mounted; re-activating a tab reloads it.
   ============================================================================ */

const BUILTIN_TABS = [
    { label: 'Server', render: (ctx: any) => reactTab(ctx, ServerTab) },
    { label: 'Administrator', render: (ctx: any) => reactTab(ctx, AdministratorTab) },
    { label: 'Tags', render: (ctx: any) => reactTab(ctx, TagsTab) },
    { label: 'Configuration Map', render: (ctx: any) => reactTab(ctx, ConfigurationMapTab) },
    { label: 'Database Tasks', render: (ctx: any) => reactTab(ctx, DatabaseTasksTab) },
    { label: 'Resources', render: (ctx: any) => reactTab(ctx, ResourcesTab) }
    // Data Pruner is a settings-panel plugin (plugins/datapruner), appended
    // below via platform.settingsPanels().
];

// Build the full tab list: built-ins + plugin-contributed settings panels
// (Data Pruner). A plugin panel renders into the tab host via panel.render(host,
// ctx); if it returns a detached Node, append it (matching the vanilla shell).
function buildTabDefs(plat: any) {
    // Hide a tab only when RBAC denies BOTH its doRefresh and its doSave — a
    // view-only holder (e.g. View Roles without Manage Roles) keeps the tab
    // read-only, exactly like Swing. Gating on doSave alone hid the RBAC tab
    // from everyone but Manage Roles holders, which locked viewers out entirely
    // (and made a missing is_admin assignment look like a permissions
    // chicken-and-egg).
    const visible = (label: string) => canViewSettingsTab(plat, label);
    // The SAME gate for the built-in tabs. They were appended unconditionally,
    // so a role without viewServerSettings still got a Server tab whose first
    // request answered "Missing permission: viewServerSettings" in an error
    // dialog. The engine gates per tab, and the RBAC plugin already maps every
    // built-in tab's tasks (settings_Server/doRefresh → viewServerSettings,
    // settings_Tags/doRefresh → viewTags, …); only Administrator is deliberately
    // unmapped, because it reads and writes the current user's own preferences.
    const defs = BUILTIN_TABS.filter((tab) => visible(tab.label));
    for (const panel of plat.settingsPanels()) {
        // A plugin can publish group-prefixed doRefresh/doSave tasks through an
        // ExtensionPermission.
        if (!visible(panel.label)) continue;
        defs.push({
            label: panel.label,
            render: (ctx: any) => {
                const tabHostEl = tabHost();
                ctx.setTasks(`${panel.label} Tasks`, []);   // initial pane; the panel calls setTasks itself
                // Host the panel's React component; teardown is tracked on the
                // node so SettingsTab can unmount the root on tab switch.
                (tabHostEl as any).__teardown = mountReact(tabHostEl, <PluginSlot def={panel} ctx={ctx} />);
                return tabHostEl;
            }
        });
    }
    return defs;
}

/* Save/Discard/Cancel prompt for unsaved settings changes (Swing parity).
   Users whose role can't save the tab (settings_<Tab>/doSave denied) must not
   be offered a Save the server would reject — OK-only notice instead. */
function promptSaveSettings(canSave?: any) {
    return new Promise((resolve: any) => {
        if (canSave === false) {
            modal({
                title: 'Unsaved Changes',
                body: h('div', "You don't have permission to save this settings tab. Your changes will be discarded."),
                onClose: () => resolve('cancel'),
                buttons: [{ label: 'OK', primary: true, onClick: () => resolve('discard') }]
            });
            return;
        }
        modal({
            title: 'Unsaved Changes',
            body: h('div', 'You have unsaved changes on this settings tab. Would you like to save them?'),
            onClose: () => resolve('cancel'),
            buttons: [
                { label: 'Cancel', onClick: () => resolve('cancel') },
                { label: "Don't Save", danger: true, onClick: () => resolve('discard') },
                { label: 'Save Changes', primary: true, onClick: () => resolve('save') }
            ]
        });
    });
}

// Mounts the active tab's legacy builder once and tracks its declared task pane.
// The builder's setTasks(title, items) writes into tasksRef; notify() forces a
// re-render so the portaled <RailPane> reflects the new title + buttons.
function SettingsTab({ def, activate }: any) {
    const ref = useRef<any>(null);
    useEffect(() => {
        const host = ref.current;
        if (!host) return;
        const { ctx, dispose } = activate();
        host.replaceChildren();
        ctx.setSave(null);               // reset; the builder re-registers its own save
        const node = def.render(ctx);
        if (node instanceof Node && node !== host) host.appendChild(node);
        ctx.markClean();                 // a freshly built tab starts clean
        // Any user edit marks the tab dirty. Programmatic value sets during the
        // builder's load() don't dispatch input/change, so they don't false-trip.
        const onEdit = (e: Event) => {
            const target = e.target as HTMLElement | null;
            //Ignore edits that should not make the tab dirty
            if (target?.closest?.('[data-no-dirty]')) return;
            ctx.markDirty();
        };
        host.addEventListener('input', onEdit);
        host.addEventListener('change', onEdit);
        return () => {
            // Invalidate first: a plugin's teardown or late async completion can
            // still call the ctx it received, but it no longer owns this view.
            dispose();
            host.removeEventListener('input', onEdit);
            host.removeEventListener('change', onEdit);
            if (node && node.__teardown) node.__teardown();
            host.replaceChildren();
        };
        // Build once per tab activation (keyed by label in the parent); the
        // legacy builder owns its own load()/setTasks() lifecycle.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Hand the task-pane host back so the parent can portal its taskbar DOM.
    return <div ref={ref} className="flex flex-col flex-1 min-h-0" />;
}

// Hosts the legacy taskbar DOM (built by the active tab via setTasks) inside the
// rail. Rebuilds the .taskbar children whenever the tab's task spec changes.
// Extra props pass through to the RailPane: ViewTasks clones its children with
// the column-collapse wiring (`flat`, and the hide chevron as `headerExtra`),
// and a wrapper that swallowed them left Settings the one view that couldn't
// collapse its task pane.
function TasksPane({ title, items, ...paneProps }: any) {
    const ref = useRef<any>(null);
    useEffect(() => {
        const host = ref.current;
        if (!host) return;
        host.replaceChildren();
        const bar = h('div.taskbar', { 'data-pane-title': title });
        for (const item of items) {
            if (item === '-') bar.appendChild(h('span.sep'));
            else if (item) bar.appendChild(item);
        }
        host.appendChild(bar);
        return () => host.replaceChildren();
    }, [title, items]);
    return (
        <RailPane title={title} paneKey={'tasks:' + title} {...paneProps}>
            <div ref={ref} className="[display:contents]" />
        </RailPane>
    );
}

export function SettingsView({ query }: any) {
    // Permissions and plugin panels can recover while Settings remains mounted.
    useStoreKey('webPlugins');
    const defs = buildTabDefs(platform);
    // A direct URL can reach Settings even when every tab is denied (including
    // when the permission service fails closed). Do not mount tab/task/dirty
    // state until there is a tab: none of its builders should run in this case.
    if (defs.length === 0) {
        return <AccessDeniedView message="No settings sections are available with your current permissions. Contact your administrator if you need access." />;
    }
    return <SettingsContent query={query} defs={defs} />;
}

function SettingsContent({ query, defs }: any) {
    // Deep-link: /settings?tab=<label> opens that tab (e.g. the account menu's
    // "Settings" → Administrator preferences). Unknown/absent → the first tab
    // this role can see (Server for an administrator).
    const [selectedLabel, setSelectedLabel] = useState(() => {
        const want = settingsTabId(String(query?.tab || ''));
        return defs.find((d: any) => settingsTabId(d.label) === want)?.label || defs[0]?.label || '';
    });
    // Labels remain stable when a recovered panel changes the tab ordering.
    const def = defs.find((d: any) => d.label === selectedLabel) || defs[0];
    const active = def?.label || '';
    const [dirty, setDirtyState] = useState(false);   // drives the unsaved-tab indicator
    const [, force] = useReducer((x: any) => x + 1, 0);
    // The active tab's declared task pane (title + legacy DOM items).
    const tasksRef = useRef({ title: 'Server Tasks', items: [] });
    const dirtyRef = useRef(false);
    useEffect(() => registerUnsavedCheck(() => dirtyRef.current), []);
    const saveRef = useRef<any>(null);   // the active tab's save(), if it supports saving
    const activeLabelRef = useRef<any>(null);   // active tab label, for its settings_<Tab> RBAC group
    // A label can disappear and return while a prompt/save is pending. Only the
    // exact mounted activation owns its callbacks and may approve navigation.
    const activationRef = useRef<object | null>(null);

    // setTasks is what each legacy builder calls; it captures the task spec and
    // forces a re-render of the portaled pane. ctx mirrors the vanilla shell ctx,
    // plus dirty-tracking hooks (markDirty/markClean/setSave) used by the tabs.
    const [ctx] = useState(() => {
        // When dirty, install a route-leave guard that prompts to save/discard.
        function refreshGuard() {
            if (dirtyRef.current) {
                setState('navGuard', async () => {
                    const source = activationRef.current;
                    if (!source) return false;
                    const label = activeLabelRef.current;
                    const choice = await promptSaveSettings(
                        platform.checkTask(`settings_${label}`, 'doSave'));
                    if (choice === 'cancel') return false;
                    if (activationRef.current !== source) return false;
                    if (choice === 'save' && (!platform.checkTask(`settings_${label}`, 'doSave')
                        || !saveRef.current || (await saveRef.current()) === false)) return false;
                    if (activationRef.current !== source) return false;
                    setClean();
                });
            } else {
                setState('navGuard', null);
            }
        }
        function setDirty() {
            // Only tabs that registered a save() participate in dirty tracking.
            if (!saveRef.current || dirtyRef.current) return;
            dirtyRef.current = true; setDirtyState(true); refreshGuard();
        }
        function setClean() {
            dirtyRef.current = false; setDirtyState(false); setState('navGuard', null);
        }
        const context = {
            platform,
            setTasks(title: any, items: any) { tasksRef.current = { title, items }; force(); },
            markDirty: setDirty,
            markClean: setClean,
            isDirty: () => dirtyRef.current,
            setSave(fn: any) { saveRef.current = fn || null; }
        };
        return {
            ...context,
            activate() {
                const token = {};
                activationRef.current = token;
                const current = () => activationRef.current === token;
                return {
                    ctx: {
                        platform,
                        setTasks(title: any, items: any) { if (current()) context.setTasks(title, items); },
                        markDirty() { if (current()) context.markDirty(); },
                        markClean() { if (current()) context.markClean(); },
                        isDirty() { return current() ? context.isDirty() : false; },
                        setSave(fn: any) { if (current()) context.setSave(fn); }
                    },
                    dispose() { if (current()) activationRef.current = null; }
                };
            }
        };
    });


    /* Tab-switch guard: prompt if the current tab has unsaved changes.

       Re-entrancy matters. Radix's automatic activation proposes a value on FOCUS
       and again on CLICK, and while the prompt is open `active` deliberately has not
       moved — so the second event proposes the same switch and would open a second
       dialog. (A fast double-click could have done the same before Radix.) One
       pending prompt at a time. */
    const switchingRef = useRef<object | null>(null);
    useShortcut('save', () => saveRef.current(), () => !!activationRef.current && !switchingRef.current
        && !!saveRef.current && dirtyRef.current && activeLabelRef.current === active
        && (tasksRef.current.items as Array<HTMLElement | null>).some(item =>
            item instanceof HTMLButtonElement && item.isConnected && !item.disabled
            && item.dataset.task === 'doSave' && !!item.getClientRects().length)
        && platform.checkTask('settings_' + active, 'doSave'));
    async function requestTab(label: string) {
        const source = activationRef.current;
        if (label === active || !source || switchingRef.current === source) return;
        switchingRef.current = source;
        try {
            await performTabSwitch(label);
        } finally {
            if (switchingRef.current === source) switchingRef.current = null;
        }
    }

    async function performTabSwitch(label: string) {
        const source = activationRef.current;
        if (!source) return;
        const sourceLabel = activeLabelRef.current;
        if (dirtyRef.current) {
            const choice = await promptSaveSettings(
                platform.checkTask(`settings_${sourceLabel}`, 'doSave'));
            if (choice === 'cancel') return;
            if (activationRef.current !== source) return;
            if (choice === 'save' && (!platform.checkTask(`settings_${sourceLabel}`, 'doSave')
                || !saveRef.current || (await saveRef.current()) === false)) return;
        }
        if (activationRef.current !== source || !buildTabDefs(platform).some((d: any) => d.label === label)) return;
        ctx.markClean();
        setSelectedLabel(label);
    }

    // Radix Tabs is CONTROLLED here: onValueChange only proposes. requestTab may
    // refuse (the unsaved-changes prompt), and because `active` is ours the value
    // simply stays where it was — no fighting the component.

    // Clear the task spec the instant the active tab changes, so the pane never
    // shows the previous tab's buttons during the window before the new tab's
    // builder calls setTasks (which it does synchronously in its mount effect).
    const shownRef = useRef(active);
    if (shownRef.current !== active) {
        shownRef.current = active;
        activationRef.current = null;
        tasksRef.current = { title: def ? `${def.label} Tasks` : 'Settings Tasks', items: [] };
        saveRef.current = null;
    }
    activeLabelRef.current = active;
    useEffect(() => {
        // Clear a removed selection so later recovery cannot unexpectedly replace
        // a draft on the fallback tab. Surviving tabs keep their mounted editor.
        if (selectedLabel !== active) setSelectedLabel(active);
        if (!active) ctx.markClean();
    }, [active, selectedLabel, ctx]);

    // Drop the leave-guard when the settings view itself unmounts.
    useEffect(() => () => {
        activationRef.current = null;
        setState('navGuard', null);
    }, []);

    const { title, items } = tasksRef.current;

    return (
        <div className="view">
            <ViewTasks>
                <TasksPane title={title} items={items} />
            </ViewTasks>
            <div data-region="detail" className="view-body flush flex flex-col">
                <TabsPrimitive.Root value={String(active)}
                    onValueChange={requestTab}
                    className="tabs-wrap flex flex-col flex-1 min-h-0 overflow-hidden">
                    <TabsPrimitive.List className="tabs" aria-label="Settings sections">
                        {defs.map((d: any) => (
                            <TabsPrimitive.Trigger key={d.label} value={d.label}
                                className={'tab' + (d.label === active ? ' active' : '')}>
                                {d.label}{d.label === active && dirty ? ' ●' : ''}
                            </TabsPrimitive.Trigger>
                        ))}
                    </TabsPrimitive.List>
                    <TabsPrimitive.Content value={String(active)} className="tab-body flex flex-col flex-1 min-h-0">
                        {/* Only the active tab is mounted; keyed by label so switching
                            tabs remounts (and reloads) it, matching vanilla tabs(). */}
                        {def ? <SettingsTab key={def.label} def={def} activate={ctx.activate} />
                            : <div className="dt-empty">No settings are available with your current permissions.</div>}
                    </TabsPrimitive.Content>
                </TabsPrimitive.Root>
            </div>
        </div>
    );
}
