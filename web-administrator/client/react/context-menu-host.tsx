import { rememberOpener } from './restore-focus.js';
/*
 * Radix-backed renderer for core/ui.js's contextMenu(), registered the same way
 * as the dialog and toast ones (see dialog-host.jsx for why core/ui.js cannot
 * import React). All ~28 call sites — row menus, column menus, the nav rail's
 * customize menu, plugin menus — keep calling contextMenu(x, y, items) and get a
 * Radix menu without changing.
 *
 * A context menu opens at a POINT, not off a button, so the trigger here is a
 * zero-size element parked at the pointer. Radix then does the placement,
 * collision flipping, roving focus, type-ahead, Escape and outside-dismiss that
 * this module used to carry by hand.
 *
 * Kept from the DOM version: the class names (.ctx-surface, .ctx-item, .ctx-sep,
 * .ctx-head*), the item shape ({label, icon, onClick, danger, disabled, header,
 * sub} and '-' for a separator), and focus returning to whatever opened the menu.
 */

import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { icon } from '@oie/web-ui';

let current: any = null;      // at most one context menu is ever open
let seq = 0;
const listeners = new Set();
const emit = () => listeners.forEach((f: any) => f());
const subscribe = (f: any) => { listeners.add(f); return () => listeners.delete(f); };
const snapshot = () => current;

/** contextMenu()'s renderer. Returns the handle core/ui.js closes it with. */
export function openRadixContextMenu({ x, y, items }: any) {
    const id = ++seq;
    // Where focus goes on dismiss (the row, the task button) — captured before
    // the menu mounts, because Radix would otherwise restore to its own trigger.
    const opener = document.activeElement;
    const restoreFocus = rememberOpener();
    const keyboard = opener?.matches(':focus-visible');
    // A modal traps focus and hides outside content. Keep a menu opened from
    // that modal inside it so its items remain reachable.
    const container = opener?.closest<HTMLElement>('[role="dialog"][data-state="open"]') ?? undefined;
    let closed = false;
    const close = ({ restore = true } = {}) => {
        if (closed) return;
        closed = true;
        if (current && current.id === id) { current = null; emit(); }
        if (restore) restoreFocus();
    };
    const entry = { id, x: Math.max(8, Math.min(innerWidth - 8, x)),
        y: Math.max(8, Math.min(innerHeight - 8, y)), items, close, container, node: null };
    current = entry;
    // Synchronous for the same reason as the dialog: the DOM factory returned the
    // menu element, so it has to be there when this returns.
    try { flushSync(emit); } catch { emit(); }
    if (keyboard) {
        // Point-triggered menus have no keyboard event on their Radix trigger.
        // Preserve native pointer opening (no highlighted action) otherwise.
        queueMicrotask(() => {
            if (current?.id === id) current.node?.querySelector('[role=menuitem]:not([aria-disabled=true])')?.focus();
        });
    }
    return { close, get el() { return entry.node; } };
}

/* core/ui.js's icon() returns a DOM node, so it mounts by ref. */
function IconSlot({ name }: any) {
    return <span ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon(name)); }} />;
}

/* One entry, at any depth. An item carrying `items` becomes a real Radix
   submenu — its own portal, roving focus, type-ahead and hover-open — which is
   what "Select for Compare ▸" needs to offer a stage list without turning the
   row menu into a wall of items. */
function MenuItems({ items, close, container }: any) {
    return items.map((item: any, i: any) => {
        if (item === '-') return <DropdownMenu.Separator key={i} className="ctx-sep" />;
        if (item.header) {
            return (
                <DropdownMenu.Label key={i} className="ctx-head">
                    <div className="ctx-head-name">{item.label}</div>
                    {item.sub ? <div className="ctx-head-sub">{item.sub}</div> : null}
                </DropdownMenu.Label>
            );
        }
        if (item.items) {
            return (
                <DropdownMenu.Sub key={i}>
                    <DropdownMenu.SubTrigger className="ctx-item" disabled={item.disabled}
                        textValue={String(item.label)}>
                        {item.icon ? <IconSlot name={item.icon} /> : null}
                        {item.label}
                        <span className="ctx-sub-arrow" aria-hidden="true">▸</span>
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal container={container}>
                        <DropdownMenu.SubContent className="ctx-surface" sideOffset={2} collisionPadding={8}>
                            <MenuItems items={item.items} close={close} container={container} />
                        </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                </DropdownMenu.Sub>
            );
        }
        return (
            <DropdownMenu.Item key={i}
                className={'ctx-item' + (item.danger ? ' danger' : '')}
                disabled={item.disabled}
                /* Given, not derived: Radix otherwise reads an item's
                   type-ahead text out of the DOM in an effect, which
                   races the first keypress after the menu opens. */
                textValue={String(item.label)}
                onSelect={() => { close(); item.onClick?.(); }}>
                {item.icon ? <IconSlot name={item.icon} /> : null}
                {item.label}
            </DropdownMenu.Item>
        );
    });
}

function Menu({ entry }: any) {
    const { x, y, items, close, container } = entry;

    return (
        <DropdownMenu.Root
            open
            /* Not modal: the old menu let a click outside land on whatever it hit
               instead of being swallowed, and did not lock scrolling. */
            modal={false}
            onOpenChange={(open: any) => { if (!open) close(); }}>
            <DropdownMenu.Trigger asChild>
                <span aria-hidden="true" tabIndex={-1}
                    style={{ position: 'fixed', left: x, top: y, width: 0, height: 0 }} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal container={container}>
                <DropdownMenu.Content ref={(node: any) => { entry.node = node; }} className="ctx-surface"
                    side="bottom" align="start" sideOffset={0} collisionPadding={8}
                    onCloseAutoFocus={(e: any) => {
                        // close() already put focus back on the opener; letting
                        // Radix run would drop it on the zero-size trigger.
                        e.preventDefault();
                    }}>
                    <MenuItems items={items} close={close} container={container} />
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

/** Mounted once by the app root; renders the open context menu, if any. */
export function ContextMenuHost() {
    const entry = useSyncExternalStore(subscribe, snapshot, snapshot);
    return entry ? <Menu key={entry.id} entry={entry} /> : null;
}
