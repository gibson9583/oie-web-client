/*
 * Browser-side user preferences (the web-admin equivalent of the Swing
 * Administrator settings panel). These are per-browser, stored in localStorage —
 * only the settings that actually map to web-admin behavior are kept; the
 * Swing panel's RSyntaxTextArea/editor shortcut settings do not apply (Monaco
 * manages its own). Namespaced per engine AND per user (scopedKey) so a different
 * engine, or a different user on the same browser, keeps separate settings.
 */

import { scopedKey } from './store.js';

const BASE_KEY = 'webadmin-prefs';
const storageKey = () => scopedKey(BASE_KEY);

/*
 * The dashboard's poll interval, in seconds — Swing's default, and deliberately
 * the same number.
 *
 * The status poll fetches EVERY deployed channel's statuses on every tick, so its
 * cost is the channel count times the rate. At five seconds a thousand-channel
 * engine was being asked for the whole board twelve times a minute, per open
 * dashboard; the Swing client has always asked three times a minute
 * (StatusUpdater's DEFAULT_INTERVAL_TIME), and its own tooltip tells operators to
 * raise it further for "slower servers with more channels".
 *
 * Anyone who wants the faster board still has the preference on Settings →
 * Administrator, which is exactly how the desktop client offers it.
 */
export const DASHBOARD_REFRESH_SECONDS = 20;

/** The web admin's preference set. Stored values may add unknown keys (older or
    newer builds, plugins) — reads fall back to these defaults per key. */
export interface PrefValues {
    // System Preferences
    dashboardRefreshSeconds: number;
    messagePageSize: number;
    eventPageSize: number;
    /** pretty-print XML/JSON in the message browser by default */
    formatMessages: boolean;
    /** show the viewer chooser even when an attachment's MIME type matches */
    messageBrowserShowAttachmentTypeDialog: boolean;
    /** confirm new text and regex searches in the message browser */
    textSearchWarning: boolean;
    /** require the REPROCESSALL / remove confirmations */
    confirmReprocessRemove: boolean;
    /** ask whether message-tree additions should use an iterator */
    filterTransformerShowIteratorDialog: boolean;
    /** bundle/import a channel's code template libraries */
    importLibrariesWithChannels: 'yes' | 'no' | 'ask';
    exportLibrariesWithChannels: 'yes' | 'no' | 'ask';
    /** the New Channel builder: 'ask' shows a chooser each time (classic tabbed
        editor vs. step-by-step guided wizard); 'classic' or 'guided' skip it. */
    newChannelDefault: 'ask' | 'classic' | 'guided';
    /** the New Alert builder (same model as newChannelDefault) */
    newAlertDefault: 'ask' | 'classic' | 'guided';
    /** show the "switch to the other view" task in the channel editor / wizard */
    showViewSwitch: boolean;
    /** which of the two interchangeable dashboard looks to show */
    dashboardView: 'classic' | 'cards';
    /** card view: remembered "group by" choice */
    cardsGroupBy: 'none' | 'group' | 'tag' | 'state';
    /** card view: show Lifetime statistics (true) vs. Current (false) */
    cardsLifetime: boolean;
    /** row height in the data grids only — forms and editors keep the baseline */
    tableDensity: 'compact' | 'normal' | 'wide';
    /** typeface for chrome — labels, navigation, forms */
    fontUi: 'inter' | 'plex' | 'b612' | 'martian' | 'system';
    /** typeface for data — grids, logs, payloads, and the code editor */
    fontMono: 'jetbrains' | 'plexmono' | 'b612mono' | 'martian' | 'system';
    /** command palette: ids of the last few entries run, most recent first */
    paletteRecent: string[];
    /** per-user navigation layout: a SPARSE overlay on platform.navItems() —
        null = untouched. The merge and every edit live in core/nav-layout.ts. */
    navLayout: any;
}

export const PREF_DEFAULTS: PrefValues = {
    dashboardRefreshSeconds: DASHBOARD_REFRESH_SECONDS,
    messagePageSize: 20,
    eventPageSize: 100,
    formatMessages: true,
    messageBrowserShowAttachmentTypeDialog: true,
    textSearchWarning: true,
    confirmReprocessRemove: true,
    filterTransformerShowIteratorDialog: true,
    importLibrariesWithChannels: 'ask',
    exportLibrariesWithChannels: 'ask',
    newChannelDefault: 'ask',
    newAlertDefault: 'ask',
    showViewSwitch: true,
    dashboardView: 'classic',
    cardsGroupBy: 'none',
    cardsLifetime: false,
    tableDensity: 'normal',
    fontUi: 'inter',
    fontMono: 'jetbrains',
    paletteRecent: [],
    navLayout: null
};

const listeners = new Set<() => void>();

/** Observe preference edits in this window and other tabs, including resets. */
export function onPrefsChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

let cache: Record<string, any> | null = null;
let cacheKey: string | null = null;   // storageKey the cache belongs to; re-reads when the server namespace changes

// Keep changes made while storage was unavailable across subsequent merges.
let unsaved: Record<string, any> | null = null;

function all(refresh = false): Record<string, any> {
    const key = storageKey();
    if (cacheKey !== key) {
        cacheKey = key;
        cache = unsaved = null;
    }
    if (cache && !refresh) return cache;
    let stored: Record<string, any> | null;
    try { stored = JSON.parse(localStorage.getItem(key) || '{}'); }
    catch { stored = cache; }
    cache = { ...PREF_DEFAULTS, ...stored, ...unsaved };
    return cache;
}

if (typeof window !== 'undefined') window.addEventListener?.('storage', event => {
    if (event.key !== null && event.key !== storageKey()) return;
    all(true);
    for (const listener of listeners) listener();
});

/** Read one preference (falls back to its default). */
export function getPref(key: string): any {
    const v = all()[key];
    return v === undefined ? (PREF_DEFAULTS as Record<string, any>)[key] : v;
}

/** Merge and persist a set of preferences. */
export function setPrefs(obj: Partial<PrefValues> & Record<string, any>): void {
    // A storage event from another tab may still be queued when we save.
    cache = { ...all(true), ...obj };
    try {
        localStorage.setItem(storageKey(), JSON.stringify(cache));
        unsaved = null;
    } catch { unsaved = { ...unsaved, ...obj }; }
    for (const listener of listeners) listener();
}

/** Reset all preferences to their defaults. */
export function resetPrefs(): void {
    cache = { ...PREF_DEFAULTS };
    cacheKey = storageKey();
    try {
        localStorage.removeItem(cacheKey);
        unsaved = null;
    } catch { unsaved = cache; }
    for (const listener of listeners) listener();
}
