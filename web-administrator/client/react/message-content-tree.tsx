import { useMemo, useState } from 'react';
import type { SerializedTemplate } from '../core/serialize.js';
import { Icon } from './bridges.jsx';
import { branchKeys, jsonTree, messageRows, rowText, xmlTree } from './message-tree-model.js';
import type { MessageTreeRow } from './message-tree-model.js';
import { TreeTable } from './tree-table.jsx';

type TreeKind = 'xml' | 'json' | 'hl7v2';

function parseContentTree(kind: TreeKind, body: string, serialized: SerializedTemplate | null | undefined) {
    if (kind === 'hl7v2' && serialized?.format !== 'xml') return null;
    try {
        const [root] = kind === 'json' ? jsonTree(body.trim(), 'JSON')
            : kind === 'xml' ? xmlTree(body, 'message')
            : xmlTree(serialized?.text ?? '', 'message', serialized?.meta);
        const rows = messageRows(root, 'message', kind === 'hl7v2' || root.name === 'HL7Message');
        const collapsed = branchKeys(rows);
        if (rows[0]?.node === root) collapsed.delete(rows[0].key);
        return { root, rows, collapsed };
    } catch {
        return null;
    }
}

interface MessageContentTreeProps {
    kind: TreeKind;
    body: string;
    serialized: SerializedTemplate | null | undefined;
    hidden: boolean;
    framingAmbiguous?: boolean;
    notice?: string;
    onRetry: () => void;
}

export function MessageContentTree({ kind, body, serialized, hidden, framingAmbiguous, notice, onRetry }: MessageContentTreeProps) {
    const tree = useMemo(() => parseContentTree(kind, body, serialized), [kind, body, serialized]);
    const failure = kind === 'hl7v2'
        ? (framingAmbiguous ? 'The stored HL7v2 segment delimiter could not be determined. Open Text to inspect the payload.'
            : 'The engine could not build this HL7v2 tree.')
        : 'This payload could not be parsed as ' + kind.toUpperCase() + '.';

    return (
        <section className="mtree message-content-tree" aria-label="Message tree" hidden={hidden}>
            {kind === 'hl7v2' && serialized === undefined ? <p className="mt-note" role="status">Building message tree…</p>
                : tree ? <>
                    {notice && <p className="mt-note">{notice}</p>}
                    <MessageTreeRows {...tree} />
                </>
                : <div className="mt-note" role="status">
                    {failure}
                    {kind === 'hl7v2' && !framingAmbiguous && <button className="btn btn-sm ml-2" type="button" onClick={onRetry}>Retry</button>}
                </div>}
        </section>
    );
}

function MessageTreeRows({ root, rows, collapsed: initialCollapsed }: NonNullable<ReturnType<typeof parseContentTree>>) {
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState(initialCollapsed);
    const [filteredCollapsed, setFilteredCollapsed] = useState<Set<string>>(new Set());
    const filter = query.trim().toLowerCase();
    const setBranches = filter ? setFilteredCollapsed : setCollapsed;
    const columns = [
        { key: 'field', label: 'Field', tree: true, render: (row: MessageTreeRow) => <span className="mono" title={row.field}>{row.field}</span> },
        ...(rowsHaveNames(rows) ? [
            { key: 'name', label: 'Name', render: (row: MessageTreeRow) => <span title={row.desc}>{row.desc}</span> }
        ] : []),
        {
            key: 'value', label: 'Value',
            render: (row: MessageTreeRow) => <span className="mt-value">
                <span className="mt-text" title={row.value ?? undefined}>{row.value ?? ''}</span>
            </span>
        }
    ];

    return (
        <>
            <div className="mt-bar">
                <input type="search" placeholder="Filter fields…" aria-label="Filter fields" value={query}
                    onChange={e => { setQuery(e.target.value); setFilteredCollapsed(new Set()); }} />
                <button type="button" className="icon-btn" title="Expand All" aria-label="Expand all"
                    onClick={() => setBranches(new Set())}><Icon name="plus" size={14} /></button>
                <button type="button" className="icon-btn" title="Collapse All" aria-label="Collapse all"
                    onClick={() => setBranches(branchKeys(rows))}><Icon name="minus" size={14} /></button>
            </div>
            <div className="mt-root">
                <span className="mt-root-label" title={root.label}>{root.label}</span>
            </div>
            <div className="mt-table">
                <TreeTable data={rows} columns={columns} rowKey={(row: MessageTreeRow) => row.key}
                    columnsKey="message-content-tree" columnWidths={{ field: 150, name: 170 }}
                    pinnedKeys={['field', 'value']}
                    matches={filter ? (row: MessageTreeRow) => rowText(row).includes(filter) : undefined}
                    collapsedKeys={filter ? filteredCollapsed : collapsed}
                    onToggleCollapse={(key: string) => setBranches(previous => {
                        const keys = new Set(previous);
                        if (keys.has(key)) keys.delete(key);
                        else keys.add(key);
                        return keys;
                    })}
                    emptyText={filter ? 'No matching fields' : 'No fields'} />
            </div>
        </>
    );
}

function rowsHaveNames(rows: ReturnType<typeof messageRows>): boolean {
    return rows.some(row => row.desc || rowsHaveNames(row.children));
}
