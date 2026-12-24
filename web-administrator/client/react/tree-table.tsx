/*
 * Pure-JSX hierarchical tree-table. Replaces the hand-built imperative table.dt
 * tree-grids (Dashboard / Channels / Code Templates / alert channels) with a
 * declarative React component: parent/child rows with expand/collapse twisties,
 * single-row selection, per-row + empty-space context menus, and a reusable
 * column manager (resizable / hideable / reorderable / persisted) reusing
 * core/columns.js createColumnManager for state — only the DOM rendering and the
 * resize/reorder/menu interactions are reimplemented in JSX (no ref-mounting).
 *
 * Props:
 *   columns      [{ key, label, align?, tree?, render(node) }] — `tree` column
 *                gets the depth indent + twisty; render() returns cell content.
 *   data         root nodes; children via getChildren(node).
 *   getChildren  (node) => array | undefined/null (leaf).
 *   rowKey       (node) => stable string key.
 *   rowClassName (node, depth) => extra <tr> classes (optional).
 *   selectedKey  currently-selected rowKey (or null).
 *   rangeId      maps range-eligible rows to their selection ID, others to null.
 *   rowActions   false if a cell already provides a row action button.
 *   onSelect / onActivate / onRowContextMenu(node, e) / onEmptyContextMenu(e)
 *   rowDraggable (node) => bool; onRowDrop(draggedKey, node) — row reorder.
 *   onRowDragStart(node, e) / onRowDragEnd(node) — replace the reorder payload
 *                for rows dragged elsewhere (e.g. message-tree accessors).
 *   columnManager Optional shared layout when the parent needs column visibility.
 *   onColumnVisibilityChange Called after a column toggle or layout reset.
 *   columnsKey   localStorage key when the table creates its own column manager.
 *   columnWidths { key: px } default widths.
 *   defaultHidden [key] hidden by default.
 *   pinnedKeys   [key] that can never be hidden/reordered (the tree column).
 *   emptyText    content for the table's status region when data is empty.
 *   scrollKey    optional; remembers the scroll position under this key for the
 *                browser session and restores it when the table mounts again.
 *   scrollReady  defaults true; set false while rows are loading placeholders.
 *   matches      optional (node) => bool filter; non-matching leaves are dropped,
 *                parents kept if they or a descendant match.
 */

import { useLayoutEffect, useReducer, useRef } from 'react';
import { createColumnManager, contextMenu } from '@oie/web-ui';
import { Icon } from './bridges.jsx';
import { columnActions } from '../core/columns.js';
import { focusRow, menuKey, movementIndex, recoverKey, rowKeyAllowed, rowPoint } from '../core/row-navigation.js';
import { scrollMemory as savedScroll, useListFocus, useListState } from './list-state.js';

export function TreeTable({
    columns, data, getChildren, rowKey, rowClassName,
    selectedKey, selectedKeys, onSelect, onActivate, onRowContextMenu, onEmptyContextMenu, rangeId,
    rowActions = !!onRowContextMenu,
    rowDraggable, onRowDrop, onRowDragStart, onRowDragEnd,
    columnManager, onColumnVisibilityChange,
    columnsKey, columnWidths = {}, defaultHidden = [], pinnedKeys = [],
    emptyText = 'No items', matches, collapsedKeys, onToggleCollapse,
    // Controlled sort (opt-in): pass `sort={{key,dir}}` + `onSort(key)` to let the
    // parent own sorting (it pre-sorts `data`, e.g. the dashboard keeping display and
    // shift-select order in sync). Omit both for TreeTable's built-in header sort.
    sort: controlledSort, onSort,
    // When true (default) every expandable row gets the bold/tinted `group-row`
    // style. Trees with multiple expandable levels (e.g. the dashboard, where
    // channels are also expandable) set this false and class only true group
    // rows via rowClassName.
    autoGroupRow = true,
    scrollKey, scrollReady = true
}: any) {
    const [, force] = useReducer((x: any) => x + 1, 0);
    const mgrRef = useRef<any>(null);
    if (!columnManager && !mgrRef.current) mgrRef.current = createColumnManager(columnsKey, columnWidths, defaultHidden);
    const mgr = columnManager ?? mgrRef.current;
    // Manual double-click: selecting a row re-renders and replaces its cell
    // content, which breaks the native `dblclick` (its two clicks land on
    // different nodes). Detect it on the row's onClick — bound to the stable
    // <tr> — so activating a not-yet-selected row works on the first
    // double-click, anywhere on the row (the twisty stops propagation, so it's
    // excluded).
    const lastActivateRef = useRef({ key: null, t: 0 });
    // Collapse is controlled when onToggleCollapse is supplied (lets a view expand
    // a node programmatically); otherwise internal (default expanded).
    const internalCollapsed = useRef(new Set());
    const collapsed = collapsedKeys || internalCollapsed.current;
    const colRefs = useRef<any>({});               // key -> <col> element (for live resize)

    const childrenOf = (node: any) => (getChildren ? getChildren(node) : node.children) || [];
    const hasKids = (node: any) => childrenOf(node).length > 0;

    // A node is kept under a filter if it matches or any descendant matches.
    const keep = (node: any) => {
        if (!matches) return true;
        if (matches(node)) return true;
        return childrenOf(node).some(keep);
    };

    // Opt-in sort: clicking a header whose column has sortValue() sorts siblings
    // at every level (nulls last). Default (sort.key null) keeps the data order.
    const controlled = typeof onSort === 'function';
    const [internalSort, setInternalSort] = useListState<{ key: string | null; dir: number }>(
        scrollKey && !controlled ? scrollKey + ':sort' : undefined, () => ({ key: null, dir: 1 }));
    const sort = controlled ? (controlledSort || { key: null, dir: 1 }) : internalSort;
    const sortBy = (key: string) => {
        if (controlled) onSort(key);
        else setInternalSort(s => ({ key, dir: s.key === key ? -s.dir : 1 }));
    };
    const sortCol = sort.key ? columns.find((c: any) => c.key === sort.key && c.sortValue) : null;
    const sortNodes = (nodes: any) => {
        if (controlled || !sortCol) return nodes;   // parent pre-sorts in controlled mode
        return [...nodes].sort((a: any, b: any) => {
            const av = sortCol.sortValue(a), bv = sortCol.sortValue(b);
            if (av == null && bv == null) return 0;
            if (av == null) return 1;
            if (bv == null) return -1;
            return (av < bv ? -1 : av > bv ? 1 : 0) * sort.dir;
        });
    };

    // Flatten visible rows (respecting collapse + filter) into {node, depth, expandable}.
    const rows: any[] = [];
    const walk = (nodes: any, depth: number, parent: string | null = null) => {
        for (const node of sortNodes(nodes)) {
            if (!keep(node)) continue;
            const key = rowKey(node);
            const expandable = hasKids(node);
            rows.push({ node, key, depth, expandable, parent });
            if (expandable && !collapsed.has(key)) {
                // Under a filter, show only matching descendants (parent already kept).
                const kids = matches ? childrenOf(node).filter(keep) : childrenOf(node);
                walk(kids, depth + 1, key);
            }
        }
    };
    walk(data || [], 0);

    const visibleCols = mgr.order(columns.map((c: any) => c.key))
        .map((k: any) => columns.find((c: any) => c.key === k))
        .filter((c: any) => c && !mgr.isHidden(c.key));
    const lastKey = visibleCols.length ? visibleCols[visibleCols.length - 1].key : null;

    // Floor the table to the sum of its column widths so a narrow viewport scrolls
    // the .dt-wrap horizontally instead of crushing every column to unreadable
    // truncation (mirrors core/columns.js syncMinWidth for the imperative tables).
    // The auto-width last column defaults to an 80px floor.
    const minTableWidth = visibleCols.reduce(
        (sum: any, c: any) => sum + (c.key === lastKey ? (c.lastColumnMinWidth ?? 80) : mgr.width(c.key)), 0);

    const toggle = (key: any) => {
        if (onToggleCollapse) { onToggleCollapse(key); return; }
        const s = internalCollapsed.current; if (s.has(key)) s.delete(key); else s.add(key); force();
    };

    /* Keep the roving tab stop in the DOM. Moving it must not re-render
       thousands of cells, trigger task changes or notify dashboard plugins. */
    const bodyRef = useRef<HTMLTableSectionElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const { initial, remember } = useListFocus(scrollKey);
    const active = useRef<string | null>(initial?.id ?? null);
    const restoring = useRef(initial?.keyboard);
    const tabStop = useRef<HTMLElement | null>(null);
    const previous = useRef<{ keys: string[]; parents: Map<string, string> }>({ keys: [], parents: new Map() });
    const ownsFocus = useRef(false);
    const selectable = !!(onSelect || selectedKeys || selectedKey != null);
    const visibleNodes = () => rows.map(row => row.node);
    const selected = (key: string) => selectedKeys ? selectedKeys.has(key) : selectedKey === key;
    const controlSelector = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled)';

    function setStop(row: HTMLElement | null) {
        if (tabStop.current && tabStop.current !== row) tabStop.current.tabIndex = -1;
        tabStop.current = row;
        if (row) row.tabIndex = 0;
    }

    function enterRow(row: HTMLTableRowElement, key: string, target: HTMLElement) {
        ownsFocus.current = true;
        restoring.current = false;
        active.current = key;
        remember(key, target.matches(':focus-visible'));
        setStop(row);
        for (const control of row.querySelectorAll<HTMLElement>(controlSelector)) {
            control.tabIndex = target === row ? -1 : 0;
        }
    }

    function invokeMenu(target: HTMLElement, show: (event: any) => void) {
        show({ ...rowPoint(target), target, currentTarget: target, preventDefault() {}, stopPropagation() {} });
    }

    const onBodyKeyDown = (e: React.KeyboardEvent<HTMLTableSectionElement>) => {
        if (e.defaultPrevented || !rowKeyAllowed(e.nativeEvent)) return;
        const tr = (e.target as Element).closest('tr');
        if (!tr || tr.parentElement !== bodyRef.current) return;
        // Native controls own editing, activation and arrow keys.
        if (e.target !== tr) {
            if (e.key === 'Escape' && !e.shiftKey) {
                e.preventDefault();
                focusRow(tr);
            }
            return;
        }
        const idx = tr.sectionRowIndex;
        const row = rows[idx];
        if (!row) return;
        const expanded = row.expandable && !collapsed.has(row.key);
        const focusIndex = (i: number) => focusRow(bodyRef.current?.rows[i] ?? null);
        const next = movementIndex(e.key, idx, rows.length, tr);
        if (menuKey(e.nativeEvent) && onRowContextMenu) {
            invokeMenu(tr, event => onRowContextMenu(row.node, event));
        } else if (next != null) {
            if (e.shiftKey) {
                if (!rangeId || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
                const step = e.key === 'ArrowDown' ? 1 : -1;
                let i = idx + step;
                while (rows[i] && !rangeId(rows[i].node)) i += step;
                if (rows[i]) {
                    focusIndex(i);
                    onSelect(rows[i].node, e, visibleNodes, rangeId(row.node));
                }
            } else focusIndex(next);
        } else if (e.shiftKey) return;
        else switch (e.key) {
            case 'ArrowRight':
                if (row.expandable && !expanded) toggle(row.key);
                else if (expanded && rows[idx + 1]?.parent === row.key) focusIndex(idx + 1);
                else return;
                break;
            case 'ArrowLeft':
                if (expanded) toggle(row.key);
                else if (row.parent != null) focusIndex(rows.findIndex(r => r.key === row.parent));
                else return;
                break;
            case 'F2': {
                const first = Array.from(tr.querySelectorAll<HTMLElement>(controlSelector)).find(el => el.getClientRects().length);
                if (!first) return;
                first.focus();
                break;
            }
            case ' ':
            case 'Enter':
                if (e.key === 'Enter' && onActivate) onActivate(row.node, e);
                else if (onSelect) onSelect(row.node, e, visibleNodes);
                else return;
                break;
            default: return;
        }
        e.preventDefault();
    };

    /* ---- column menu (right-click header): show/hide + Restore Default ---- */
    const headerRestore = useRef<string | null>(null);
    const visibilityChanged = () => {
        // A hide or move can detach the header that opened the menu.
        const opener = document.activeElement?.closest('th');
        if (opener && wrapRef.current?.contains(opener)) {
            const order = visibleCols.map((column: any) => column.key);
            headerRestore.current = recoverKey(order.filter((key: string) => !mgr.isHidden(key)), order, order[opener.cellIndex]);
        }
        force();
        onColumnVisibilityChange?.();
    };
    const headerMenu = (e: any, key: string) => {
        e.preventDefault();
        e.stopPropagation();
        const toggleable = columns.filter((c: any) => !pinnedKeys.includes(c.key));
        const visibleCount = columns.filter((c: any) => !mgr.isHidden(c.key)).length;
        const items = toggleable.map((c: any) => {
            const shown = !mgr.isHidden(c.key);
            return {
                label: `${shown ? '✓  ' : '     '}${c.label || c.key}`,
                onClick: () => { if (shown && visibleCount <= 1) return; mgr.setHidden(c.key, shown); visibilityChanged(); }
            };
        });
        items.push('-', { label: 'Restore Default', onClick: () => { mgr.reset(); visibilityChanged(); } });
        items.unshift(...columnActions(mgr, visibleCols.map((col: any) => col.key), key, pinnedKeys, visibilityChanged));
        contextMenu(e.clientX, e.clientY, items);
    };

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
            force();
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
    };

    /* ---- drag-to-reorder columns ---- */
    const onColDrop = (fromKey: any, toKey: any) => {
        if (!fromKey || fromKey === toKey || pinnedKeys.includes(fromKey)) return;
        const next = visibleCols.map((c: any) => c.key).filter((k: any) => k !== fromKey);
        next.splice(next.indexOf(toKey), 0, fromKey);
        mgr.setOrder(next);
        force();
    };

    /* ---- remembered scroll position (scrollKey) ----
       Restore once data is ready, there are rows, and the wrapper has a height.
       Views that render placeholder rows while loading must pass scrollReady.
       Saving waits for that restore so the initial 0 offset never overwrites
       the remembered one. */
    const scrollRestored = useRef(!scrollKey);
    useLayoutEffect(() => {
        const el = wrapRef.current;
        if (scrollRestored.current || !scrollReady || !rows.length || !el) return undefined;
        const restore = () => {
            const pos = savedScroll.get(scrollKey);
            if (pos && !el.clientHeight) return false;
            scrollRestored.current = true;
            if (pos) { el.scrollTop = pos.top; el.scrollLeft = pos.left; }
            return true;
        };
        if (restore()) return undefined;
        const ro = new ResizeObserver(() => { if (restore()) ro.disconnect(); });
        ro.observe(el);
        return () => ro.disconnect();
    });
    const onWrapScroll = scrollKey
        ? (e: any) => {
            if (scrollRestored.current) savedScroll.set(scrollKey, { top: e.currentTarget.scrollTop, left: e.currentTarget.scrollLeft });
        }
        : undefined;

    // Recover by key on data changes. Only move focus if this grid owned
    // it, or once on keyboard return from an editor or inspection route.
    useLayoutEffect(() => {
        const wrap = wrapRef.current;
        if (!wrap) return;
        if (headerRestore.current) {
            const index = visibleCols.findIndex((column: any) => column.key === headerRestore.current);
            const header = wrap.querySelectorAll('thead th')[index] as HTMLElement | undefined;
            headerRestore.current = null;
            if (header && document.activeElement === document.body) header.focus();
        }
        const keys = rows.map(r => r.key);
        const old = previous.current;
        let parent = active.current ? old.parents.get(active.current) : null;
        while (parent && !keys.includes(parent)) parent = old.parents.get(parent);
        const key = active.current
            ? recoverKey(keys, old.keys, active.current, parent)
            : rows.find(r => selected(r.key))?.key ?? keys[0];
        const row = bodyRef.current?.rows[keys.indexOf(key)] ?? null;
        setStop(row);
        if (scrollReady) {
            if (key && active.current) active.current = key;
            previous.current = { keys, parents: new Map(rows.map(r => [r.key, r.parent])) };
        }
        for (const control of bodyRef.current?.querySelectorAll<HTMLElement>(`:is(${controlSelector}):not([tabindex="-1"])`) ?? []) {
            if (!control.closest('tr')?.contains(document.activeElement) || document.activeElement?.matches('tr')) control.tabIndex = -1;
        }
        const restore = () => {
            if (!wrap.isConnected) return;
            const current = document.activeElement;
            const returning = restoring.current && scrollReady;
            if (returning) restoring.current = false;
            if ((returning && (current === document.body || current?.matches('main')))
                || (ownsFocus.current && current === document.body)) {
                if (!document.querySelector('[role="dialog"][data-state="open"],[role="menu"][data-state="open"]')) {
                    focusRow(row || wrap);
                }
            } else if (current === wrap && row) focusRow(row);
            else if (current === row && row && !old.keys.every((key, i) => keys[i] === key)) focusRow(row);
        };
        // React views are first rendered in a detached router outlet.
        if (!wrap.isConnected && restoring.current) {
            const frame = requestAnimationFrame(restore);
            return () => cancelAnimationFrame(frame);
        }
        restore();
        return undefined;
    });

    function onBlur(e: React.FocusEvent<HTMLDivElement>) {
        const row = (e.target as Element).closest('tbody tr');
        if (row && !row.contains(e.relatedTarget)) {
            for (const control of row.querySelectorAll<HTMLElement>(controlSelector)) control.tabIndex = -1;
        }
        if (e.relatedTarget || !row) ownsFocus.current = false;
        else queueMicrotask(() => { if (!wrapRef.current?.contains(document.activeElement)) ownsFocus.current = false; });
    }
    function openBackground(e: React.MouseEvent<HTMLDivElement>) {
        if (!onEmptyContextMenu || (e.target as Element).closest('tr')) return;
        e.stopPropagation();
        onEmptyContextMenu(e);
    }

    if (!rows.length) {
        return (
            <div ref={wrapRef} className="dt-wrap" tabIndex={0} onContextMenu={openBackground} onBlur={onBlur}
                onKeyDown={e => {
                    if (onEmptyContextMenu && menuKey(e.nativeEvent) && rowKeyAllowed(e.nativeEvent)) {
                        e.preventDefault();
                        invokeMenu(e.currentTarget, onEmptyContextMenu);
                    }
                }}>
                <div className="dt-empty" role="status">{emptyText}</div>
            </div>
        );
    }

    return (
        <div ref={wrapRef} className="dt-wrap" onBlur={onBlur} onScroll={onWrapScroll} onContextMenu={openBackground}>
            {/* status is implicitly polite. Radix keeps explicit aria-live regions
                and their ancestors exposed even behind a modal. */}
            {selectedKeys && <span className="sr-only" role="status">{selectedKeys.size} selected</span>}
            {/* treegrid, not table: the rows are a selectable, expandable hierarchy,
                and each <td> is a gridcell rather than a static cell. */}
            <table className="dt dt-resizable" role="treegrid"
                aria-multiselectable={selectedKeys ? 'true' : undefined}
                style={{ tableLayout: 'fixed', width: '100%', minWidth: minTableWidth + 'px' }}>
                <colgroup>
                    {visibleCols.map((c: any) => (
                        <col key={c.key}
                            ref={(el: any) => { colRefs.current[c.key] = el; }}
                            style={c.key === lastKey ? undefined : { width: mgr.width(c.key) + 'px' }} />
                    ))}
                </colgroup>
                <thead>
                    <tr>
                        {visibleCols.map((c: any) => (
                            <th key={c.key} scope="col" aria-label={c.label || c.key}
                                onContextMenu={e => headerMenu(e, c.key)}
                                style={c.align === 'right' ? { textAlign: 'right' } : undefined}
                                className={c.sortValue ? 'sortable' : undefined}
                                // Which way a column is sorted, and that it can be
                                // sorted at all, was previously visual only.
                                aria-sort={c.sortValue
                                    ? (sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none')
                                    : undefined}
                                // A sortable header is an activatable control, so it
                                // needs to be reachable and operable by keyboard.
                                tabIndex={0}
                                draggable={!pinnedKeys.includes(c.key)}
                                onDragStart={(e: any) => e.dataTransfer.setData('text/plain', c.key)}
                                onDragOver={(e: any) => e.preventDefault()}
                                onDrop={(e: any) => { e.preventDefault(); onColDrop(e.dataTransfer.getData('text/plain'), c.key); }}
                                onKeyDown={e => {
                                    if (e.target !== e.currentTarget || !rowKeyAllowed(e.nativeEvent)) return;
                                    if (menuKey(e.nativeEvent) || e.key === 'F2') {
                                        e.preventDefault();
                                        invokeMenu(e.currentTarget, event => headerMenu(event, c.key));
                                    } else if (c.sortValue && (e.key === 'Enter' || e.key === ' ')) {
                                        e.preventDefault();
                                        sortBy(c.key);
                                    }
                                }}
                                onClick={c.sortValue ? () => sortBy(c.key) : undefined}>
                                {c.label}
                                <button type="button" className="tree-column-actions" tabIndex={-1}
                                    aria-label={`Column actions for ${c.label || c.key}`} aria-haspopup="menu"
                                    onClick={e => { e.stopPropagation(); invokeMenu(e.currentTarget, event => headerMenu(event, c.key)); }} />
                                {/* Decorative: aria-sort carries the state, and leaving the
                                    glyph exposed would append "▲" to the header's name. */}
                                {sort.key === c.key ? <span className="sort-arrow" aria-hidden="true">{sort.dir > 0 ? '▲' : '▼'}</span> : null}
                                {c.key !== lastKey
                                    ? <div className="col-resize" onMouseDown={(e: any) => startResize(e, c.key)}
                                        onClick={(e: any) => e.stopPropagation()} />
                                    : null}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody ref={bodyRef} onKeyDown={onBodyKeyDown}>
                    {rows.map(({ node, key, depth, expandable }) => {
                        const isSelected = selected(key);
                        const cls = ['', (expandable && autoGroupRow) ? 'group-row' : '', isSelected ? 'selected' : '',
                            rowClassName ? rowClassName(node, depth) : ''].filter(Boolean).join(' ');
                        const drag = rowDraggable && rowDraggable(node);
                        return (
                            <tr key={key} className={cls || undefined}
                                role="row"
                                aria-level={depth + 1}
                                aria-expanded={(expandable ? String(!collapsed.has(key)) : undefined) as any}
                                aria-selected={(selectable ? String(isSelected) : undefined) as any}
                                // Roving: one row in the tab order at a time.
                                tabIndex={-1}
                                data-row-key={key}
                                onFocus={e => enterRow(e.currentTarget, key, e.target as HTMLElement)}
                                draggable={drag || undefined}
                                onDragStart={drag ? (e: any) => {
                                    if (onRowDragStart) { onRowDragStart(node, e); return; }
                                    e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move';
                                } : undefined}
                                onDragEnd={drag && onRowDragEnd ? () => onRowDragEnd(node) : undefined}
                                onDragOver={onRowDrop ? (e: any) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } : undefined}
                                onDrop={onRowDrop ? (e: any) => { e.preventDefault(); onRowDrop(e.dataTransfer.getData('text/plain'), node); } : undefined}
                                onClick={(e: any) => {
                                    if ((e.target as Element).closest(controlSelector)) return;
                                    remember(key, false);
                                    onSelect && onSelect(node, e, visibleNodes);
                                    if (!onActivate) return;
                                    const now = Date.now();
                                    const last = lastActivateRef.current;
                                    if (last.key === key && now - last.t < 400) {
                                        lastActivateRef.current = { key: null, t: 0 };
                                        onActivate(node);
                                    } else {
                                        lastActivateRef.current = { key, t: now };
                                    }
                                }}
                                onContextMenu={(e: any) => onRowContextMenu && onRowContextMenu(node, e)}>
                                {visibleCols.map((c: any) => {
                                    const actions = rowActions && onRowContextMenu && c === visibleCols[0] ? (
                                        <button type="button" className="tree-row-actions" tabIndex={-1} aria-label="Row actions"
                                            aria-haspopup="menu" onClick={e => {
                                                e.stopPropagation();
                                                const tr = e.currentTarget.closest('tr')!;
                                                invokeMenu(tr, event => onRowContextMenu(node, event));
                                            }} />
                                    ) : null;
                                    const content = c.render ? c.render(node) : '';
                                    if (c.tree) {
                                        return (
                                            <td key={c.key}>{actions}
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, paddingLeft: depth * 18 }}>
                                                    {expandable
                                                        // aria-hidden: the row's aria-expanded already
                                                        // carries the state; the glyph would only add
                                                        // a stray "▸" to the announcement.
                                                        ? <span className="twisty" aria-hidden="true" style={{ cursor: 'pointer' }}
                                                            onClick={(e: any) => { e.stopPropagation(); toggle(key); }}>
                                                            {collapsed.has(key) ? '▸' : '▾'}</span>
                                                        : <span className="twisty" aria-hidden="true" />}
                                                    {content}
                                                </span>
                                            </td>
                                        );
                                    }
                                    return <td key={c.key} className={c.mono ? 'mono' : undefined}
                                        style={c.align === 'right' ? { textAlign: 'right' } : undefined}>{actions}{content}</td>;
                                })}
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

// Convenience for the common name-cell content: an icon + label.
export function TreeLabel({ icon, label }: any) {
    return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name={icon} size={14} /><span>{label}</span></span>;
}
