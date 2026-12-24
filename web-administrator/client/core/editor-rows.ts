import { focusRow, menuKey, movementIndex, recoverKey, rowKeyAllowed, rowPoint } from './row-navigation.js';

// Editors mutate their model in place. These keys survive relocation without
// modifying serialized channel data, and expire with their owning draft.
const keys = new WeakMap<object, string>();
let sequence = 0;
export function editKey(model: object): string {
    let id = keys.get(model);
    if (!id) { id = String(++sequence); keys.set(model, id); }
    return id;
}

export interface EditorRow {
    key: string;
    element: HTMLElement;
    parent?: string;
    expanded?: boolean;
    expand?(): void;
    select?(): void;
    inspect?(): void;
    menu?(point: ReturnType<typeof rowPoint>): void;
}

// Dialogs handle Escape on document capture. Give the active inline editor
// the same first Escape there as it gets from the normal bubbling handler.
export function leaveEditorRow(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.shiftKey || !rowKeyAllowed(event) || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('[data-active-editor-row]');
    if (!row || event.target === row) return;
    event.preventDefault();
    focusRow(row);
}

/** Keyboard adapter for the channel draft's custom, inline-editable rows.
 * Reconcile after either React commit or imperative redraw. */
export function editorRows() {
    let active: string | null = null;
    let previous: string[] = [];
    let parent: string | undefined;
    let focused: HTMLElement | null = null;
    let detach: (() => void) | undefined;

    function attach(host: HTMLElement, rows: EditorRow[], preferred?: string) {
        detach?.();
        const ids = rows.map(item => item.key);
        const target = recoverKey(ids, previous, active ?? preferred ?? null, parent);
        previous = ids;
        const controls = (row: EditorRow) => row.element.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, select:enabled, textarea:enabled, a[href]');
        function stop(row: EditorRow, current: boolean, nested: boolean) {
            row.element.tabIndex = current && !nested ? 0 : -1;
            row.element.toggleAttribute('data-active-editor-row', current);
            for (const el of controls(row)) el.tabIndex = current && nested ? 0 : -1;
        }
        const locate = (node: EventTarget | null) =>
            node instanceof Node ? rows.find(row => row.element.contains(node)) : undefined;
        const focus = (e: FocusEvent) => {
            const row = locate(e.target);
            if (!row) return;
            const old = rows.find(r => r.key === active);
            if (old && old !== row) stop(old, false, false);
            focused = e.target as HTMLElement;
            parent = row.parent;
            active = row.key;
            stop(row, true, focused !== row.element);
        };
        const leave = (e: FocusEvent) => {
            if (e.relatedTarget instanceof Node && !host.contains(e.relatedTarget)) {
                focused = null;
                const row = locate(e.target);
                if (row) stop(row, true, false);
            }
        };
        const key = (e: KeyboardEvent) => {
            if (!rowKeyAllowed(e)) return;
            const row = locate(e.target);
            if (!row) return;
            if (e.target !== row.element) return leaveEditorRow(e);
            const i = rows.indexOf(row);
            const next = movementIndex(e.key, i, rows.length, row.element);
            if (menuKey(e) && row.menu) {
                e.preventDefault();
                row.menu(rowPoint(row.element));
                return;
            }
            if (e.shiftKey) return;
            if (next !== null) focusRow(rows[next].element);
            else if (e.key === 'F2' && controls(row).length) controls(row)[0].focus();
            else if (e.key === 'Enter' && row.inspect) row.inspect();
            else if ((e.key === 'Enter' || e.key === ' ') && row.select) row.select();
            else if (e.key === 'ArrowLeft' && row.expanded && row.expand) row.expand();
            else if (e.key === 'ArrowLeft' && row.parent) focusRow(rows.find(r => r.key === row.parent)?.element ?? null);
            else if (e.key === 'ArrowRight' && row.expanded === false && row.expand) row.expand();
            else if (e.key === 'ArrowRight' && rows[i + 1]?.parent === row.key) focusRow(rows[i + 1].element);
            else return;
            e.preventDefault();
        };
        host.addEventListener('focusin', focus);
        host.addEventListener('focusout', leave);
        host.addEventListener('keydown', key);
        detach = () => {
            host.removeEventListener('focusin', focus);
            host.removeEventListener('focusout', leave);
            host.removeEventListener('keydown', key);
        };
        active = target;
        for (const row of rows) stop(row, row.key === active,
            row.element !== document.activeElement && row.element.contains(document.activeElement));
        if (focused && !focused.isConnected && document.activeElement === document.body) {
            focused = null;
            focusRow(rows.find(r => r.key === active)?.element ?? host.querySelector('button:enabled'));
        }
        return detach;
    }
    return attach;
}

// These dashboard headers have the same sort contract but different comparators.
export function sortableHeader(key: string, sort: {key: string | null; dir: number}, toggle: (key: string) => void) {
    const state: 'ascending' | 'descending' | 'none' = sort.key !== key ? 'none' : sort.dir > 0 ? 'ascending' : 'descending';
    return {
        tabIndex: 0, scope: 'col', 'aria-sort': state,
        onClick: () => toggle(key),
        onKeyDown(e: { nativeEvent: KeyboardEvent; preventDefault(): void }) {
            const k = e.nativeEvent;
            if (!rowKeyAllowed(k) || k.shiftKey || (k.key !== 'Enter' && k.key !== ' ')) return;
            e.preventDefault();
            toggle(key);
        }
    };
}
