/*
 * Global drag-resize wiring. Any element with class .split-handle becomes a
 * live splitter:
 *
 *   - orientation: data-orient="v" (row divider, resizes height) or "h"
 *     (column divider, resizes width). Defaults to the parent's
 *     .split.vertical class, else horizontal.
 *   - target: data-resize="prev" (default) resizes the previous sibling,
 *     data-resize="next" resizes the next sibling.
 *
 * Views and plugins get resizable sections for free by inserting a handle
 * between two siblings in a flex container.
 */

import { rowKeyAllowed } from './row-navigation.js';

function minimumHeight(pane: Element | null) {
    const region = pane?.matches('[data-region="results"]') ? pane : pane?.querySelector(':scope > [data-region="results"]');
    if (!pane || !region) return 48;
    const scroll = region.querySelector<HTMLElement>('.dt-wrap');
    const table = scroll?.querySelector('table');
    const row = table?.tBodies[0]?.rows[0];
    if (!scroll || !table || !row) return 112;
    // Include padding, scrollbars and any filter bar inside the pane. Use
    // measured rows so larger fonts and comfortable density still fit.
    const chrome = Math.max(0, pane.getBoundingClientRect().height - scroll.clientHeight);
    return Math.max(112, Math.ceil(chrome + (table.tHead?.offsetHeight ?? 0) + row.offsetHeight));
}

function split(handle: HTMLElement) {
    const vertical = handle.dataset.orient ? handle.dataset.orient === 'v' : !!handle.parentElement?.classList.contains('vertical');
    const next = handle.dataset.resize === 'next';
    const target = (next ? handle.nextElementSibling : handle.previousElementSibling) as HTMLElement | null;
    if (!target) return;
    const dimension = vertical ? 'height' : 'width';
    const size = target.getBoundingClientRect()[dimension];
    // The pager or filter bar can sit between the results and the handle.
    // Only the two panes exchange space. Keep a header and a row visible.
    const results = vertical && next && handle.parentElement?.querySelector(':scope > [data-region="results"]');
    const other = results || (next ? handle.previousElementSibling : handle.nextElementSibling);
    const available = size + (other?.getBoundingClientRect()[dimension] ?? 0);
    const min = vertical ? minimumHeight(target) : 48;
    const max = Math.max(min, available - (vertical ? minimumHeight(other) : 48));
    const announce = (value: number) => {
        if (!handle.hasAttribute('role')) return;
        handle.setAttribute('aria-valuemin', String(Math.round(Math.min(value, min))));
        handle.setAttribute('aria-valuemax', String(Math.round(Math.max(value, max))));
        handle.setAttribute('aria-valuenow', String(Math.round(value)));
        handle.setAttribute('aria-valuetext', Math.round(value) + ' pixels');
    };
    const resize = (value: number) => {
        const result = Math.min(max, Math.max(min, value));
        target.style.flex = 'none';
        target.style[dimension] = result + 'px';
        target.style[vertical ? 'maxHeight' : 'maxWidth'] = 'none';
        announce(result);
    };
    return { vertical, next, size, min, max, resize, announce };
}

export function splitter(label: string, orientation: 'horizontal' | 'vertical') {
    return {
        role: 'separator', tabIndex: 0, 'aria-orientation': orientation, 'aria-label': label,
        'aria-valuenow': 0, 'aria-valuemin': 0,
        onFocus: (e: { currentTarget: HTMLElement }) => {
            const pane = split(e.currentTarget);
            if (pane) pane.announce(pane.size);
        },
        onKeyDown: (e: { currentTarget: HTMLElement; nativeEvent: KeyboardEvent; preventDefault(): void }) => {
            const event = e.nativeEvent;
            if (!rowKeyAllowed(event) || event.shiftKey) return;
            const pane = split(e.currentTarget);
            if (!pane) return;
            const { vertical, size, next, min, max, resize } = pane;
            const step = next ? -16 : 16;
            switch (event.key) {
                case 'Home': resize(min); break;
                case 'End': resize(max); break;
                case vertical ? 'ArrowUp' : 'ArrowLeft': resize(size - step); break;
                case vertical ? 'ArrowDown' : 'ArrowRight': resize(size + step); break;
                default: return;
            }
            e.preventDefault();
        }
    };
}

let installed = false;

export function initSplitters(): void {
    if (installed) return;
    installed = true;

    document.addEventListener('mousedown', (e) => {
        const handle = (e.target as Element).closest('.split-handle') as HTMLElement | null;
        if (!handle) return;

        const pane = split(handle);
        if (!pane) return;
        const { vertical, next, size: startSize, resize } = pane;
        e.preventDefault();
        const startPos = vertical ? e.clientY : e.clientX;
        document.body.style.cursor = vertical ? 'row-resize' : 'col-resize';
        document.body.style.userSelect = 'none';
        handle.classList.add('dragging');

        function onMove(ev: MouseEvent): void {
            const delta = (vertical ? ev.clientY : ev.clientX) - startPos;
            // Dragging toward a "next" target shrinks it; toward "prev" grows it.
            resize(startSize + (next ? -delta : delta));
        }

        function onUp(): void {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
            handle!.classList.remove('dragging');
        }

        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    });
}
