/*
 * Minimal app state: a key/value store with subscriptions, plus a global
 * event bus. Views and plugins share session/server state through this.
 */

const state: Record<string, any> = {};
const subs: Record<string, Array<(value: any) => void>> = {};

export function setState(key: string, value: any): void {
    state[key] = value;
    // A throwing subscriber must not starve the ones after it — listeners are
    // independent (views, plugins) and one plugin's bug shouldn't wedge the shell.
    (subs[key] || []).forEach(fn => { try { fn(value); } catch (e) { console.error('[store] subscriber failed for', key, e); } });
}

export function getState(key: string): any { return state[key]; }

export function subscribe(key: string, fn: (value: any) => void): () => void {
    (subs[key] = subs[key] || []).push(fn);
    return () => { subs[key] = subs[key].filter(f => f !== fn); };
}

/* ---- event bus ---- */

const bus = new EventTarget();

export function emit(event: string, detail?: any): void {
    bus.dispatchEvent(new CustomEvent(event, { detail }));
}

export function on(event: string, fn: (detail: any) => void): () => void {
    const handler = (e: Event) => fn((e as CustomEvent).detail);
    bus.addEventListener(event, handler);
    return () => bus.removeEventListener(event, handler);
}

/* ---- per-user, per-server scope for local (localStorage) settings ---- */

// EVERY local setting (system prefs, theme, rail state) is namespaced by BOTH the
// engine's server id and the signed-in user id, so (a) the same browser pointed at
// a different engine, and (b) two users sharing one browser, each keep their own
// settings. Set at login, before the shell/views render; empty pre-login (falls
// back to the bare/global key).
let serverNamespace = '';
let userNamespace = '';

export function setPrefScope(serverId: string | number | null | undefined, userId: string | number | null | undefined): void {
    serverNamespace = serverId ? String(serverId).trim() : '';
    userNamespace = (userId != null && userId !== '') ? String(userId).trim() : '';
}

export function scopedKey(base: string): string {
    let key = base;
    if (serverNamespace) key += `:${serverNamespace}`;
    if (userNamespace) key += `:${userNamespace}`;
    return key;
}

/* ---- theme ---- */

// Global "last used" theme — applied instantly at boot before the server/user are
// known, so first paint never flashes light->dark, and a pre-scope saved theme
// carries over.
const THEME_LAST_KEY = 'oie-theme';

export function setTheme(theme: string): void {
    document.documentElement.dataset.theme = theme;
    try {
        localStorage.setItem(scopedKey('oie-theme'), theme);   // this user's theme on this server
        localStorage.setItem(THEME_LAST_KEY, theme);           // last-used, for the next boot
    } catch { /* private mode */ }
    setState('theme', theme);
}

export function initTheme(): void {
    // Pre-login the server/user are unknown, so apply the last-used theme instantly
    // (no flash). reapplyScopedSettings() reconciles to this user's saved theme once
    // the server id + user are known. Light is the default (classic Swing look).
    let theme = 'light';
    try { theme = localStorage.getItem(THEME_LAST_KEY) || 'light'; } catch { /* private mode */ }
    document.documentElement.dataset.theme = theme;
    state.theme = theme;
}

/* ---- table density ---- */

export const TABLE_DENSITIES: string[] = ['compact', 'normal', 'wide'];

/* On <html> so it also reaches grids rendered inside dialogs, which Radix portals
   outside the app tree. */
export function setTableDensity(density: string): void {
    const value = TABLE_DENSITIES.includes(density) ? density : 'normal';
    document.documentElement.dataset.tableDensity = value;
    setState('tableDensity', value);
}

/* ---- typeface ---- */

export const FONT_UI_OPTIONS: string[] = ['inter', 'plex', 'b612', 'martian', 'system'];
export const FONT_MONO_OPTIONS: string[] = ['jetbrains', 'plexmono', 'b612mono', 'martian', 'system'];

/* Same placement rationale as density above. Each value — the defaults
   included — maps to one --font-ui / --font-mono override in app.css, and the
   attribute is always written, so the DOM states the active choice and a
   nested carrier (the Settings preferences preview) can express "back to the
   default" over a non-default choice saved here on <html>. */
export function setFontUi(font: string): void {
    const value = FONT_UI_OPTIONS.includes(font) ? font : 'inter';
    document.documentElement.dataset.fontUi = value;
    setState('fontUi', value);
}

export function setFontMono(font: string): void {
    const value = FONT_MONO_OPTIONS.includes(font) ? font : 'jetbrains';
    document.documentElement.dataset.fontMono = value;
    setState('fontMono', value);
}

/* ---- left nav (rail) collapse ---- */

// Phone/tablet: the rail is an off-canvas drawer that starts closed (content
// full-width), independent of the saved desktop open/closed preference.
function narrowViewport(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(max-width: 768px)').matches;
}

export function setRailCollapsed(collapsed: boolean): void {
    // Opening or dismissing the compact drawer is temporary.
    if (!narrowViewport()) {
        try { localStorage.setItem(scopedKey('oie-rail-collapsed'), collapsed ? '1' : '0'); } catch { /* private mode */ }
    }
    setState('railCollapsed', !!collapsed);
}

export function initRailCollapsed(): void {
    let collapsed = false;
    try { collapsed = localStorage.getItem(scopedKey('oie-rail-collapsed')) === '1'; } catch { /* private mode */ }
    if (narrowViewport()) collapsed = true;   // drawer starts closed on small screens
    state.railCollapsed = collapsed;
}

// Reconcile the boot-applied local settings (theme, rail) to this user's saved
// values once the server id + user are known (post-login). The system prefs
// (core/prefs.js) read lazily and pick up the scope on their next access.
export function reapplyScopedSettings(): void {
    try {
        const t = localStorage.getItem(scopedKey('oie-theme'));
        if (t && t !== state.theme) setTheme(t);
    } catch { /* private mode */ }
    if (!narrowViewport()) {   // on a drawer viewport, leave the rail closed (initRailCollapsed)
        try {
            const r = localStorage.getItem(scopedKey('oie-rail-collapsed'));
            if (r !== null) setRailCollapsed(r === '1');
        } catch { /* private mode */ }
    }
}
