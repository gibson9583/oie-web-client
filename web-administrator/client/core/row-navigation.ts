// Shared by DOM and React collections. Positions are transient. Only keys survive updates.
export function rowKeyAllowed(e: KeyboardEvent): boolean {
    return !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && e.key !== 'Dead'
        && !e.altKey && !e.ctrlKey && !e.metaKey && !e.getModifierState('AltGraph')
        && (!e.repeat || /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/.test(e.key));
}

export function menuKey(e: KeyboardEvent): boolean {
    return rowKeyAllowed(e) && (e.key === 'ContextMenu' || (e.shiftKey && (e.key === 'Enter' || e.key === 'F10')));
}

export function rowPoint(el: HTMLElement) {
    const rect = el.getBoundingClientRect();
    return {
        clientX: Math.min(innerWidth - 12, Math.max(12, rect.left + 16)),
        clientY: Math.min(innerHeight - 12, Math.max(12, rect.bottom))
    };
}

export function movementIndex(key: string, current: number, count: number, row: HTMLElement): number | null {
    if (count < 1 || current < 0) return null;
    let step = 1;
    switch (key) {
        case 'Home': return 0;
        case 'End': return count - 1;
        case 'PageUp':
        case 'PageDown': {
            let parent = row.parentElement;
            while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
            const available = (parent?.clientHeight || innerHeight) - (row.closest('table')?.tHead?.offsetHeight || 0);
            step = Math.max(1, Math.floor(available / (row.offsetHeight || 28)));
            break;
        }
        case 'ArrowUp':
        case 'ArrowDown': break;
        default: return null;
    }
    return Math.max(0, Math.min(count - 1, current + (key.endsWith('Up') ? -step : step)));
}

export function focusRow(row: HTMLElement | null): void {
    if (!row?.isConnected) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const table = row.closest('table');
    if (table?.tHead) {
        const header = table.tHead.querySelector('th');
        const wrap = table.closest('.dt-wrap');
        if (header && wrap) {
            const overlap = header.getBoundingClientRect().bottom - row.getBoundingClientRect().top;
            if (overlap > 0) wrap.scrollTop -= overlap;
        }
    }
}

export function recoverKey(keys: string[], oldKeys: string[], active: string | null, parent?: string | null): string | null {
    if (!keys.length) return null;
    if (active == null || keys.includes(active)) return active ?? keys[0];
    if (parent != null && keys.includes(parent)) return parent;
    const index = oldKeys.indexOf(active);
    if (index < 0) return keys[0];
    const present = new Set(keys);
    for (let distance = 1; distance < oldKeys.length; distance++) {
        if (present.has(oldKeys[index + distance])) return oldKeys[index + distance];
        if (present.has(oldKeys[index - distance])) return oldKeys[index - distance];
    }
    return keys[Math.min(index, keys.length - 1)];
}

export function rangeKeys(keys: string[], anchor: string, end: string): string[] {
    const a = keys.indexOf(anchor), b = keys.indexOf(end);
    if (b < 0) return [];
    return a < 0 ? [end] : keys.slice(Math.min(a, b), Math.max(a, b) + 1);
}
