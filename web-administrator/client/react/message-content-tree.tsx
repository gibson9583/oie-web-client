import { useMemo, useState } from 'react';
import type { SerializedTemplate } from '../core/serialize.js';
import { branchKeys, jsonTree, messageRows, xmlTree } from './message-tree-model.js';
import { MessageTree, MessageTreeFilter } from './message-tree.jsx';

type TreeKind = 'xml' | 'json' | 'hl7v2';

function parseContentTree(kind: TreeKind, body: string, serialized: SerializedTemplate | null | undefined) {
    if (kind === 'hl7v2' && serialized?.format !== 'xml') return null;
    try {
        const [root] = kind === 'json' ? jsonTree(body.trim(), 'JSON')
            : kind === 'xml' ? xmlTree(body, 'message')
            : xmlTree(serialized?.text ?? '', 'message', serialized?.meta);
        const rows = messageRows(root, 'message', kind === 'hl7v2');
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
    framingMismatch?: boolean;
    notice?: string;
    onRetry: () => void;
}

export function MessageContentTree({ kind, body, serialized, hidden, framingMismatch, notice, onRetry }: MessageContentTreeProps) {
    const tree = useMemo(() => parseContentTree(kind, body, serialized), [kind, body, serialized]);
    const failure = framingMismatch
        ? 'The stored HL7v2 segment boundaries do not match the available channel settings. Use Text to inspect this message.'
        : kind === 'hl7v2'
        ? 'The engine could not build this HL7v2 tree.'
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
                    {kind === 'hl7v2' && <button className="btn btn-sm ml-2" type="button" onClick={onRetry}>Retry</button>}
                </div>}
        </section>
    );
}

function MessageTreeRows({ root, rows, collapsed: initialCollapsed }: NonNullable<ReturnType<typeof parseContentTree>>) {
    const [query, setQuery] = useState('');
    const [hideEmpty, setHideEmpty] = useState(false);
    return <>
        <div className="mt-bar">
            <MessageTreeFilter query={query} onQuery={setQuery} hideEmpty={hideEmpty} onHideEmpty={setHideEmpty} search />
        </div>
        <MessageTree rows={rows} initialCollapsed={initialCollapsed} rootLabel={root.label}
            rootProps={{ title: root.label }} query={query} hideEmpty={hideEmpty}
            columnsKey="message-content-tree" columnWidths={{ field: 150, name: 170 }} />
    </>;
}
