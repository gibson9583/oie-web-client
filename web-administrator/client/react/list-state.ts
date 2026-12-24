import { useLayoutEffect, useState } from 'react';
import { captureEngineSession } from '../core/engine-fetch.js';

// Navigation memory only: retain selection, expansion and filters, never channel models.
// The shell clears this on logout/session replacement, like the query cache.
const remembered = new Map<string, unknown>();

// TreeTable scrollKey -> last scroll offset.
export const scrollMemory = new Map<string, { top: number; left: number }>();

export function clearListState(): void {
    remembered.clear();
    focusedRows.clear();
    scrollMemory.clear();
}

export function useListState<T>(key: string | undefined, initial: () => T) {
    const [assertSession] = useState(() => captureEngineSession());
    const [value, setValue] = useState<T>(() => key && remembered.has(key)
        ? structuredClone(remembered.get(key) as T) : initial());
    useLayoutEffect(() => {
        if (!key) return;
        // A departing view must not repopulate memory after session teardown.
        try { assertSession(); } catch { return; }
        remembered.set(key, value);
    }, [key, value, assertSession]);
    return [value, setValue] as const;
}

// Only stable row identifiers are retained. Restoring the actual keyboard focus
// is separate from remembering the tab stop after a pointer interaction.
const focusedRows = new Map<string, { id: string; keyboard: boolean }>();

export function useListFocus(key?: string) {
    const [assertSession] = useState(() => captureEngineSession());
    const [initial] = useState(() => key ? focusedRows.get(key) : undefined);
    function remember(id: string, keyboard: boolean) {
        if (!key) return;
        try { assertSession(); } catch { return; }
        focusedRows.set(key, { id, keyboard });
    }
    return { initial, remember };
}
