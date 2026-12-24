/*
 * Display preferences and tag rendering shared by the Dashboard and Channels
 * boards. Swing keeps ONE set of these user preferences for both panels
 * (channelGroupViewEnabled, showTags, tagTextMode), so a choice made on one
 * board carries to the other. The localStorage keys keep their original
 * `oie-dash-` names so choices saved before the Channels board had the toggles
 * survive.
 */

import { useRef } from 'react';
import { cornerToast } from '@oie/web-ui';
import { rangeKeys } from '../../core/row-navigation.js';
import { iconPath } from '../../core/icons.js';
import type { LifecycleAction } from './channel-lifecycle.js';

export type ViewMode = 'group' | 'channel';
export type TagMode = 'names' | 'icons' | 'off';

export function lsGet(key: string, fallback: string) {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}

export function lsSet(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/* Groups / Channels row arrangement — Swing's table-mode toggle buttons. */
export function loadViewMode(): ViewMode {
    return lsGet('oie-dash-view', 'group') === 'channel' ? 'channel' : 'group';
}

export function saveViewMode(mode: ViewMode) {
    lsSet('oie-dash-view', mode);
}

export const VIEW_MODE_OPTIONS = [
    { value: 'group', icon: 'folder', title: 'Group view' },
    { value: 'channel', icon: 'channels', title: 'Channel view' }
];

/* Tags as names / icons / hidden — Swing's two tag-mode toggle buttons, where
   deselecting the active one hides the tags. */
export function loadTagMode(): TagMode {
    const saved = lsGet('oie-dash-tagmode', 'names');
    return saved === 'icons' || saved === 'off' ? saved : 'names';
}

export function saveTagMode(mode: TagMode) {
    lsSet('oie-dash-tagmode', mode);
}

export const TAG_MODE_OPTIONS = [
    { value: 'names', label: 'Names', title: 'Show tags as names' },
    { value: 'icons', label: 'Icons', title: 'Show tags as icons' },
    { value: 'off', label: 'Off', title: 'Hide tags' }
];

/* ChannelTag backgroundColor arrives as {red, green, blue, alpha}. */
export function tagRgb(tag: any, alpha?: number) {
    const c = tag?.backgroundColor;
    if (c && typeof c === 'object' && c.red !== undefined && c.green !== undefined && c.blue !== undefined) {
        return alpha !== undefined ? `rgba(${c.red}, ${c.green}, ${c.blue}, ${alpha})` : `rgb(${c.red}, ${c.green}, ${c.blue})`;
    }
    return null;
}

/* Per-tag color applied like the .tag.<color> variants (tint fill, colored
   border), with text mixed toward the theme foreground so arbitrary/pale tag
   colors stay readable in both themes. */
export function tagPillStyle(tag: any) {
    const c = tagRgb(tag);
    if (!c) return undefined;
    return {
        background: `color-mix(in srgb, ${c} 26%, transparent)`,
        borderColor: `color-mix(in srgb, ${c} 40%, transparent)`,
        color: `color-mix(in srgb, ${c} 72%, var(--text))`
    };
}

/* Icons mode: the actual tag glyph filled with the tag's color, stroked a
   slightly darker shade so the shape still reads against any row. */
export function tagIcon(tag: any, key: any) {
    const color = tagRgb(tag) || 'var(--text-dim)';
    return (
        <span key={key} title={tag.name} className="inline-flex flex-none">
            <svg viewBox="0 0 24 24" width={12} height={12} fill={color}
                stroke={`color-mix(in srgb, ${color} 75%, black)`}
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d={iconPath('tag')} />
            </svg>
        </span>
    );
}

// Shift extends a keyboard range from a fixed anchor, even as the moving
// end crosses it. Pointer modifiers continue to use the last clicked row.
export function channelSelection(
    selected: ReadonlySet<string>, id: string,
    event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; key?: string },
    anchor: { current: string | null }, visible: () => string[],
    from?: string, toggleSingle = false
) {
    if (event.ctrlKey || event.metaKey || event.key === ' ') {
        anchor.current = id;
        const next = new Set(selected);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
    }
    if (event.shiftKey) {
        const order = visible();
        const start = anchor.current && order.includes(anchor.current) ? anchor.current : from || id;
        anchor.current = event.key ? start : id;
        return new Set(rangeKeys(order, start, id));
    }
    anchor.current = id;
    return new Set(toggleSingle && selected.size === 1 && selected.has(id) ? [] : [id]);
}

// Halt interrupts a pending transition. Keep its lock independent so that
// whichever request finishes first cannot release the other one's lock.
export function useDashboardActions() {
    const busy = useRef(new Set<string>());
    const halting = useRef(new Set<string>());
    const connectors = useRef(new Map<string, Set<string>>());

    async function channels(action: LifecycleAction, ids: string[], run: () => Promise<void>) {
        if (!ids.length) return;
        if (ids.some(id => halting.current.has(id) || (action !== 'halt' && (busy.current.has(id) || connectors.current.has(id))))) {
            cornerToast('A selected channel is busy. Try again when its current action finishes.', 'warn');
            return;
        }
        const pending = action === 'halt' ? halting.current : busy.current;
        ids.forEach(id => pending.add(id));
        try { await run(); }
        finally { ids.forEach(id => pending.delete(id)); }
    }

    // Sibling connectors can run independently, even while a previous
    // command is waiting for the Dashboard to finish refreshing.
    async function connector(id: string, metaDataId: number | string, run: () => Promise<void>) {
        const key = String(metaDataId);
        const pending = connectors.current.get(id) ?? new Set<string>();
        if (busy.current.has(id) || halting.current.has(id) || pending.has(key)) {
            cornerToast('This channel or connector is busy. Try again when its current action finishes.', 'warn');
            return;
        }
        pending.add(key);
        connectors.current.set(id, pending);
        try { await run(); }
        finally {
            pending.delete(key);
            if (!pending.size) connectors.current.delete(id);
        }
    }

    return { channels, connector };
}
