import { useMemo, useState } from 'react';
import type { DragEvent, HTMLAttributes, MouseEvent, ReactNode } from 'react';
import { contextMenu } from '@oie/web-ui';
import { Icon } from './bridges.jsx';
import { branchKeys, rowText } from './message-tree-model.js';
import type { MessageTreeRow } from './message-tree-model.js';
import { TreeTable } from './tree-table.jsx';

type MenuEntry = Parameters<typeof contextMenu>[2][number];
const NO_KEYS = new Set<string>();

export function MessageTreeFilter({ query, onQuery, hideEmpty, onHideEmpty, search = false }: {
    query: string;
    onQuery: (query: string) => void;
    hideEmpty: boolean;
    onHideEmpty: (hide: boolean) => void;
    search?: boolean;
}) {
    const label = hideEmpty ? 'Show empty fields' : 'Hide empty fields';
    return <>
        <input type={search ? 'search' : 'text'} placeholder="Filter fields…" aria-label="Filter fields"
            value={query} onChange={event => onQuery(event.target.value)} />
        <button type="button" className="icon-btn" aria-pressed={hideEmpty} aria-label="Hide empty fields" title={label}
            onClick={() => onHideEmpty(!hideEmpty)}><Icon name={hideEmpty ? 'eyeOff' : 'eye'} size={14} /></button>
    </>;
}

interface MessageTreeProps {
    rows: MessageTreeRow[];
    initialCollapsed: Set<string>;
    rootLabel: string;
    rootProps?: HTMLAttributes<HTMLSpanElement>;
    query: string;
    hideEmpty: boolean;
    columnsKey: string;
    columnWidths: Record<string, number>;
    valueLabel?: string;
    editor?: {
        actions: (row?: MessageTreeRow) => MenuEntry[];
        footer: (row: MessageTreeRow | null) => ReactNode;
        onDragStart: (row: MessageTreeRow, event: DragEvent) => void;
        onDragEnd: () => void;
    };
}

export function MessageTree({ rows, initialCollapsed, rootLabel, rootProps, query, hideEmpty, columnsKey, columnWidths,
    valueLabel = 'Value', editor }: MessageTreeProps) {
    const [collapsed, setCollapsed] = useState(initialCollapsed);
    const [filtered, setFiltered] = useState({ query: '', collapsed: NO_KEYS });
    const [selected, setSelected] = useState<MessageTreeRow | null>(null);
    const filter = query.trim().toLowerCase();
    const openKeys = filter ? (filtered.query === filter ? filtered.collapsed : NO_KEYS) : collapsed;
    const matches = (hideEmpty || filter)
        ? (row: MessageTreeRow) => (!hideEmpty || !row.empty) && (!filter || rowText(row).includes(filter))
        : undefined;

    function updateKeys(change: (keys: Set<string>) => void) {
        const update = (previous: Set<string>) => {
            const keys = new Set(previous);
            change(keys);
            return keys;
        };
        if (filter) setFiltered(previous => ({
            query: filter, collapsed: update(previous.query === filter ? previous.collapsed : NO_KEYS)
        }));
        else setCollapsed(update);
    }

    function setBranches(keys: Set<string>, expand: boolean) {
        updateKeys(collapsed => {
            for (const key of keys) {
                if (expand) collapsed.delete(key);
                else collapsed.add(key);
            }
        });
    }

    const allBranches = useMemo(() => branchKeys(rows), [rows]);
    const hasNames = useMemo(() => rowsHaveNames(rows), [rows]);

    function showMenu(x: number, y: number, row?: MessageTreeRow) {
        const branches = row ? branchKeys([row]) : allBranches;
        const items: MenuEntry[] = [];
        if (branches.size) {
            items.push({ label: 'Expand All', onClick: () => setBranches(branches, true) },
                { label: 'Collapse All', onClick: () => setBranches(branches, false) });
        }
        if (editor) {
            if (row) setSelected(row);
            if (items.length) items.push('-');
            items.push(...editor.actions(row));
        }
        if (items.length) contextMenu(x, y, items);
    }

    const columns = [
        { key: 'field', label: 'Field', tree: true, render: (row: MessageTreeRow) =>
            <span className="mono" title={editor ? row.source.accessor : row.field}>{row.field}</span> },
        ...(hasNames ? [{ key: 'name', label: 'Name', render: (row: MessageTreeRow) =>
            <span title={row.desc || undefined}>{row.desc}</span> }] : []),
        {
            key: 'value', label: valueLabel, render: (row: MessageTreeRow) => (
                <span className="mt-value">
                    <span className={'mt-text' + (row.count ? ' mt-count' : row.joined ? ' mt-joined' : '')}
                        title={row.count ? undefined : row.value ?? undefined}>{valueText(row)}</span>
                    {(editor || row.children.length > 0) && <button type="button" className="mt-more"
                        aria-label={`Actions for ${row.field}`} title="Actions"
                        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
                        onClick={event => {
                            event.stopPropagation();
                            const rect = event.currentTarget.getBoundingClientRect();
                            showMenu(rect.left, rect.bottom + 2, row);
                        }}>⋯</button>}
                </span>
            )
        }
    ];

    return <>
        <div className="mt-root">
            <span className="mt-root-label" {...rootProps} onContextMenu={event => {
                if (!editor && !allBranches.size) return;
                event.preventDefault();
                showMenu(event.clientX, event.clientY);
            }}>{rootLabel}</span>
            {editor && <button type="button" className="icon-btn" aria-label="Message root actions" aria-haspopup="menu"
                onClick={event => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    showMenu(rect.left, rect.bottom + 2);
                }}>⋯</button>}
            <button type="button" className="icon-btn" title="Expand All" aria-label="Expand all"
                onClick={() => setBranches(allBranches, true)}><Icon name="plus" size={14} /></button>
            <button type="button" className="icon-btn" title="Collapse All" aria-label="Collapse all"
                onClick={() => setBranches(allBranches, false)}><Icon name="minus" size={14} /></button>
        </div>
        <div className="mt-table">
            <TreeTable rowActions={false} data={rows} columns={columns} rowKey={(row: MessageTreeRow) => row.key}
                rowClassName={(row: MessageTreeRow) => [row.group ? 'group-row' : '', row.empty ? 'mt-empty' : ''].filter(Boolean).join(' ')}
                autoGroupRow={false} selectedKey={selected?.key ?? null} onSelect={editor ? setSelected : undefined}
                onRowContextMenu={(row: MessageTreeRow, event: MouseEvent<HTMLTableRowElement>) => {
                    if (!editor && !row.children.length) return;
                    event.preventDefault();
                    event.currentTarget.focus();
                    showMenu(event.clientX, event.clientY, row);
                }}
                rowDraggable={editor ? () => true : undefined} onRowDragStart={editor?.onDragStart} onRowDragEnd={editor?.onDragEnd}
                columnsKey={columnsKey} columnWidths={columnWidths} pinnedKeys={['field', 'value']}
                matches={matches} collapsedKeys={openKeys} onToggleCollapse={(key: string) => updateKeys(keys => {
                    if (keys.has(key)) keys.delete(key);
                    else keys.add(key);
                })}
                emptyText={filter ? 'No matching fields' : 'No fields'} />
        </div>
        {editor && <div className="mt-foot">{editor.footer(selected)}</div>}
    </>;
}

function rowsHaveNames(rows: MessageTreeRow[]): boolean {
    return rows.some(row => row.desc || rowsHaveNames(row.children));
}

function valueText(row: MessageTreeRow) {
    if (!row.count) return row.value ?? '';
    const { filled, total } = row.count;
    const noun = total === 1 ? 'field' : 'fields';
    return filled === total ? `${total} ${noun}` : `${filled} of ${total} ${noun}`;
}
