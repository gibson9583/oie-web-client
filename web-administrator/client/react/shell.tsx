/*
 * React application shell — the classic Administrator chrome (rail of task
 * panes, blue topbar, content outlet, status bar), ported from app.js's
 * buildShell. It drives the EXISTING core/router.js (which the legacy views and
 * 32 plugins register into) by handing it the React-rendered outlet; views still
 * return DOM and their taskbars relocate into the rail. The strangler seam.
 */

import { clearListState } from './list-state.js';
import * as React from 'react';
import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
    useStoreKey, useTheme, useTimezone, useViewTitle, useServerIdentity, useConnectionStatus,
    useRestartWatch, Icon
} from './bridges.jsx';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { NavRail } from './nav-rail.jsx';
import { setReactTasksHost, reactView } from './mount.jsx';
import * as store from '../core/store.js';
import * as router from '../core/router.js';
import { initSplitters } from '../core/resize.js';
import { h, icon, modal, toast, initTruncationTitles } from '@oie/web-ui';
import { CommandPalette } from './command-palette.jsx';
import { getPref } from '../core/prefs.js';
import api, { onEngineUnknown, onSessionExpired, resetSessionExpired } from '@oie/web-api';
import { startIdleLogout, stopIdleLogout, isIdleLocked, setIdleLocked } from '../core/idle-logout.js';
import { closeSessionDialogs } from './dialog-host.js';
import { captureEngineSession, discardEngineResponses } from '../core/engine-fetch.js';
import { migrateLegacyCache } from '../core/cache-migration.js';
import { getAnchor, describeRef } from '../core/compare.js';
import { registerLoginAuthenticators } from './login-authenticators.js';
import { hasUnsavedWork } from '../core/unsaved.js';
import { purgeChannelDrafts } from '../core/channel-draft.js';
import { queryClient } from './queries';
import { guardActivation, showShortcuts } from './shortcuts.js';
import { closeContextMenu } from '../core/ui.js';
import { resetPaneCollapsed } from './ui';
import { disposeDetachedMonaco } from '../core/monaco.js';
import { invalidate as invalidateCompletions, clearActiveScope } from '../core/script-completions.js';
import { apiUrl, appUrl, routeUrl } from '../core/deployment.js';
import { platform, loadPlugins } from '@oie/web-shell';
import { BUILTIN_SETTINGS_LABELS, canViewSettingsTab, settingsTabId } from '../core/settings-navigation.js';
import { LoginForm, isOidcCallback, isExpectedOidcCallback, takeOidcCallback, takePendingLoginFinish } from './views/login.jsx';
import { openEditUserModal, openChangePasswordModal } from './views/user-modals.js';
import { maybeShowWelcome } from './welcome.js';
import { clearSsoSession, holdAutoRedirect, isSsoSession, takeSsoPending } from './sso-session.js';
import { AccessDeniedView } from './access-denied.jsx';
import { isNewChannelRoute, isNewAlertRoute, isNewAlertDraft } from '../core/editor-route-state.js';
import { isNewChannelDraft } from '../core/channel-save.js';
import { NEW_CHANNEL_TASKS, EDIT_CHANNEL_TASKS, NEW_ALERT_TASKS, EDIT_ALERT_TASKS, CODE_TEMPLATE_TASKS } from '../core/route-tasks.js';
import type { RouteTasks } from '../core/route-tasks.js';

import { register as registerConnectors } from '../connectors/index.js';

const HOMEPAGE_URL = 'https://github.com/OpenIntegrationEngine/engine';
const ISSUES_URL = 'https://github.com/OpenIntegrationEngine/engine/issues';

/* ---- the app's own routes ----------------------------------------------------
 * Registration is EAGER — patterns, meta, match order and the nav items all have
 * to exist before router.start() — but each view MODULE is imported on first
 * navigation, so the initial download is the shell rather than all ~18k lines of
 * views. core/router.js awaits its handlers, so the deferral needs nothing more
 * than an async handler.
 *
 * ORDER IS LOAD-BEARING in two places: ':channelId' compiles to '([^/]+)', which
 * also matches the literal 'new', and the router returns on first match. So
 * '/channels/new/guided' MUST stay ahead of '/channels/:channelId/guided', and
 * likewise for the alert pair — otherwise the wizard still opens but carries the
 * wrong title. Keep each pair adjacent and in this order.
 *
 * Specifiers must stay STRING LITERALS: vite.config.mjs's externalFramework
 * plugin rewrites core/ imports per-module, and it cannot see a computed one —
 * a template literal here would silently produce a second framework instance.
 */
interface ViewRoute {
    path: string;
    meta: { title: string };
    nav?: any;
    editor?: 'channel' | 'alert';
    wizard?: boolean;
    tasks?: RouteTasks | ((ctx: any) => RouteTasks);
    load: () => Promise<any>;
    pick: (module: any) => any;
}

const VIEW_ROUTES: ViewRoute[] = [
    { path: '/dashboard', meta: { title: 'Dashboard' },
        nav: { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', path: '/dashboard', section: 'Monitor', order: 0, task: 'doShowDashboard' },
        load: () => import('./views/dashboard.jsx'), pick: (m: any) => m.DashboardHost },
    { path: '/channels', meta: { title: 'Channels' },
        nav: { id: 'channels', label: 'Channels', icon: 'channels', path: '/channels', section: 'Design', order: 0, task: 'doShowChannel' },
        load: () => import('./views/channels.jsx'), pick: (m: any) => m.ChannelsView },
    { path: '/channels/:channelId/edit', meta: { title: 'Edit Channel' },
        editor: 'channel',
        tasks: ({ params }) => isNewChannelRoute(params.channelId, store.getState('editingChannel')) ? NEW_CHANNEL_TASKS : EDIT_CHANNEL_TASKS,
        load: () => import('./views/channel-editor.jsx'), pick: (m: any) => m.ChannelEditorView },
    { path: '/channels/:channelId/filter/:metaDataId', meta: { title: 'Filter' },
        editor: 'channel',
        tasks: [['view', 'doShowChannel'], ['channelEdit', 'doEditFilter']],
        load: () => import('./views/filter-transformer.jsx'), pick: (m: any) => m.FilterView },
    { path: '/channels/:channelId/transformer/:metaDataId', meta: { title: 'Transformer' },
        editor: 'channel',
        tasks: [['view', 'doShowChannel'], ['channelEdit', 'doEditTransformer']],
        load: () => import('./views/filter-transformer.jsx'), pick: (m: any) => m.TransformerView },
    { path: '/channels/:channelId/response/:metaDataId', meta: { title: 'Response Transformer' },
        editor: 'channel',
        tasks: [['view', 'doShowChannel'], ['channelEdit', 'doEditResponseTransformer']],
        load: () => import('./views/filter-transformer.jsx'), pick: (m: any) => m.ResponseTransformerView },
    { path: '/channels/new/guided', meta: { title: 'New Channel — Wizard' },
        editor: 'channel', wizard: true,
        tasks: ({ params, query }) => isNewChannelRoute(params.channelId, store.getState('editingChannel'), true, query.fresh === '1') ? NEW_CHANNEL_TASKS : EDIT_CHANNEL_TASKS,
        load: () => import('./views/channel-wizard.jsx'), pick: (m: any) => m.ChannelWizardView },
    { path: '/channels/:channelId/guided', meta: { title: 'Channel — Wizard' },
        editor: 'channel', wizard: true,
        tasks: ({ params, query }) => isNewChannelRoute(params.channelId, store.getState('editingChannel'), true, query.fresh === '1') ? NEW_CHANNEL_TASKS : EDIT_CHANNEL_TASKS,
        load: () => import('./views/channel-wizard.jsx'), pick: (m: any) => m.ChannelWizardView },
    /* Channel-less entry to the message browser: the same view, with its channel
       picker as the way in. Registered BEFORE the parameterised route so
       '/messages' cannot be read as a channel id. */
    { path: '/messages', meta: { title: 'Messages' },
        nav: { id: 'messages', label: 'Messages', icon: 'messages', path: '/messages',
            section: 'Monitor', order: 1, task: 'doShowMessages' },
        load: () => import('./views/messages.jsx'), pick: (m: any) => m.MessagesView },
    { path: '/messages/:channelId', meta: { title: 'Messages' },
        tasks: [['view', 'doShowMessages']],
        load: () => import('./views/messages.jsx'), pick: (m: any) => m.MessagesView },
    { path: '/events', meta: { title: 'Events' },
        nav: { id: 'events', label: 'Events', icon: 'events', path: '/events', section: 'Monitor', order: 3, task: 'doShowEvents' },
        load: () => import('./views/events.jsx'), pick: (m: any) => m.EventsView },
    { path: '/alerts', meta: { title: 'Alerts' },
        nav: { id: 'alerts', label: 'Alerts', icon: 'alerts', path: '/alerts', section: 'Monitor', order: 2, task: 'doShowAlerts' },
        load: () => import('./views/alerts.jsx'), pick: (m: any) => m.AlertsList },
    { path: '/alerts/:alertId/edit', meta: { title: 'Edit Alert' },
        editor: 'alert',
        tasks: ({ params }) => isNewAlertRoute(params.alertId, store.getState('editingAlert')) ? NEW_ALERT_TASKS : EDIT_ALERT_TASKS,
        load: () => import('./views/alert-editor.jsx'), pick: (m: any) => m.AlertEditor },
    { path: '/alerts/new/guided', meta: { title: 'New Alert — Wizard' },
        editor: 'alert', wizard: true,
        tasks: ({ params, query }) => isNewAlertRoute(params.alertId, store.getState('editingAlert'), true, query.fresh === '1') ? NEW_ALERT_TASKS : EDIT_ALERT_TASKS,
        load: () => import('./views/alert-wizard.jsx'), pick: (m: any) => m.AlertWizardView },
    { path: '/alerts/:alertId/guided', meta: { title: 'Alert — Wizard' },
        editor: 'alert', wizard: true,
        tasks: ({ params, query }) => isNewAlertRoute(params.alertId, store.getState('editingAlert'), true, query.fresh === '1') ? NEW_ALERT_TASKS : EDIT_ALERT_TASKS,
        load: () => import('./views/alert-wizard.jsx'), pick: (m: any) => m.AlertWizardView },
    { path: '/users', meta: { title: 'Users' },
        nav: { id: 'users', label: 'Users', icon: 'users', path: '/users', section: 'Manage', order: 0, task: 'doShowUsers' },
        load: () => import('./views/users.jsx'), pick: (m: any) => m.UsersView },
    { path: '/settings', meta: { title: 'Settings' },
        nav: { id: 'settings', label: 'Settings', icon: 'settings', path: '/settings', section: 'Manage', order: 1, task: 'doShowSettings' },
        load: () => import('./views/settings.jsx'), pick: (m: any) => m.SettingsView },
    { path: '/code-templates', meta: { title: 'Code Templates' },
        nav: { id: 'code-templates', label: 'Code Templates', icon: 'code', path: '/code-templates', section: 'Design', order: 1, task: CODE_TEMPLATE_TASKS[0][1], rbac: CODE_TEMPLATE_TASKS[0][0] },
        load: () => import('./views/code-templates.jsx'), pick: (m: any) => m.CodeTemplatesView },
    { path: '/global-scripts', meta: { title: 'Global Scripts' },
        nav: { id: 'global-scripts', label: 'Global Scripts', icon: 'scripts', path: '/global-scripts', section: 'Design', order: 2, task: 'doEditGlobalScripts', rbac: 'channel' },
        load: () => import('./views/global-scripts.jsx'), pick: (m: any) => m.GlobalScriptsView },
    { path: '/extensions', meta: { title: 'Extensions' },
        nav: { id: 'extensions', label: 'Extensions', icon: 'extensions', path: '/extensions', section: 'Manage', order: 2, task: 'doShowExtensions' },
        load: () => import('./views/extensions.jsx'), pick: (m: any) => m.ExtensionsView },
];

// A route handler that imports its view on first use. The module cache makes
// every later navigation a no-op await, and reactView still builds a fresh root
// per navigation exactly as it did when the component was imported eagerly.
//
// The token check matters on cold deep links: the shell re-navigates once the
// engine timezone resolves, and on a cold load that fires while the chunk is
// still downloading. Mounting the superseded view anyway would install ITS nav
// guard over the surviving view's, and then null the slot entirely when the
// discarded instance unmounts — leaving the visible view unguarded.
function canEnterView(route: ViewRoute, ctx: any) {
    if (route.nav?.task && !platform.checkTask(route.nav.rbac || 'view', route.nav.task)) return false;
    const tasks = typeof route.tasks === 'function' ? route.tasks(ctx) : route.tasks || [];
    return tasks.every(([group, task]) => platform.checkTask(group, task));
}

let pendingEditorRoute: { path: string } | null = null;

function lazyView(route: ViewRoute) {
    return async (ctx: any) => {
        const token = router.navigationToken();
        pendingEditorRoute = null;
        // A hidden menu item can still be reached by a bookmark, history entry,
        // or another view. Gate before importing so denied views never mount or
        // issue their protected requests. The router still owns leave guards.
        if (!canEnterView(route, ctx)) return reactView(AccessDeniedView)(ctx);
        const pending = route.editor ? { path: router.currentPath() } : null;
        pendingEditorRoute = pending;
        try {
            const mod = await route.load();
            if (router.navigationToken() !== token) return null;
            // Permission state can change while a cold view module is downloading.
            if (!canEnterView(route, ctx)) return reactView(AccessDeniedView)(ctx);
            return reactView(route.pick(mod))(ctx);
        } finally {
            if (pendingEditorRoute === pending) pendingEditorRoute = null;
        }
    };
}

function editorDrafts() {
    return (['channel', 'alert'] as const).map(kind => {
        const key = kind === 'channel' ? 'editingChannel' : 'editingAlert';
        const model = store.getState(key);
        const unsaved = !!model && (store.getState(key + 'Dirty') === true
            || (kind === 'channel' ? isNewChannelDraft(model) : isNewAlertDraft(model)));
        return { kind, key, model, unsaved };
    });
}

type EditorDraft = ReturnType<typeof editorDrafts>[number];
let draftPrompt: { models: any[]; displaced: EditorDraft[]; promise: Promise<boolean>; close: () => void } | null = null;

function confirmDiscardDrafts(drafts: EditorDraft[], displaced: EditorDraft[]) {
    if (draftPrompt && drafts.every((draft, i) => draft.model === draftPrompt!.models[i])
        && displaced.length === draftPrompt.displaced.length
        && displaced.every((draft, i) => draft.key === draftPrompt!.displaced[i].key)) return draftPrompt.promise;
    draftPrompt?.close();
    let resolve!: (discard: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    const dialog = modal({
        title: 'Unsaved changes',
        body: h('div', `You have unsaved ${displaced.map(draft => draft.kind).join(' and ')} changes. Discard them before continuing?`),
        onClose: () => resolve(false),
        buttons: [
            { label: 'Cancel', onClick: () => resolve(false) },
            { label: 'Discard Changes', danger: true, onClick: () => resolve(true) },
        ],
    });
    const pending = { models: drafts.map(draft => draft.model), displaced, promise, close: () => dialog.close() };
    draftPrompt = pending;
    void promise.then(() => { if (draftPrompt === pending) draftPrompt = null; });
    return promise;
}

// In-flow handoffs retain the model while unmounting the source guard. A denied
// or still-loading destination must not leave that draft free to be overwritten.
async function guardRetainedDrafts(ctx: any): Promise<boolean | string | void> {
    const route = VIEW_ROUTES.find(candidate => candidate.meta === ctx.meta);
    const drafts = editorDrafts();
    const displaced = drafts.filter(draft => {
        if (!draft.unsaved) return false;
        if (route?.editor !== draft.kind || !draft.model?.id) return true;
        const id = ctx.params[draft.kind + 'Id'];
        const valid = draft.kind === 'channel' ? draft.model.sourceConnector : draft.model.trigger;
        if (!valid) return true;
        // Denial still retains this model; lazyView remains the permission gate.
        if (route.wizard && (!id || id === 'new')) return ctx.query.fresh === '1';
        return String(draft.model.id) !== id;
    });
    if (!displaced.length) { draftPrompt?.close(); return; }
    const token = router.navigationToken();
    const pending = pendingEditorRoute;
    let assertSession: () => void;
    try { assertSession = captureEngineSession(); } catch { return false; }
    const discard = await confirmDiscardDrafts(drafts, displaced);
    const expected = new Map(drafts.map(draft => [draft.key, draft.model]));
    const expectedUnsaved = new Map(drafts.map(draft => [draft.key, draft.unsaved]));
    const current = () => {
        try { assertSession(); } catch { return false; }
        return router.navigationToken() === token && !store.getState('editorSave')
            && editorDrafts().every(draft => draft.model === expected.get(draft.key)
                && draft.unsaved === expectedUnsaved.get(draft.key));
    };
    if (!current()) return false;
    // Cancel supersedes the previous lazy navigation too. Restart that accepted
    // handoff so its eventual import can mount the retained model, not a blank outlet.
    if (!discard) return pending?.path || false;
    for (const draft of displaced) {
        expected.set(draft.key, null);
        expectedUnsaved.set(draft.key, false);
        store.setState(draft.key, null);
        // Store subscribers run synchronously and may install another model or
        // end the session. Consent never applies to that replacement's flags.
        if (!current()) return false;
        store.setState(draft.key + 'New', false);
        if (!current()) return false;
        store.setState(draft.key + 'Dirty', false);
        if (!current()) return false;
    }
}

/*
 * The rail's bottom block. These were five inline buttons with no ids, which meant
 * the layout preference could not name them — so they are declared like any nav
 * item and simply carry an `action` instead of a `path`. That also makes rail
 * ACTIONS a thing a plugin can contribute, not just views.
 *
 * `rbac: 'other'` keeps Swing's pane key: these are gated as the "other" group,
 * while views are gated as "view".
 */
const OTHER_ACTIONS = [
    { id: 'rest-api', label: 'View REST API', icon: 'apiDoc', section: 'Other', order: 0,
        task: 'goToUserAPI', rbac: 'other', action: () => openApiDocs() },
    { id: 'about', label: 'About', icon: 'info', section: 'Other', order: 1,
        task: 'goToAbout', rbac: 'other', action: () => showAbout() },
    { id: 'homepage', label: 'Visit homepage', icon: 'globe', section: 'Other', order: 2,
        task: 'goToMirth', rbac: 'other', action: () => window.open(HOMEPAGE_URL, '_blank') },
    { id: 'report-issue', label: 'Report issue', icon: 'bug', section: 'Other', order: 3,
        task: 'doReportIssue', rbac: 'other', action: () => window.open(ISSUES_URL, '_blank') }
    /* Logout is deliberately NOT here. It is chrome, like the customize control:
       both must stay exactly where they are, so neither is hideable, renameable or
       draggable. The rail renders them in its footer strip — see react/nav-rail.jsx. */
];

/* Palette commands. Only the ones that mean something with no view mounted and
   no selection: the create/import entry points (which are routes), the settings
   sections (deep links), and the session actions. A view's selection-dependent
   tasks stay in its task pane, where the selection lives. */

function registerCommands(plat: any) {
    /* The wizard routes, which are reachable from anywhere. "New Channel" in the
       Channels view is a chooser (classic vs guided) whose classic path builds a
       channel object the view owns — reproducing that here would fork it, so the
       palette offers the route it can honestly navigate to and says which it is. */
    plat.registerCommand({ id: 'new-channel', label: 'New Channel (Wizard)', icon: 'plus',
        section: 'Create', order: 0, task: 'doNewChannel', rbac: 'channel',
        permissions: NEW_CHANNEL_TASKS,
        keywords: 'create add channel', path: '/channels/new/guided?fresh=1' });
    plat.registerCommand({ id: 'new-alert', label: 'New Alert (Wizard)', icon: 'plus',
        section: 'Create', order: 1, task: 'doNewAlert', rbac: 'alert',
        permissions: NEW_ALERT_TASKS,
        keywords: 'create add alert', path: '/alerts/new/guided?fresh=1' });

    BUILTIN_SETTINGS_LABELS.forEach((label, i) => plat.registerCommand({
        id: 'settings-' + settingsTabId(label), label: 'Settings: ' + label, icon: 'settings', section: 'Settings',
        order: i, task: 'doShowSettings', rbac: 'view', keywords: label,
        visible: () => canViewSettingsTab(plat, label),
        path: '/settings?tab=' + settingsTabId(label)
    }));

    plat.registerCommand({ id: 'toggle-theme', label: 'Toggle light/dark mode', icon: 'sun',
        section: 'Session', order: 0, keywords: 'dark light theme',
        run: () => store.setTheme(store.getState('theme') === 'light' ? 'dark' : 'light') });
    plat.registerCommand({ id: 'customize-nav', label: 'Customize navigation', icon: 'settings',
        section: 'Session', order: 1, keywords: 'rail sidebar reorder rename',
        run: () => window.dispatchEvent(new CustomEvent('webadmin:customize-nav')) });
}

function registerViewRoutes(plat: any) {
    for (const route of VIEW_ROUTES) {
        if (route.nav) plat.registerNavItem(route.nav);
        plat.registerView(route.path, lazyView(route), route.meta);
    }
    for (const action of OTHER_ACTIONS) plat.registerNavItem(action);
    registerCommands(plat);
}

/* ---- engine bootstrap (once) — mirrors app.js startApp registration block ---- */

let engineStarted: any = null;
function startEngine() {
    if (engineStarted) return engineStarted;
    const assertSession = captureEngineSession();
    // Record which engine these plugins were discovered against. Plugin views
    // register into module-level registries that a soft sign-out doesn't clear,
    // so a later sign-in to a DIFFERENT engine (same page session) would show the
    // wrong engine's panels. login.jsx compares against this and forces a reload
    // when the target engine changes (see loadedEngineKey / engineSelectionKey).
    try { sessionStorage.setItem('oie-loaded-engine', loadedEngineKey()); } catch { /* private mode */ }
    // And which USER. The RBAC plugin loads the signed-in user's permission
    // set once, here, and never again in this page session — so a soft
    // sign-out followed by a sign-in in the same tab would run the new
    // session under the old permission set (an administrator signing in
    // after a viewer got a view-only Settings page; a role re-synced at
    // sign-in was not seen until a reload). login.tsx treats this marker as
    // "plugins already loaded here" and forces a reload on any later sign-in.
    try { sessionStorage.setItem('oie-loaded-user', String(store.getState('user')?.username ?? '')); } catch { /* private mode */ }
    // Mark even an unsuccessful attempt: partial plugin registration cannot
    // be replayed safely after a soft sign-out and sign-in.
    engineStarted = (async () => {
        // Share the host's React with plugins (so plugin components use the same
        // instance the app renders with). Set before any plugin/view registers.
        platform.React = React;
        // Lets a plugin register a full routed view from a React component:
        // platform.registerView(path, platform.reactView(MyView), { title }).
        platform.reactView = reactView;

        try {
            const res = await fetch(appUrl('/webadmin/config.json'));
            if (res.ok) store.setState('webadminConfig', await res.json());
        } catch { /* optional */ }

        assertSession();

        // Warm Monaco in the background; air-gapped installs keep the baseline editor.
        import('../core/monaco.js').then((m: any) => m.ensureMonaco()).catch(() => {});

        // Connector panels stay eager: the '*' wildcard panel is the fallback the
        // channel editor resolves at render time, so it must exist before any view.
        registerConnectors(platform);
        registerViewRoutes(platform);

        router.setNotFound(() => h('div.view', h('div.view-body',
            h('div.dt-empty', h('div.empty-icon', icon('search', 30)), 'View not found'))));

        router.setGuard(async (ctx: any) => {
            if (store.getState('editorSave')) return false;
            const guard = store.getState('navGuard');
            if (typeof guard === 'function') {
                draftPrompt?.close();
                return await guard(ctx);
            }
            return await guardRetainedDrafts(ctx);
        });

        await loadPlugins();
    })();
    return engineStarted;
}

/* ---- Other-pane actions (ported from app.js) ---- */

function openApiDocs() {
    // Open the engine's API docs through our same-origin proxy (/api/) rather
    // than the engine URL directly — carries the session, and avoids the
    // engine's self-signed-cert interstitial. The server no longer exposes the
    // engine URL to the browser (see /webadmin/config.json).
    window.open(apiUrl('/'), '_blank');
}

// "0.5.0-beta (ab12cd3, built 2026-08-11)" — the package version plus the build
// metadata stamped by tools/build-info.mjs and served in /webadmin/config.json.
// `-dirty` marks a build from a modified tree, the one case where the commit
// does not describe what is actually running.
function webAdminIdentity() {
    const cfg: any = store.getState('webadminConfig') || {};
    const build = cfg.build || {};
    const commit = build.commit ? String(build.commit).slice(0, 7) + (build.dirty ? '-dirty' : '') : '';
    const built = build.date ? `built ${String(build.date).slice(0, 10)}` : '';
    const detail = [commit, built].filter(Boolean).join(', ');
    return `${cfg.version || '?'}${detail ? ` (${detail})` : ''}`;
}

async function showAbout() {
    let about: any = null;
    try { about = await api.server.about(); } catch { /* show what we can */ }
    const entries: any[] = [];
    if (about && typeof about === 'object') {
        const raw = about.entry ? api.asList(about.entry) : Object.entries(about).map(([k, v]) => ({ string: [k, v] }));
        for (const entry of raw) {
            if (entry.string && Array.isArray(entry.string)) entries.push([entry.string[0], entry.string[1]]);
            else if (Array.isArray(entry)) entries.push(entry);
        }
    }
    /* The client is one more row of the same list, not a footnote in another
       style: the dialog answers "what am I running", and the web administrator is
       half the answer. Its key names it explicitly, since the engine's own
       VERSION row sits directly above and would otherwise be ambiguous.
       Unreachable engine: the list still renders, carrying the row we can
       always answer plus a note for the one we can't. */
    entries.push(['Web Administrator', webAdminIdentity()]);
    if (!about) entries.unshift(['Engine', `v${store.getState('serverVersion') || '?'} — details unavailable`]);
    const kv = h('dl.kv');
    entries.forEach(([k, v]) => { kv.appendChild(h('dt', String(k))); kv.appendChild(h('dd', String(v ?? ''))); });
    modal({
        title: 'About Open Integration Engine',
        body: h('div',
            h('div.flex.items-center.gap-2.mb-[13px]', h('img', { src: appUrl('/assets/oie_logo_bottom_text.svg'), alt: 'Open Integration Engine', style: { width: '120px', margin: '0 auto', display: 'block' } })),
            kv),
        buttons: [{ label: 'Close', primary: true }]
    });
}

/* ---- rail ---- */

/* Label for a collapsed rail item. Portaled to <body> and position:fixed because
   .rail scrolls — an absolutely positioned child would be clipped by it, and would
   also pad its scrollWidth into a horizontal scrollbar. Shown on focus too, or the
   rail becomes unusable by keyboard once collapsed. */
function RailFlyout({ target }: any) {
    if (!target) return null;
    const r = target.el.getBoundingClientRect();
    return createPortal(
        <div className="rail-flyout visible" role="tooltip"
            style={{ left: r.right + 10, top: r.top + r.height / 2, transform: 'translateY(-50%)' }}>
            {target.label}
        </div>,
        document.body
    );
}

/* ---- topbar ---- */

/* Pip colours for the connection states. The status bar is the one place that
   reports connection health, so this lives with it rather than being shared. */
const CONN_PIP = { ok: 'ok', offline: 'err', unreachable: 'warn', reconnecting: 'busy' };

/*
 * Identity only: which engine this window is pointed at. Deliberately says nothing
 * about whether that engine is answering — a pip here as well as in the status bar
 * was the same fact twice, and the two bars are close enough together that the
 * repetition read as noise rather than emphasis.
 *
 * Note the split that makes this work: WHICH engine is stable, so it belongs in the
 * bar you stop reading after the first glance; whether it is UP changes, so it
 * belongs in the bar you look at when something seems wrong.
 */
function ServerChip({ info }: any) {
    if (!info) return <div className="server-chip"><span>…</span></div>;
    if (info.error) return <div className="server-chip"><span>engine details unavailable</span></div>;
    const identity = `${info.settings?.environmentName ? info.settings.environmentName + ' · ' : ''}${info.settings?.serverName || 'engine'} · v${info.version}`;
    return <div className="server-chip"><span>{identity}</span></div>;
}

function TopBar({ user, onLogout, serverInfo, ready }: any) {
    const title = useViewTitle();
    const { theme, toggle } = useTheme();
    const tz = useTimezone();
    const tzLabel = tz.mode.charAt(0).toUpperCase() + tz.mode.slice(1);
    const railCollapsed = useStoreKey('railCollapsed');
    return (
        <header className="topbar">
            <button className="icon-btn rail-toggle" aria-expanded={!railCollapsed} aria-controls="navigation"
                title={railCollapsed ? 'Show navigation' : 'Hide navigation'}
                onClick={() => {
                    store.setRailCollapsed(!railCollapsed);
                    if (railCollapsed && matchMedia('(max-width: 768px)').matches) {
                        requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail [data-nav-item]')?.focus());
                    }
                }}>
                {/* Plain hamburger when collapsed ("open it"), fold/collapse glyph when expanded.
                    size=24 sets the svg attr; `.topbar .rail-toggle svg` reinforces via CSS. */}
                <Icon name={railCollapsed ? 'menu' : 'menuOpen'} size={24} />
            </button>
            <div id="screen-title" className="view-title" role="heading" aria-level={1}>{title}</div>
            <div className="topbar-spacer" />
            <ServerChip info={serverInfo} />
            <button className="btn tz-toggle"
                title={`Timestamps shown in ${tzLabel} time (${tz.abbr}). Click to cycle Server / Local / UTC.`}
                onClick={() => { tz.cycle(); router.navigate(router.currentPath()); }}>
                <Icon name="clock" /><span>{tzLabel} · {tz.abbr}</span>
            </button>
            <button className="icon-btn" title="Toggle light/dark mode" onClick={toggle}>
                <Icon name={theme === 'light' ? 'moon' : 'sun'} />
            </button>
            <button type="button" className="icon-btn" title="Keyboard shortcuts" aria-label="Keyboard shortcuts"
                onClick={showShortcuts}>?</button>
            <UserMenu user={user} onLogout={onLogout} ready={ready} />
        </header>
    );
}

/* ---- engine selection (multi-engine) ---- */

function getCookie(name: any) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
}

// The engine this session is pointed at (from the oie-engine cookie + config),
// mirroring server/proxy.js resolveEngine — so the status bar / menu are accurate
// after a reload (the cookie persists), not just right after login. The cookie
// holds the engine's stable key, not a list index (issue #53); a selection that
// no longer resolves gets no label, matching the proxy's refusal to guess.
function currentEngineLabel(config: any) {
    const sel = getCookie('oie-engine');
    // A custom selection is only routable in devMode; without it the proxy
    // ignores the cookie, so don't claim the typed URL as this session's engine
    // — fall through to what the proxy actually resolves.
    if (sel === 'custom' && config.devMode) return getCookie('oie-engine-url') || 'custom engine';
    const engines = Array.isArray(config.engines) ? config.engines : [];
    // The server sends key+name only (name host-derived when unset), so the label
    // is just the name — no engine URL is exposed to the browser. Mirror
    // resolveEngine: absent cookie or single engine → the first entry; an
    // unresolvable selection in multi-engine mode gets no label.
    const eng = (sel && engines.length > 1) ? engines.find((e: any) => e.key === sel) : engines[0];
    return (eng && eng.name) || '';
}

// True when there's more than one engine to choose from (a dropdown or devMode).
function engineChoiceAvailable(config: any) {
    return (Array.isArray(config.engines) && config.engines.length > 1) || !!config.devMode;
}

// A stable identity for the selected engine (its key, '' in single-engine mode,
// or custom:<url>), derived from the routing cookies. Stored in sessionStorage
// when plugins load so a later sign-in to a different engine can detect the
// change and force a reload. login.tsx computes the same value from its picker
// state — keep the two formats in sync.
function loadedEngineKey() {
    const sel = getCookie('oie-engine');
    if (sel === 'custom') return `custom:${getCookie('oie-engine-url')}`;
    if (sel) return sel;
    // No cookie: the proxy routes to the first engine, so that is the identity
    // plugins were discovered against. Name it by key so a later sign-in that
    // accepts the picker's first-engine preselection compares equal and takes
    // the soft path instead of a needless hard reload. Single-engine mode has
    // no picker (login computes ''), so stay '' there.
    const engines = (store.getState('webadminConfig') || {}).engines;
    return (Array.isArray(engines) && engines.length > 1 && engines[0].key) || '';
}

// Switch engine: drop the routing cookies and return to a fresh login (a full
// reload re-bootstraps the app against the newly-chosen engine).
async function switchEngine(onLogout: any) {
    // Revoke against the current engine before changing its routing cookies.
    // A failed logout must leave the selection intact so it can be retried.
    if (!await onLogout()) return;
    document.cookie = 'oie-engine=; path=/; max-age=0';
    document.cookie = 'oie-engine-url=; path=/; max-age=0';
    location.reload();
}

/* Top-right account menu (replaces the old logout-only chip, which read as a
   "go to profile" button — issue #8). The chip shows who's signed in; clicking
   opens an account menu with self-service Edit Account / Change Password, a
   jump to Administrator Settings, and Sign out. */
/* Account menu — Radix DropdownMenu. It brings the trigger/menu wiring, focus
   management, typeahead and Escape; we keep the RBAC gating (a task the user is not
   authorized for renders nothing, exactly as the popup did) and the .ctx-menu skin
   so it still looks like every other menu in the app. */
function UserMenu({ user, onLogout, ready }: any) {
    useStoreKey('webPlugins');
    const me = store.getState('user') || user;
    const config = store.getState('webadminConfig') || {};
    const fullName = [me?.firstName, me?.lastName].filter(Boolean).join(' ');
    // Re-read the current user after a self-edit so the chip/status bar update.
    const refreshMe = async () => {
        try { const u = await api.auth.current(); if (u && u.username) store.setState('user', u); }
        catch { /* keep current */ }
    };
    const can = (group: any, task: any) => ready && (!task || platform.checkTask(group, task));
    const item = (label: any, icon: any, onSelect: any) => (
        <DropdownMenu.Item className="ctx-item" onSelect={onSelect}>
            <Icon name={icon} />{label}
        </DropdownMenu.Item>
    );
    return (
        <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
                <button className="user-chip" title="Account">
                    <Icon name="users" /><span>{user?.username || 'user'}</span><Icon name="chevD" size={14} />
                </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content className="ctx-surface" align="end" sideOffset={4} collisionPadding={8}>
                    <DropdownMenu.Label className="ctx-head">
                        <div className="ctx-head-name">{me?.username || 'user'}</div>
                        {fullName ? <div className="ctx-head-sub">{fullName}</div> : null}
                    </DropdownMenu.Label>
                    <DropdownMenu.Separator className="ctx-sep" />
                    {item('Edit Account', 'edit', () => openEditUserModal(store.getState('user') || me, { onSaved: refreshMe }))}
                    {/* An SSO session has no engine password to change — offering it
                        would set a local credential that SSO never consults. Omitted
                        rather than greyed: a disabled row in a short menu is noise. */}
                    {!isSsoSession() && item('Change Password', 'key', () => openChangePasswordModal(store.getState('user') || me))}
                    {can('view', 'doShowSettings') && item('Settings', 'settings', () => {
                        if (can('view', 'doShowSettings')) router.navigate('/settings?tab=administrator');
                    })}
                    <DropdownMenu.Separator className="ctx-sep" />
                    {engineChoiceAvailable(config) && item('Switch Engine', 'link', () => switchEngine(onLogout))}
                    {ready && item('Command palette', 'search', () => window.dispatchEvent(new Event('webadmin:palette')))}
                    {item('Sign out', 'logout', () => onLogout())}
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

/* ---- status bar ---- */

function StatusBar({ user, serverInfo, conn }: any) {
    const config = useStoreKey('webadminConfig') || {};
    const [clock, setClock] = useState('');
    /* A compare selection outlives the view it was made in, so the status bar is
       where it stays visible — the reference only, never any content. */
    const [compareAnchor, setCompareAnchor] = useState(() => getAnchor());
    useEffect(() => store.on('compare:changed', () => setCompareAnchor(getAnchor())), []);
    useEffect(() => {
        const tick = () => setClock(new Intl.DateTimeFormat([], {
            hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
        }).format(new Date()));
        tick();
        const t = setInterval(tick, 30000);
        return () => clearInterval(t);
    }, []);
    const configName = currentEngineLabel(config);
    // The engine's own identity (Settings → Server), joined the way the Swing
    // status bar does. The WAR ships a placeholder engine name — it cannot know
    // its host at build time — so there the engine names itself, with the
    // serving host (which in WAR mode IS the engine) standing in when the
    // Environment/Server Name fields are blank.
    const identity = [serverInfo?.settings?.environmentName, serverInfo?.settings?.serverName]
        .map((s: any) => (s == null ? '' : String(s).trim())).filter(Boolean).join(' - ');
    const engine = config.deployment === 'war'
        ? (identity || location.host)
        : (configName && identity && identity !== configName
            ? `${configName} | ${identity}`
            : configName || identity || apiUrl());
    let left = 'Connecting…';
    // Live connection state outranks the one-shot identity fetch: the identity is
    // from load time, whereas this is how the last request actually went.
    if (conn.state === 'offline') {
        left = 'No network connection — showing the last data received';
    } else if (conn.state === 'reconnecting') {
        left = `Reconnecting to ${engine}…`;
    } else if (conn.state === 'unreachable') {
        left = `Engine unreachable at ${engine}` + (conn.retryIn != null ? ` — retrying in ${conn.retryIn}s` : '');
    } else if (serverInfo && !serverInfo.error) {
        const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
        left = `Connected to: ${engine} as ${user?.username || ''}` + (name ? ` (${name})` : '');
    } else if (serverInfo && serverInfo.error) {
        left = `Engine unreachable at ${engine}`;
    }
    /* Still waiting on the first identity fetch: pulse rather than claim a state. */
    const pip = conn.state === 'ok' && !serverInfo ? 'busy' : (CONN_PIP as any)[conn.state];
    /* Retrying by hand used to be a click on the topbar chip. Connection state lives
       here now, so the affordance follows it rather than disappearing — the backoff
       reaches 30s between attempts, which is a long time to wait once you know the
       engine is back. Offline is excluded: there is nothing to retry against. */
    const canRetry = conn.state === 'unreachable';
    return (
        <footer className="statusbar">
            <span>
                <span className={'pip ' + pip} aria-hidden="true" />
                {canRetry
                    ? <button type="button" className="status-text status-retry" onClick={conn.retryNow}
                        title="Retry the connection now instead of waiting for the countdown.">{left}</button>
                    : <span className="status-text">{left}</span>}
            </span>
            {compareAnchor && (
                <span className="status-compare ml-auto" title={describeRef(compareAnchor)}>
                    <span aria-hidden="true">⇄</span> selected for compare
                </span>
            )}
            <span className={compareAnchor ? '' : 'ml-auto'}>{clock}</span>
        </footer>
    );
}

/* ---- restart banner ---- */

function RestartBanner() {
    const { state, dismiss } = useRestartWatch();
    if (state === 'hidden') return <div className="restart-banner hidden" />;
    return (
        <div className={'restart-banner' + (state === 'done' ? ' success' : '')}>
            {state === 'waiting' && <>
                <span className="spinner" style={{ width: 13, height: 13 }} />
                <span>Extension change staged — restart the engine to apply. Watching for the engine to come back…</span>
            </>}
            {state === 'offline' && <>
                <span className="spinner" style={{ width: 13, height: 13 }} />
                <span>Engine is restarting…</span>
            </>}
            {state === 'done' && <>
                <Icon name="check" size={14} />
                <span>Engine restarted with updated extensions.</span>
                <button className="btn btn-sm btn-primary" onClick={() => location.reload()}>Reload UI</button>
            </>}
            <button className="icon-btn" style={{ marginLeft: 'auto' }} title="Dismiss" onClick={dismiss}>
                <Icon name="x" size={13} />
            </button>
        </div>
    );
}

/* ---- shell ---- */

function AppShell({ user, onLogout }: any) {
    const [bootError, setBootError] = useState(false);
    const [bootReady, setBootReady] = useState(false);
    const outletRef = useRef<any>(null);
    const reactTasksRef = useRef<any>(null);
    const serverInfo = useServerIdentity();
    const conn = useConnectionStatus();

    // Hand core/router.js the React outlet, start the engine once, then route.
    useEffect(() => {
        setReactTasksHost(reactTasksRef.current);
        let cancelled = false;
        (async () => {
            // The engine timezone resolves BEFORE the first route mounts, so the view
            // renders its timestamps in the right zone from the start. Loading it
            // after and remounting the view to restamp would tear the view down
            // mid-boot — a click landing in that gap is silently eaten. Riding
            // alongside startEngine, it costs boot no extra round trip.
            try { await Promise.all([
                startEngine(),
                import('../core/timezone.js').then((tz: any) => tz.loadServerTimezone()).catch(() => {}),
            ]); } catch (error) {
                console.error('[plugins] access controls could not be loaded:', error);
                if (!cancelled) setBootError(true);
                return;
            }
            if (cancelled) return;
            setBootReady(true);
            router.setOutlet(outletRef.current);
            // Land on the dashboard for a bare root URL; a deep link (refresh /
            // bookmark of /channels/x/edit) is left intact for the router to match.
            if (router.currentPath() === '/') history.replaceState(null, '', routeUrl('/dashboard'));
            router.start();
        })();
        return () => { cancelled = true; router.setOutlet(null); };
    }, []);

    const railVersion = serverInfo && !serverInfo.error ? `engine v${serverInfo.version}` : '';
    const railCollapsed = useStoreKey('railCollapsed');
    const useDarkWordmark = useStoreKey('railForeground') === '#000000';
    const darkWordmark = appUrl('/assets/oie_logo_banner_text.svg');
    const whiteWordmark = appUrl('/assets/oie_logo_banner_text_white.svg');
    const [peek, setPeek] = useState<any>(null);

    // On phone/tablet the rail is an off-canvas drawer — close it after navigating
    // (transient, so the desktop open/closed preference isn't overwritten). Only a
    // genuine navigation to a DIFFERENT path closes it: the drawer's start state
    // comes from initRailCollapsed, so the initial route settle must be ignored
    // (its route:changed can arrive after a slow boot, once the user has already
    // opened the drawer), and a same-path re-stamp (timezone-load restamp, tz
    // toggle) must not slam a just-opened drawer shut.
    useEffect(() => {
        let lastPath: any = null;
        const close = (e: any) => {
            const path = e?.detail?.path ?? null;
            const navigated = lastPath !== null && path !== lastPath;
            const main = outletRef.current;
            if (main && !document.querySelector('[role=dialog][data-state=open],[role=menu][data-state=open]')
                && !main.contains(document.activeElement) && (navigated || document.activeElement === document.body)) {
                main.focus({ preventScroll: true });
            }
            lastPath = path;
            if (navigated && window.matchMedia && window.matchMedia('(max-width: 768px)').matches) {
                store.setState('railCollapsed', true);
            }
        };
        window.addEventListener('route:changed', close);
        return () => window.removeEventListener('route:changed', close);
    }, []);

    return (
        <div className={'shell' + (railCollapsed ? ' rail-collapsed' : '')}>
            <a href="#main-content" className="skip-main" onClick={event => {
                event.preventDefault();
                outletRef.current?.focus();
            }}>Skip to main content</a>
            <aside id="navigation" className="rail" data-region="navigation" aria-label="Navigation"
                onBlur={event => {
                    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)
                        && !event.relatedTarget.closest('[role=dialog],[role=menu]') && matchMedia('(max-width: 768px)').matches) {
                        store.setState('railCollapsed', true);
                    }
                }}>
                <div className="rail-brand">
                    {!railCollapsed && (
                        <picture className="block w-full">
                            {/* Keep the existing white artwork when the system overrides the rail palette. */}
                            <source media="(forced-colors: active)" srcSet={whiteWordmark} />
                            <img src={useDarkWordmark ? darkWordmark : whiteWordmark} alt="Open Integration Engine"
                                className="block h-auto w-full" />
                        </picture>
                    )}
                </div>
                {/* Navigation only. Per-view task panes portal into .view-tasks in the
                    content column instead (see below) — they change on every navigation,
                    and having them here pushed the nav around and off-screen. */}
                {/* ONE list of groups, merged from the registry and the user's
                    navLayout preference — so an item can be dragged between the
                    app's groups, a plugin's section, the Other actions and groups
                    the user invents. See react/nav-rail.jsx. */}
                <div className="rail-panes">
                    {bootReady && <NavRail collapsed={railCollapsed} onPeek={setPeek} onLogout={onLogout} />}
                </div>
                <div className="rail-foot"><span id="rail-version">{railVersion}</span></div>
            </aside>
            <CommandPalette ready={bootReady} />
            {/* Off-canvas drawer backdrop (phone/tablet only via CSS) — tap to close. */}
            {railCollapsed && <RailFlyout target={peek} />}
            <div className="rail-backdrop" onClick={() => store.setState('railCollapsed', true)} />
            <TopBar user={user} onLogout={onLogout} serverInfo={serverInfo} ready={bootReady} />
            <div className="content">
                <RestartBanner />
                {/* Every view's task pane lands here through <ViewTasks> — its own
                    column beside the content it acts on, separate from navigation so
                    the nav no longer moves when tasks change. Stays empty (and
                    collapsed away by CSS) for views that declare no tasks. */}
                <div className="content-row">
                    <div className="view-tasks" data-region="tasks" ref={reactTasksRef} />
                    <main id="main-content" tabIndex={-1} aria-labelledby="screen-title" ref={outletRef} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                        {bootError && <div className="panel" role="alert">
                            <div className="panel-header">Unable to load access controls</div>
                            <div className="panel-body">
                                <p>Your permissions could not be verified. Reload to try again.</p>
                                <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
                                <button className="btn" onClick={onLogout}>Sign out</button>
                            </div>
                        </div>}
                    </main>
                </div>
            </div>
            <StatusBar user={user} serverInfo={serverInfo} conn={conn} />
        </div>
    );
}

/* ---- login + auth gate ---- */

function BootSplash() {
    return (
        <div className="boot-splash">
            <div className="boot-mark" />
            <div className="boot-label">OPEN INTEGRATION ENGINE</div>
        </div>
    );
}

/* Login Notification + consent modal (Swing CustomBannerPanelDialog). Resolves
   true when the user accepts, false on decline / dismiss. */
function loginNotificationDialog(message: any) {
    return new Promise((resolve: any) => {
        modal({
            title: 'Login Notification',
            body: h('div', { style: { whiteSpace: 'pre-wrap', maxWidth: '540px', maxHeight: '55vh', overflow: 'auto', lineHeight: '1.55' } }, String(message ?? '')),
            onClose: () => resolve(false),
            buttons: [
                { label: 'I Decline', onClick: () => resolve(false) },
                { label: 'I Accept', primary: true, onClick: () => resolve(true) }
            ]
        });
    });
}

/* Scope the local settings (system prefs, theme, rail state) to the connected
   engine's server id AND the signed-in user, so a different engine — or a different
   user on the same browser — keeps them separate. Runs before the authed shell
   (and its views) render. */
async function establishPrefScope(user: any, assertSession: () => void) {
    let id: any = null;
    try { id = await api.server.id(); } catch { /* fall back to the un-scoped key */ }
    assertSession();
    store.setPrefScope(id, user && user.id);
    store.reapplyScopedSettings();
    // Density and the typeface pair live in the prefs store, so they can only be
    // applied once the scope is known — unlike the theme, which is mirrored to
    // localStorage for boot.
    store.setTableDensity(getPref('tableDensity'));
    store.setFontUi(getPref('fontUi'));
    store.setFontMono(getPref('fontMono'));
}

export function App() {
    const user = useStoreKey('user');
    const [authChecked, setAuthChecked] = useState(false);
    const [idleRevoking, setIdleRevoking] = useState(false);
    // Bundled MFA/extended-login authenticators register pre-login (see
    // login-authenticators.js) — the login screen may need them before any
    // session or engine-served plugin exists.
    useEffect(() => {
        registerLoginAuthenticators();
        window.addEventListener('keydown', guardActivation, true);
        return () => window.removeEventListener('keydown', guardActivation, true);
    }, []);

    useEffect(() => {
        purgeChannelDrafts();
        // Cache deletion can take Chrome tens of seconds. Keep it off the
        // document response and let the login/shell render while it completes.
        void migrateLegacyCache().catch(() => console.warn('[cache] Legacy cache cleanup will retry on the next page load.'));
        store.initTheme();
        store.initRailCollapsed();
        initSplitters();
        initTruncationTitles();
        let alive = true;
        // Another tab changed engine or signed in. Drop this document's work
        // without changing shared cookies or attempting logout as the new user.
        const sessionChanged = () => {
            store.setState('user', null);
            store.setState('navGuard', null);
            router.setOutlet(null);
            queryClient.clear();
            clearListState();
            takeSsoPending();
            if (isOidcCallback()) takeOidcCallback();
            location.reload();
        };
        window.addEventListener('oie-session-changed', sessionChanged);
        (async () => {
            // Fetch the web-admin config (engine list, devMode) BEFORE the auth check
            // so the login screen can render the engine picker if there's a choice.
            try {
                const res = await fetch(appUrl('/webadmin/config.json'));
                if (res.ok && alive) store.setState('webadminConfig', await res.json());
            } catch { /* optional */ }
            try {
                if (isIdleLocked()) {
                    holdAutoRedirect();
                    store.setState('loginNotice', 'You were signed out after a period of inactivity.');
                    return;
                }
                const u = await api.auth.current();
                if (u && u.username && alive) {
                    // A page that loads on the provider's callback route must reach
                    // the login card even though this tab still holds a session: the
                    // card is the only thing that completes a sign-in, and the
                    // attempt may be someone else's. Rendering the shell here would
                    // swallow the outcome for good — worst for a refusal, where a
                    // user revoked at the IdP would land in a working admin UI on
                    // their previous session with no message at all.
                    if (isExpectedOidcCallback()) {
                        store.setState('user', null);
                        return;   // the finally below still sets authChecked
                    }
                    // A callback this tab never asked for — a link carrying
                    // ?error= — must not evict a working session: scrub it and
                    // carry on. Anyone can craft such a link.
                    if (isOidcCallback()) takeOidcCallback();
                    const pendingLogin = takePendingLoginFinish();
                    await onLoginSuccess(u, pendingLogin ? { graceMessage: pendingLogin.graceMessage } : { notify: false });
                }
            } catch { /* not signed in */ }
            finally { if (alive) setAuthChecked(true); }
        })();
        // One exit path for every "this session is over" signal; only the
        // inline reason shown on the login screen differs.
        const dropToLogin = (notice: string) => {
            // Ignore while already on the login screen (the boot auth-check 401),
            // matching the vanilla shell's loginShowing guard — otherwise a
            // spurious setState re-render can disrupt the login form.
            if (!store.getState('user')) return;
            // NOT a toast: toast(msg,'warn') routes through detailModal, which put a
            // blocking dialog over the login form. The login screen shows its own
            // reason inline instead — nothing to dismiss before signing back in.
            store.setState('loginNotice', notice);
            store.setState('user', null);
            scrubSessionState();
            // The deep link (which channel was open) must not sit in the address
            // bar over the login card for the next person to read (#24).
            history.replaceState(null, '', routeUrl('/'));
        };
        const off = onSessionExpired(() => dropToLogin('Your session expired — please sign in again.'));
        // The server refuses to route for this tab's remembered engine (421
        // ENGINE_UNKNOWN: the engine was removed or renamed — issue #53). Same
        // exit as expiry; the login screen's picker then demands an explicit
        // re-pick instead of guessing an engine.
        const offEngine = onEngineUnknown(() => dropToLogin('The engine you were signed in to is no longer available — choose an engine and sign in again.'));
        return () => {
            alive = false; off(); offEngine();
            window.removeEventListener('oie-session-changed', sessionChanged);
        };
    }, []);

    // A login in ANOTHER TAB of this browser replaces the engine session cookie
    // for every tab (JSESSIONID is browser-wide), leaving this tab rendering the
    // previous user's UI while its API calls ride the new user's session. On tab
    // focus, re-check who the session belongs to and reload if it changed —
    // re-bootstrapping nav, plugins, and permissions as that user.
    useEffect(() => {
        if (!user) return undefined;
        let alive = true, last = 0;
        const check = async () => {
            const now = Date.now();
            if (now - last < 5000) return;   // focus + visibilitychange fire together
            last = now;
            try {
                const u = await api.auth.current();
                if (!alive || !u || !u.username) return;
                if (String(u.id) !== String(user.id)) {
                    toast(`This browser is now signed in as ${u.username} — reloading`, 'warn');
                    setTimeout(() => window.location.reload(), 800);
                }
            } catch { /* expired/unreachable — the session-expiry flow handles it */ }
        };
        const onVis = () => { if (document.visibilityState === 'visible') check(); };
        window.addEventListener('focus', check);
        document.addEventListener('visibilitychange', onVis);
        return () => {
            alive = false;
            window.removeEventListener('focus', check);
            document.removeEventListener('visibilitychange', onVis);
        };
    }, [user]);

    /* Everything a departed session must not leave behind for the next user of
       this tab (#22/#24): the TanStack cache (a different user signing in within
       staleTime saw the previous user's channels instantly), the code-template
       completion catalog, Monaco models/undo stacks (logout swaps the DOM via
       replaceState, so the route-change sweep never fires), the per-view pane
       layout, the working-copy store keys, and — in devMode — the typed engine
       URL cookie, which otherwise prefills for the next person. */
    const scrubSessionState = () => {
        store.setState('editorSave', null);
        discardEngineResponses();
        router.setOutlet(null);
        closeContextMenu({ restore: false });
        closeSessionDialogs();
        purgeChannelDrafts();
        queryClient.clear();
        clearListState();
        invalidateCompletions();
        clearActiveScope();
        // Deferred: the editors only DETACH when React swaps in the login card,
        // which happens on the render after the setState calls around us.
        setTimeout(disposeDetachedMonaco, 0);
        resetPaneCollapsed();
        store.setState('editingChannel', null);
        store.setState('editingChannelNew', false);
        store.setState('editingChannelDirty', false);
        store.setState('editingAlert', null);
        store.setState('editingAlertNew', false);
        store.setState('editingAlertDirty', false);
        // Drop the devMode routing pair TOGETHER: an oie-engine=custom left
        // behind without its URL is an unresolvable selection every other tab
        // then 421s on. A named-engine choice (k:…) stays — that's the picker's
        // memory for the next sign-in.
        if (getCookie('oie-engine') === 'custom') document.cookie = 'oie-engine=; Max-Age=0; path=/';
        // The next sign-in in this tab may be local (break-glass) — it must get
        // its password controls back.
        clearSsoSession();
        document.cookie = 'oie-engine-url=; Max-Age=0; path=/';
    };

    const onLogout = async () => {
        try { await api.auth.logout(); }
        catch (e: any) {
            if (e.status !== 401) {
                toast('Sign-out failed. Your session may still be active. Please try again.', 'error');
                return false;
            }
        }
        // Sign out means "show me the card". With auto-redirect on, the card
        // would otherwise bounce straight back to the provider — whose own
        // session is still alive — and sign the user in again within a second.
        holdAutoRedirect();
        /* The client-side counterpart to core/api.js's session-expired hook: a
           deliberate sign-out is never a 401, so anything holding session-scoped
           data (core/compare.js's selection, and the compare overlay's in-memory
           message content) has no other way to hear about it. Fired by the idle
           auto-logout below too — both are "this session is over". */
        store.emit('session:logout');
        store.setState('user', null);
        store.setState('navGuard', null);
        scrubSessionState();
        store.setPrefScope(null, null);   // next sign-in re-scopes to that user
        resetSessionExpired();
        history.replaceState(null, '', routeUrl('/'));
        return true;
    };

    const onLoginSuccess = async (u: any, { graceMessage = null, notify = true }: { graceMessage?: string | null; notify?: boolean } = {}) => {
        // A successful credential check is only the start of this operation.
        // Welcome can outlive its session while store.user is still null, when
        // the ordinary shell expiry handler deliberately does nothing.
        const assertEngine = captureEngineSession();
        // A previous session may already have fired the one-shot expiry event.
        // This authenticated attempt needs its own notification before setup.
        resetSessionExpired();
        let sessionEnded = false;
        const offExpired = onSessionExpired(() => { sessionEnded = true; });
        const offEngine = onEngineUnknown(() => { sessionEnded = true; });
        const assertSession = () => {
            assertEngine();
            if (sessionEnded) throw new Error('Your session ended — please sign in again.');
        };
        try {
            // Login notification + consent (Swing LoginPanel.handleSuccess): when the
            // server requires it, the user must accept the message before entering;
            // declining logs them back out.
            if (notify) try {
                const pub = await api.server.publicSettings();
                assertSession();
                const enabled = pub && (pub.loginNotificationEnabled === true || pub.loginNotificationEnabled === 'true');
                if (enabled && String(pub.loginNotificationMessage ?? '').trim()) {
                    const accepted = await loginNotificationDialog(pub.loginNotificationMessage);
                    assertSession();
                    if (!accepted) {
                        await api.auth.logout().catch(() => {});
                        assertSession();
                        // Inline on the login screen, like the other reasons we send someone back.
                        store.setState('loginNotice', 'Sign-in canceled — the notification must be accepted to continue.');
                        return;
                    }
                    if (u && u.id != null) api.users.acknowledgeNotification(u.id).catch(() => {});
                }
            } catch { assertSession(); /* public settings unavailable — don't block login */ }
            store.setState('navGuard', null);
            // First-login wizard (Swing FirstLoginDialog): prompt for a password +
            // profile when the engine's "firstlogin" user preference is set. Fails
            // open internally, but guard here too so it can never block sign-in.
            let welcomed = true;
            try { welcomed = await maybeShowWelcome(u, assertSession); } catch { /* never block login on the welcome wizard */ }
            assertSession();
            if (!welcomed && !isSsoSession()) {
                await api.auth.logout().catch(() => {});
                assertSession();
                store.setState('loginNotice', 'Sign-in canceled — set a new password to continue.');
                return;
            }
            // Scope prefs/theme only while this login still owns the session.
            await establishPrefScope(u, assertSession);
            assertSession();
            setIdleLocked(false);
            store.setState('user', u);
            // Password grace period (Swing LoginPanel → ChangePasswordDialog): login was
            // accepted but the password is expiring — the engine's message says when.
            if (graceMessage != null) {
                openChangePasswordModal(u, { message: graceMessage || 'Your password is expiring soon.' });
            }
        } finally { offExpired(); offEngine(); }

    };

    // Tab-close guard (Swing's confirmLeave on window close): the native browser
    // prompt when any editor holds unsaved work. Channel editor/wizard share the
    // Dirty flags span channel/alert editor handoffs; other editors register
    // checks (core/unsaved).
    useEffect(() => {
        const onBeforeUnload = (e: any) => {
            if (!store.getState('user')) return;
            if (store.getState('editorSave') || store.getState('editingChannelDirty') || store.getState('editingAlertDirty')
                || editorDrafts().some(draft => draft.unsaved) || hasUnsavedWork()) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, []);

    // Engine policy: auto logout after N idle minutes (Settings → Server). The same
    // client-side enforcement as Swing's InactivityListener — the engine publishes
    // the interval; this client watches its own input events.
    useEffect(() => {
        if (!user) return undefined;
        startIdleLogout(async () => {
            setIdleLocked(true);
            holdAutoRedirect();
            setIdleRevoking(true);
            // Start with the old routing context, then conceal the session now.
            // New sign-in waits for this bounded request to settle, so a late
            // logout response cannot overwrite the new session's cookies.
            const revoked = api.auth.inactivityLogout();
            store.emit('session:logout');
            store.setState('user', null);
            store.setState('navGuard', null);
            scrubSessionState();
            store.setPrefScope(null, null);
            resetSessionExpired();
            history.replaceState(null, '', routeUrl('/'));
            store.setState('loginNotice', 'You were signed out after a period of inactivity.');
            try { await revoked; } catch { /* local lock persists until a new sign-in */ }
            finally { setIdleRevoking(false); }
        });
        return () => stopIdleLogout();
         
    }, [user]);

    if (!authChecked) return <BootSplash />;
    if (idleRevoking) return <div className="boot-splash" role="status">Session locked after inactivity. Finishing sign-out…</div>;
    if (!user) return <LoginForm onSuccess={onLoginSuccess} />;
    return <AppShell user={user} onLogout={onLogout} />;
}
