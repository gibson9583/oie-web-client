import { describeTargets } from '../action-targets.js';
/*
 * Card view — a modern, card-based alternative to the classic Dashboard table.
 * Highlights aggregate statistics + channel state, groups by channel group / tag /
 * state, and shows each channel as a compact card with live stats and quick actions.
 *
 * Built to scale: the ungrouped card grid is VIRTUALIZED (only the cards in view are
 * rendered), so thousands of channels stay smooth. It reuses the real dashboard data
 * (api.status.list + statsOf), channel groups, and channel tags.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import api, { statePip, stateLabel } from '@oie/web-api';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { toast, confirmDialog, contextMenu } from '@oie/web-ui';
import { Icon } from '../bridges.jsx';
import { ViewTasks } from '../mount.jsx';
import { useDeployedStatuses, useChannelGroups, useChannelTags } from '../queries.js';
import { RailPane, TaskButton } from '../ui.jsx';
import * as router from '../../core/router.js';
import { getPref, setPrefs } from '../../core/prefs.js';
import { statsOf } from './dashboard.jsx';
import { runLifecycle } from './channel-lifecycle.js';
import { openClearStatisticsDialog } from '../clear-statistics.js';
import { usePaletteContext } from '../palette-context.js';
import { useListFocus, useListState } from '../list-state.js';
import { channelSelection } from './channel-display.jsx';
import { focusRow, menuKey, movementIndex, recoverKey, rowKeyAllowed, rowPoint } from '../../core/row-navigation.js';
import { platform } from '@oie/web-shell';

const CARD_MIN = 280;   // min card width (px) for the responsive grid
const EMPTY_LIST: any[] = [];  // stable fallback while queries load (memo-dep friendly)
const CARD_H = 128;     // fixed card height (px) — required for virtualization
const GAP = 12;
const SECTION_CAP = 60; // grouped view: max cards rendered per section before "show more"
                        // (grouped mode isn't virtualized, so this bounds the DOM on big servers)

const STATE_ORDER = ['STARTED', 'PAUSED', 'STOPPED'];   // undeployed channels are excluded
const STATE_META = {
    STARTED: { label: 'Started', pip: 'ok', color: 'var(--ok, #3ecf8e)' },
    PAUSED: { label: 'Paused', pip: 'warn', color: 'var(--warn)' },
    STOPPED: { label: 'Stopped', pip: 'err', color: 'var(--err)' },
    UNDEPLOYED: { label: 'Undeployed', pip: '', color: 'var(--text-faint)' }
};

function tagRgb(tag: any, alpha: any) {
    const c = tag && tag.backgroundColor;
    if (c && typeof c === 'object' && c.red !== undefined) {
        return alpha !== undefined ? `rgba(${c.red}, ${c.green}, ${c.blue}, ${alpha})` : `rgb(${c.red}, ${c.green}, ${c.blue})`;
    }
    return 'var(--bg2)';
}
const fmt = (n: any) => (Number(n) || 0).toLocaleString();

/* ---- summary stat card ---- */

function StatCard({ label, value, color, active, onClick, small }: any) {
    return (
        <button type="button" onClick={onClick} disabled={!onClick} aria-pressed={onClick ? active : undefined}
            className={`panel !mt-0 text-left px-3.5 py-2.5 flex flex-col gap-0.5 min-w-[108px] ${onClick ? 'cursor-pointer hover:border-accent' : 'cursor-default'} ${active ? 'border-accent bg-[var(--accent-glow)]' : ''}`}>
            <span className={`${small ? 'text-lg' : 'text-2xl'} font-semibold tabular-nums`} style={{ color: color || 'var(--text)' }}>{value}</span>
            <span className="text-[10px] uppercase tracking-wide text-text-faint">{label}</span>
        </button>
    );
}

/* ---- channel card ---- */

function ChannelCard({ status, tags, selected, onSelect, onOpen, onMenu, lifetime, rowProps }: any) {
    const s = statsOf(status, lifetime);
    // Manual double-click detection: a plain onClick + onDoubleClick pair races with
    // the selection re-render, so track the timestamp and open on a quick second click.
    const lastClick = useRef(0);
    const handleClick = (e: any) => {
        e.stopPropagation();   // let a click on empty space (below) clear the selection
        const now = Date.now();
        if (now - lastClick.current < 350) { lastClick.current = 0; onOpen(status); return; }
        lastClick.current = now;
        onSelect(status, e);
    };
    return (
        <div {...rowProps} role="row" aria-selected={selected} data-row-key={status.channelId}
            className={`panel !mt-0 flex flex-col justify-between overflow-hidden cursor-pointer select-none ${selected ? 'border-accent bg-[var(--accent-glow)]' : ''}`}
            style={{ ...rowProps.style, height: CARD_H }}
            title="Click to select (⌘/Ctrl for multiple) · double-click to open messages · right-click for actions"
            onClick={handleClick} onContextMenu={(e: any) => onMenu(status, e)}>
            <div role="gridcell" className="flex flex-col justify-between h-full">
                <div className="px-3 pt-2.5 flex items-start gap-2">
                    <span className={`pip ${statePip(status.state)} mt-1.5 flex-none`} />
                    <div className="min-w-0 flex-1">
                        <div className="font-medium truncate" title={status.name}>{status.name}</div>
                        <div className="text-[10px] text-text-faint">{stateLabel(status.state)}</div>
                    </div>
                    <button type="button" tabIndex={-1} className="icon-btn card-actions" aria-label="Card actions"
                        aria-haspopup="menu" onClick={event => {
                            event.stopPropagation();
                            onMenu(status, { ...rowPoint(event.currentTarget), preventDefault() {} });
                        }}>⋯</button>
                </div>
                <div className="px-3 h-[16px] overflow-hidden flex gap-1">
                    {tags.map((t: any, i: any) => <span key={i} className="tag !py-0 !text-[9px]" style={{ background: tagRgb(t, 0.26) }}>{t.name}</span>)}
                </div>
                <div className="grid grid-cols-4 border-t border-line divide-x divide-line text-center">
                    {[['Received', s.RECEIVED, ''], ['Sent', s.SENT, ''], ['Queued', s.QUEUED, s.QUEUED ? 'text-warn' : ''], ['Errored', s.ERROR, s.ERROR ? 'text-err' : '']].map(([label, val, cls]) => (
                        <div key={label} className="py-1.5">
                            <div className={`text-[11.5px] font-semibold tabular-nums ${cls}`}>{fmt(val)}</div>
                            <div className="text-[9px] text-text-faint uppercase tracking-wide">{label}</div>
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
}

/* One logical row per channel, wrapping into visual columns as space allows.
   The flat list virtualizes offscreen cards. Keep its active row mounted even
   after a manual scroll, so Tab and a keyboard move to End can always land. */
function CardGrid({ items, tagsFor, selectedSet, onSelect, onOpen, onMenu, onClear, lifetime, memory,
    section = '', label = 'Deployed channels', virtual = false }: any) {
    const ref = useRef<HTMLDivElement>(null);
    const [vp, setVp] = useState({ cols: 1, scrollTop: 0, height: 600 });
    const prefix = JSON.stringify(section) + ':';
    const initial = memory.initial?.id.startsWith(prefix) ? memory.initial : null;
    const [current, setCurrent] = useState<string | null>(() => initial?.id.slice(prefix.length) ?? null);
    const restore = useRef(!!initial?.keyboard);
    const pendingFocus = useRef(false);
    const ownsFocus = useRef(false);
    const previous = useRef<string[]>([]);
    const ids = items.map((item: any) => item.channelId) as string[];
    const active = recoverKey(ids, previous.current, current) ?? ids[0];

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const measure = () => setVp({
            cols: Math.max(1, Math.floor((el.clientWidth - (virtual ? 32 : 0) + GAP) / (CARD_MIN + GAP))),
            scrollTop: el.scrollTop, height: el.clientHeight
        });
        measure();
        if (virtual) el.addEventListener('scroll', measure, { passive: true });
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => { el.removeEventListener('scroll', measure); ro.disconnect(); };
    }, [virtual]);

    useLayoutEffect(() => {
        const grid = ref.current!;
        const moved = previous.current.indexOf(active) !== ids.indexOf(active);
        previous.current = ids;
        const focus = () => {
            if (!grid.isConnected) return;
            const target = document.activeElement;
            const returning = restore.current && (target === document.body || target?.matches('main'));
            restore.current = false;
            // On removal, CardsView first checks the other sections for
            // the same channel before using our local fallback.
            if (returning || pendingFocus.current || (ownsFocus.current && moved && grid.contains(target))) {
                pendingFocus.current = false;
                if ((grid.contains(target) || target === document.body || returning)
                    && !document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"]')) {
                    focusRow(grid.querySelector('[role="row"][tabindex="0"]'));
                }
            }
        };
        if (!grid.isConnected && restore.current) {
            const frame = requestAnimationFrame(focus);
            return () => cancelAnimationFrame(frame);
        }
        focus();
        return undefined;
    });

    const rowH = CARD_H + GAP;
    const totalRows = Math.ceil(items.length / vp.cols);
    const first = virtual ? Math.max(0, Math.floor(vp.scrollTop / rowH) - 2) * vp.cols : 0;
    const end = virtual ? Math.min(items.length, (Math.ceil((vp.scrollTop + vp.height) / rowH) + 2) * vp.cols) : items.length;
    const indices = Array.from({ length: Math.max(0, end - first) }, (_, i) => first + i);
    const activeIndex = ids.indexOf(active);
    if (activeIndex >= 0 && activeIndex < first) indices.unshift(activeIndex);
    else if (activeIndex >= end) indices.push(activeIndex);

    function onKey(event: React.KeyboardEvent<HTMLDivElement>, index: number) {
        if (!rowKeyAllowed(event.nativeEvent)) return;
        const row = event.currentTarget;
        if (event.target !== row) {
            if (event.key === 'Escape') { event.preventDefault(); focusRow(row); }
            return;
        }
        const item = items[index];
        if (menuKey(event.nativeEvent)) onMenu(item, { ...rowPoint(row), preventDefault() {} });
        else if (event.key === 'F2') row.querySelector<HTMLButtonElement>('button')?.focus();
        else if (event.key === 'Enter' && !event.shiftKey) onOpen(item);
        else if (event.key === ' ' && !event.shiftKey) onSelect(item, event, ids);
        else {
            let next = movementIndex(event.key, index, ids.length, row);
            if (next == null || (event.shiftKey && !['ArrowUp', 'ArrowDown'].includes(event.key))) return;
            if (event.key === 'PageUp' || event.key === 'PageDown') {
                next = Math.max(0, Math.min(ids.length - 1, index + (next - index) * vp.cols));
            }
            pendingFocus.current = true;
            setCurrent(ids[next]);
            if (next === index) { pendingFocus.current = false; focusRow(row); }
            if (event.shiftKey) onSelect(items[next], event, ids, item.channelId);
        }
        event.preventDefault();
    }

    return (
        <div ref={ref} className={virtual ? 'flex-1 overflow-auto px-4 pb-4' : ''} onClick={onClear}
            role="grid" aria-label={label} aria-rowcount={ids.length} aria-multiselectable="true"
            onBlur={event => {
                if (event.relatedTarget) ownsFocus.current = false;
                else queueMicrotask(() => { if (!ref.current?.contains(document.activeElement)) ownsFocus.current = false; });
            }}>
            <div role="presentation" style={{ display: 'grid', gap: GAP, gridAutoRows: CARD_H,
                height: totalRows * rowH, gridTemplateColumns: `repeat(${vp.cols}, minmax(0, 1fr))` }}>
                {indices.map(index => {
                    const st = items[index];
                    return <ChannelCard key={st.channelId} status={st} tags={tagsFor(st.channelId)} selected={selectedSet.has(st.channelId)}
                        onSelect={(status: any, event: any) => onSelect(status, event, ids)} onOpen={onOpen} onMenu={onMenu} lifetime={lifetime}
                        rowProps={{
                            'aria-rowindex': index + 1,
                            tabIndex: active === st.channelId ? 0 : -1,
                            style: { gridRow: Math.floor(index / vp.cols) + 1, gridColumn: index % vp.cols + 1 },
                            onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
                                ownsFocus.current = true;
                                setCurrent(st.channelId);
                                memory.remember(prefix + st.channelId, event.target.matches(':focus-visible'));
                            },
                            onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => onKey(event, index)
                        }} />;
                })}
            </div>
        </div>
    );
}

/* ---- view ---- */

function CardsView({ onToggleView, control }: any) {
    const [live, setLive] = useState(true);
    // Server state via TanStack Query — deployed statuses poll on the dashboard
    // interval (paused when `live` is off); groups/tags load once. `statuses`
    // stays null until the first load so the loading state still renders.
    const statusesQuery = useDeployedStatuses(live);
    const statuses = statusesQuery.data ?? null;
    const groups = useChannelGroups().data ?? EMPTY_LIST;
    const tags = useChannelTags().data ?? EMPTY_LIST;
    const refresh = () => statusesQuery.refetch();
    const [query, setQuery] = useListState('dashboard-cards:filter', () => '');
    const [groupBy, setGroupByState] = useState(() => {
        const g = getPref('cardsGroupBy');
        return ['none', 'group', 'tag', 'state'].includes(g) ? g : 'none';
    });
    const setGroupBy = (g: any) => { setGroupByState(g); setPrefs({ cardsGroupBy: g }); };
    const [stateFilter, setStateFilter] = useListState<string | null>('dashboard-cards:state', () => null);
    const memory = useListFocus('dashboard-cards');
    const anchor = useRef<string | null>(null);
    const results = useRef<HTMLDivElement>(null);
    const lastControl = useRef<{ element: HTMLElement; grid: HTMLElement | null; channelId?: string } | null>(null);
    useLayoutEffect(() => {
        // The whole section (or its Show more button) can disappear.
        const previous = lastControl.current;
        const root = results.current;
        if (!previous || previous.element.isConnected || !root || document.activeElement !== document.body) return;
        lastControl.current = null;
        if (document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"]')) return;
        const same = previous.channelId && root.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(previous.channelId)}"]`);
        // A card can move into a collapsed section or past its display
        // limit. Keep Enter on the disclosure for that channel's section.
        const section = !same && previous.channelId && sections?.find(group =>
            group.members.some((item: { channelId?: string }) => item.channelId === previous.channelId));
        const disclosure = section && root.querySelector<HTMLElement>(`[data-card-section="${CSS.escape(section.key)}"]`);
        const neighbor = previous.grid?.isConnected && previous.grid.querySelector<HTMLElement>('[role="row"][tabindex="0"]');
        focusRow(same || disclosure || neighbor || root.querySelector<HTMLElement>('[tabindex="0"],button:enabled:not([tabindex="-1"])'));
    });
    const [collapsed, setCollapsed] = useListState('dashboard-cards:collapsed', () => new Set());
    const [sectionLimits, setSectionLimits] = useListState('dashboard-cards:limits', () => ({} as any));   // grouped view: sectionKey → cards shown
    const [rememberedSelected, setSelected] = useState(() => new Set<string>());   // selected channelIds (multi-select)
    // Current (since deploy/reset) vs. Lifetime statistics — mirrors the classic
    // dashboard's toggle; remembered like the group-by choice.
    const [lifetime, setLifetimeState] = useState(() => getPref('cardsLifetime') === true);
    const setLifetime = (v: any) => { setLifetimeState(v); setPrefs({ cardsLifetime: v }); };

    // channelId -> tags
    const tagsByChannel = useMemo(() => {
        const map = new Map();
        for (const tag of tags) {
            for (const id of api.asList(tag.channelIds, 'string').map(String)) {
                if (!map.has(id)) map.set(id, []);
                map.get(id).push(tag);
            }
        }
        return map;
    }, [tags]);
    const tagsFor = (id: any) => tagsByChannel.get(id) || [];

    const all = useMemo(() => statuses || [], [statuses]);
    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        return all.filter((s): s is typeof s & { channelId: string } => {
            if (!s.channelId) return false;
            if (stateFilter && s.state !== stateFilter) return false;
            if (!q) return true;
            if (String(s.name || '').toLowerCase().includes(q)) return true;
            return tagsFor(s.channelId).some((t: any) => String(t.name || '').toLowerCase().includes(q));
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [all, query, stateFilter, tagsByChannel]);

    // aggregates (across ALL, not filtered — the summary reflects the whole engine)
    const agg = useMemo(() => {
        const states: any = {}; const totals = { RECEIVED: 0, SENT: 0, QUEUED: 0, ERROR: 0 };
        let withErrors = 0;
        for (const s of all) {
            states[s.state!] = (states[s.state!] || 0) + 1;
            const st = statsOf(s, lifetime);
            totals.RECEIVED += st.RECEIVED; totals.SENT += st.SENT; totals.QUEUED += st.QUEUED; totals.ERROR += st.ERROR;
            if (st.ERROR > 0) withErrors += 1;
        }
        return { states, totals, withErrors };
    }, [all, lifetime]);

    /* ---- grouping ---- */
    const sections = useMemo(() => {
        if (groupBy === 'none') return null;
        const byId = new Map(filtered.map((s: any) => [s.channelId, s]));
        const out: any[] = [];
        if (groupBy === 'group') {
            const used = new Set();
            for (const g of groups) {
                const members = api.asList(g.channels, 'channel').map((c: any) => byId.get(c.id)).filter(Boolean);
                members.forEach((m: any) => used.add(m.channelId));
                if (members.length) out.push({ key: g.id, label: g.name, members });
            }
            const rest = filtered.filter((s: any) => !used.has(s.channelId));
            if (rest.length) out.unshift({ key: '__default__', label: 'Default Group', members: rest });
        } else if (groupBy === 'tag') {
            const seen = new Set();
            for (const tag of tags) {
                const members = filtered.filter((s: any) => tagsFor(s.channelId).some((t: any) => t.name === tag.name));
                members.forEach((m: any) => seen.add(m.channelId));
                if (members.length) out.push({ key: `tag:${tag.name}`, label: tag.name, members });
            }
            const untagged = filtered.filter((s: any) => !seen.has(s.channelId));
            if (untagged.length) out.push({ key: '__untagged__', label: 'Untagged', members: untagged });
        } else if (groupBy === 'state') {
            const order = [...STATE_ORDER, ...Object.keys(agg.states).filter((s: any) => !STATE_ORDER.includes(s))];
            for (const state of order) {
                const members = filtered.filter((s: any) => s.state === state);
                if (members.length) out.push({ key: `state:${state}`, label: stateLabel(state), members });
            }
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupBy, filtered, groups, tags, tagsByChannel]);

    // Prune implicit selections when a section closes or its display limit
    // hides a card. A tagged channel can still be shown in another section.
    const displayed = useMemo(() => {
        if (!sections) return filtered;
        const visible = new Set<string>();
        for (const section of sections) {
            if (collapsed.has(section.key)) continue;
            for (const member of section.members.slice(0, sectionLimits[section.key] || SECTION_CAP)) {
                visible.add(member.channelId);
            }
        }
        return filtered.filter(status => visible.has(status.channelId));
    }, [sections, collapsed, sectionLimits, filtered]);
    const displayedStatuses = useRef(displayed);
    useLayoutEffect(() => {
        displayedStatuses.current = displayed;
        return () => { displayedStatuses.current = []; };
    }, [displayed]);
    const sel = displayed.filter(s => rememberedSelected.has(s.channelId));
    const selected = new Set(sel.map(s => s.channelId));
    const currentSelection = useRef(selected);
    useLayoutEffect(() => { currentSelection.current = selected; });
    useEffect(() => {
        const visibleIds = new Set(displayed.map(s => s.channelId));
        if (anchor.current && !visibleIds.has(anchor.current)) anchor.current = null;
        setSelected(prev => {
            const next = new Set([...prev].filter(id => visibleIds.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [displayed]);

    function currentTargets(ids: ReadonlySet<string>) {
        return displayedStatuses.current.filter(status => ids.has(status.channelId));
    }

    /* ---- selection + actions ---- */
    const selectCard = (status: any, e: React.MouseEvent | React.KeyboardEvent, ids: string[], from?: string) => {
        // Cards historically treat Shift+click as a plain click. Only the
        // keyboard extends a range here. Ctrl/Cmd+click still toggles one.
        const intent = 'key' in e ? e : { ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: false };
        setSelected(channelSelection(selected, status.channelId, intent, anchor, () => ids, from, true));
    };
    const clearSelection = () => { anchor.current = null; setSelected(new Set()); };
    const openMessages = (status: any) => {
        if (!platform.checkTask('dashboard', 'doShowMessages') || !platform.checkTask('view', 'doShowMessages')) return;
        if (status && currentTargets(new Set([status.channelId])).length) router.navigate(`/messages/${status.channelId}`);
    };

    async function bulkControl(kind: any, targets: any) {
        const ids = new Set<string>(targets.map((s: any) => s.channelId));
        const eligible = () => currentTargets(ids).filter(s => {
            if (!currentSelection.current.has(s.channelId)) return false;
            const state = String(s.state).toUpperCase();
            if (kind === 'start') return state === 'STOPPED' || state === 'PAUSED';
            if (kind === 'stop') return state === 'STARTED' || state === 'PAUSED';
            if (kind === 'pause') return state === 'STARTED';
            if (kind === 'halt') return !['STARTED', 'PAUSED', 'STOPPED', 'UNDEPLOYED'].includes(state);
            return state !== 'UNDEPLOYED';
        });
        const current = eligible();
        if (!current.length) return;
        await control(kind, current.map(s => s.channelId), async () => {
            if (kind === 'halt') {
                if (!await confirmDialog('Halt channels', `Halting forcibly kills processing threads. Halt ${describeTargets('channel', current)}?`, { danger: true, okLabel: 'Halt' })) return;
                if (!platform.checkTask('dashboard', 'doHalt')) return;
            }
            try {
                if (await runLifecycle(kind, eligible().map(s => s.channelId))) await refresh();
            } catch (e: any) { toast(e && e.message ? e.message : 'Action failed', 'error'); await refresh(); }
        });
    }

    // Right-click a card → the same gated actions as the Dashboard Tasks rail.
    // If the card isn't part of the current selection, right-clicking selects just it.
    const openMenu = (status: any, e: any) => {
        e.preventDefault();
        const alreadySelected = selected.has(status.channelId);
        const targets = alreadySelected ? sel : [status];
        const ids = new Set(targets.map(s => s.channelId));
        if (!alreadySelected) {
            anchor.current = status.channelId;
            setSelected(ids);
        }
        const clearStats = () => openClearStatisticsDialog(currentTargets(ids), refresh);
        const has = (pred: any) => targets.some((s: any) => pred(s.state));
        const items: any[] = [
            { header: true, label: targets.length > 1 ? `${targets.length} channels selected` : status.name },
            { label: 'View Messages', icon: 'messages', task: 'doShowMessages', onClick: () => openMessages(currentTargets(ids)[0]) },
            { label: 'Clear Statistics', icon: 'clear', hidden: lifetime, task: 'doClearStats', onClick: clearStats },
            '-'
        ];
        if (has((st: any) => st === 'STOPPED' || st === 'PAUSED')) items.push({ label: 'Start', icon: 'play', task: 'doStart', onClick: () => bulkControl('start', targets.filter((s: any) => ['STOPPED', 'PAUSED'].includes(s.state))) });
        if (has((st: any) => st === 'STARTED')) items.push({ label: 'Pause', icon: 'pause', task: 'doPause', onClick: () => bulkControl('pause', targets.filter((s: any) => s.state === 'STARTED')) });
        if (has((st: any) => st === 'STARTED' || st === 'PAUSED')) items.push({ label: 'Stop', icon: 'stop', danger: true, task: 'doStop', onClick: () => bulkControl('stop', targets.filter((s: any) => ['STARTED', 'PAUSED'].includes(s.state))) });
        if (targets.length === 1 && !['STARTED', 'STOPPED', 'PAUSED', 'UNDEPLOYED'].includes(targets[0].state)) items.push({ label: 'Halt', icon: 'halt', danger: true, task: 'doHalt', onClick: () => bulkControl('halt', targets) });
        if (has((st: any) => st !== 'UNDEPLOYED')) items.push({ label: 'Undeploy Channel', icon: 'undeploy', task: 'doUndeployChannel', onClick: () => bulkControl('undeploy', targets.filter((s: any) => s.state !== 'UNDEPLOYED')) });
        contextMenu(e.clientX, e.clientY, items as any, 'dashboard');
    };

    const toggleState = (s: any) => setStateFilter((cur: any) => (cur === s ? null : s));

    // Selection-gated tasks, mirroring the classic Dashboard Tasks pane.
    usePaletteContext({
        kind: 'channel', surface: 'dashboard',
        channelIds: sel.flatMap(channel => channel.channelId ? [channel.channelId] : []),
        channels: sel.map(channel => ({ id: channel.channelId, name: channel.name, state: channel.state }))
    });
    const hasSel = sel.length > 0;
    const anySel = (pred: any) => sel.some((s: any) => pred(s.state));
    const showStart = anySel((st: any) => st === 'STOPPED' || st === 'PAUSED');
    const showPause = anySel((st: any) => st === 'STARTED');
    const showStop = anySel((st: any) => st === 'STARTED' || st === 'PAUSED');
    const showHalt = sel.length === 1 && !['STARTED', 'STOPPED', 'PAUSED', 'UNDEPLOYED'].includes(sel[0].state!);
    const showUndeploy = anySel((st: any) => st !== 'UNDEPLOYED');

    return (
        <div className="view">
            <ViewTasks>
                <RailPane title="Dashboard Tasks" paneKey="tasks:Dashboard Tasks" group="dashboard">
                    <div className="taskbar" data-pane-title="Dashboard Tasks">
                        {onToggleView && <TaskButton label="Table view" icon="menu" onClick={onToggleView} />}
                        <TaskButton label="Refresh" icon="refresh" task="doRefreshStatuses" onClick={refresh} />
                        {hasSel && <TaskButton label={sel.length > 1 ? `View Messages (${sel.length})` : 'View Messages'} icon="messages" task="doShowMessages" onClick={() => openMessages(sel[0])} />}
                        {hasSel && !lifetime && <TaskButton label="Clear Statistics" icon="clear" task="doClearStats" onClick={() => openClearStatisticsDialog(currentTargets(selected), refresh)} />}
                        {showStart && <TaskButton label="Start" icon="play" task="doStart" onClick={() => bulkControl('start', sel.filter((s: any) => ['STOPPED', 'PAUSED'].includes(s.state)))} />}
                        {showPause && <TaskButton label="Pause" icon="pause" task="doPause" onClick={() => bulkControl('pause', sel.filter((s: any) => s.state === 'STARTED'))} />}
                        {showStop && <TaskButton label="Stop" icon="stop" danger task="doStop" onClick={() => bulkControl('stop', sel.filter((s: any) => ['STARTED', 'PAUSED'].includes(s.state)))} />}
                        {showHalt && <TaskButton label="Halt" icon="halt" danger task="doHalt" onClick={() => bulkControl('halt', sel)} />}
                        {showUndeploy && <TaskButton label="Undeploy Channel" icon="undeploy" task="doUndeployChannel" onClick={() => bulkControl('undeploy', sel.filter((s: any) => s.state !== 'UNDEPLOYED'))} />}
                    </div>
                </RailPane>
            </ViewTasks>
            {/* Summary. No divider rule: these are cards on the dotted ground, and a
                full-bleed border-b drew a hairline straight across it. */}
            <div className="flex flex-wrap gap-2.5 px-[13px] pt-3 pb-2">
                <StatCard label="Channels" value={fmt(all.length)} />
                {STATE_ORDER.map((s: any) => ((agg.states as any)[s] ? (
                    <StatCard key={s} label={(STATE_META as any)[s].label} value={fmt((agg.states as any)[s])} color={(STATE_META as any)[s].color}
                        active={stateFilter === s} onClick={() => toggleState(s)} small />
                ) : null))}
                <div className="flex-1 min-w-[7px]" />
                <StatCard label="Received" value={fmt(agg.totals.RECEIVED)} small />
                <StatCard label="Sent" value={fmt(agg.totals.SENT)} small />
                <StatCard label="Queued" value={fmt(agg.totals.QUEUED)} color={agg.totals.QUEUED ? 'var(--warn)' : undefined} small />
                <StatCard label="Errored" value={fmt(agg.totals.ERROR)} color={agg.totals.ERROR ? 'var(--err)' : undefined} small />
            </div>

            {/* Controls — two groups: filters (left) and display controls (right).
                They sit on one line (spread apart) when there's room; when the row is
                too narrow the display cluster drops to a left-aligned second line. */}
            <div data-region="filter" className="panel flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3.5 py-2.5 mx-[13px] mb-3 overflow-visible">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <div className="relative">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-text-faint"><Icon name="search" size={14} /></span>
                        <input type="text" aria-label="Filter channels and tags" className="w-[198px] max-w-full !pl-7" placeholder="Filter channels & tags…" value={query} onChange={(e: any) => setQuery(e.target.value)} />
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-text-dim whitespace-nowrap">Group by
                        <select value={groupBy} onChange={(e: any) => setGroupBy(e.target.value)}>
                            <option value="none">None</option>
                            <option value="group">Channel group</option>
                            <option value="tag">Tag</option>
                            <option value="state">State</option>
                        </select>
                    </label>
                    {stateFilter && <button className="btn btn-sm btn-ghost" onClick={() => setStateFilter(null)}><Icon name="x" size={12} />{(STATE_META as any)[stateFilter] ? (STATE_META as any)[stateFilter].label : stateFilter}</button>}
                </div>
                <div className="flex items-center gap-2">
                    {/* Current vs. Lifetime statistics */}
                    {/* Radix RadioGroup, same as the dashboard's SegPill. */}
                    <RadioGroup.Root value={lifetime ? 'lifetime' : 'current'}
                        aria-label="Statistics range" orientation="horizontal"
                        onValueChange={(v: any) => { if (v) setLifetime(v === 'lifetime'); }}
                        className="segpill flex-none">
                        {[['Current', 'current'], ['Lifetime', 'lifetime']].map(([label, val]) => (
                            <RadioGroup.Item key={val} value={val}
                                className={(lifetime ? 'lifetime' : 'current') === val ? 'on' : ''}>
                                {label}
                            </RadioGroup.Item>
                        ))}
                    </RadioGroup.Root>
                    <button className={`btn btn-ghost btn-sm ${live ? 'text-accent' : ''}`} onClick={() => setLive((v: any) => !v)} title="Toggle auto-refresh" aria-pressed={live}>
                        <span className={`pip ${live ? 'ok' : ''} mr-1`} />{live ? 'Live' : 'Paused'}
                    </button>
                    <span className="text-[11px] text-text-faint whitespace-nowrap">{filtered.length} of {all.length}</span>
                </div>
            </div>

            <span className="sr-only" role="status">{selected.size} selected</span>
            <div data-region="results" className="flex flex-col flex-1 min-h-0" ref={results}
                onFocus={event => {
                    const element = event.target;
                    lastControl.current = {
                        element, grid: element.closest<HTMLElement>('[role="grid"]'),
                        channelId: element.closest<HTMLElement>('[data-row-key]')?.dataset.rowKey
                    };
                }}
                onBlur={event => {
                    if (event.relatedTarget) lastControl.current = null;
                    else queueMicrotask(() => { if (!results.current?.contains(document.activeElement)) lastControl.current = null; });
                }}>
                {statuses === null ? (
                    <div className="view-body" tabIndex={0} role="status"><div className="dt-empty">Loading channels…</div></div>
                ) : filtered.length === 0 ? (
                    <div className="view-body" tabIndex={0} role="status"><div className="dt-empty"><div className="empty-icon"><Icon name="dashboard" size={30} /></div>No channels match.</div></div>
                ) : sections ? (
                    <div className="view-body" onClick={clearSelection}>
                        {sections.map((sec: any) => {
                            const open = !collapsed.has(sec.key);
                            // Grouped mode isn't virtualized, so cap how many cards a section
                            // renders (bounds the DOM on big servers); "show more" reveals more.
                            const limit = sectionLimits[sec.key] || SECTION_CAP;
                            const shown = sec.members.slice(0, limit);
                            const more = sec.members.length - shown.length;
                            return (
                                <div key={sec.key} className="mb-4">
                                    <button type="button" data-card-section={sec.key} aria-expanded={open} className="flex items-center gap-2 w-full py-1.5 border-b border-line mb-2 cursor-pointer hover:text-accent select-none"
                                        onClick={(e: any) => { e.stopPropagation(); setCollapsed((c: any) => { const n = new Set(c); if (n.has(sec.key)) n.delete(sec.key); else n.add(sec.key); return n; }); }}>
                                        <Icon name={open ? 'chevD' : 'chevR'} size={14} />
                                        <span className="font-semibold">{sec.label}</span>
                                        <span className="text-text-faint text-[11px]">{sec.members.length}</span>
                                    </button>
                                    {open && (
                                        <>
                                            <CardGrid items={shown} section={[groupBy, sec.key]} label={sec.label} tagsFor={tagsFor} selectedSet={selected}
                                                onSelect={selectCard} onOpen={openMessages} onMenu={openMenu} lifetime={lifetime} memory={memory} />
                                            {more > 0 && (
                                                <button type="button" className="btn btn-sm btn-ghost mt-2"
                                                    onClick={(e: any) => { e.stopPropagation(); setSectionLimits((l: any) => ({ ...l, [sec.key]: (l[sec.key] || SECTION_CAP) + SECTION_CAP })); }}>
                                                    Show {Math.min(more, SECTION_CAP)} more ({more} hidden)
                                                </button>
                                            )}
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <CardGrid virtual memory={memory} items={filtered} tagsFor={tagsFor} selectedSet={selected} onSelect={selectCard} onClear={clearSelection} onOpen={openMessages} onMenu={openMenu} lifetime={lifetime} />
                )}
            </div>
        </div>
    );
}

/* No standalone registration: the card view is one of the Dashboard's two looks,
   mounted by DashboardHost (dashboard.jsx) under the single "Dashboard" nav item. */
export { CardsView };
