import { rowPoint } from './row-navigation.js';
export declare function editKey(model: object): string;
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
export declare function leaveEditorRow(event: KeyboardEvent): void;
/** Keyboard adapter for the channel draft's custom, inline-editable rows.
 * Reconcile after either React commit or imperative redraw. */
export declare function editorRows(): (host: HTMLElement, rows: EditorRow[], preferred?: string) => () => void;
export declare function sortableHeader(key: string, sort: {
    key: string | null;
    dir: number;
}, toggle: (key: string) => void): {
    tabIndex: number;
    scope: string;
    'aria-sort': "ascending" | "descending" | "none";
    onClick: () => void;
    onKeyDown(e: {
        nativeEvent: KeyboardEvent;
        preventDefault(): void;
    }): void;
};
