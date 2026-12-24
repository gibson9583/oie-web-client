export declare function rowKeyAllowed(e: KeyboardEvent): boolean;
export declare function menuKey(e: KeyboardEvent): boolean;
export declare function rowPoint(el: HTMLElement): {
    clientX: number;
    clientY: number;
};
export declare function movementIndex(key: string, current: number, count: number, row: HTMLElement): number | null;
export declare function focusRow(row: HTMLElement | null): void;
export declare function recoverKey(keys: string[], oldKeys: string[], active: string | null, parent?: string | null): string | null;
export declare function rangeKeys(keys: string[], anchor: string, end: string): string[];
