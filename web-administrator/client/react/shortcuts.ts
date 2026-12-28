import { useLayoutEffect, useState } from 'react';
import { h, modal } from '@oie/web-ui';
import type { Command } from '../core/commands.js';
import { scopedKey, getState, setRailCollapsed } from '../core/store.js';
import { focusRow } from '../core/row-navigation.js';

const regions = {
    navigation: 'navigation', tasks: 'tasks', filter: 'filters', results: 'results', detail: 'details'
};
type Region = keyof typeof regions;
const order = Object.keys(regions) as Region[];
const memory = new WeakMap<HTMLElement, HTMLElement>();
const control = 'button,input:not([type=hidden]),textarea,select,a[href],[tabindex]';
const row = 'tbody > tr[tabindex="0"],[role=option][tabindex="0"],[role=treeitem][tabindex="0"],[data-row-key][tabindex="0"]';
const editor = '.monaco-editor,.monaco-diff-editor,.monaco-menu-container,.suggest-widget,.ce';
const typing = 'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox],[role=textbox]';
const layer = '[role=dialog][data-state=open],[role=menu][data-state=open],.compare-overlay,.modal-overlay,.cmdk';

function visible(el: HTMLElement | null): el is HTMLElement {
    return !!el?.isConnected && !el.closest('[hidden],[inert]') && !el.matches(':disabled,[aria-disabled=true]')
        && !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
}

function first(root: HTMLElement, selector: string): HTMLElement | undefined {
    for (const el of root.querySelectorAll<HTMLElement>(selector)) {
        if (el.tabIndex >= 0 && visible(el)) return el;
    }
}

function region(name: Region): HTMLElement | null {
    for (const el of document.querySelectorAll<HTMLElement>('[data-region="' + name + '"]')) {
        if (visible(el)) return el;
    }
    const main = document.querySelector<HTMLElement>('main');
    if (!main) return null;
    if (name === 'navigation') return document.querySelector('.rail-toggle');
    if (name === 'results') {
        const list = first(main, row);
        return list?.closest<HTMLElement>('.dt-wrap,[role=listbox],table') ?? null;
    }
    if (name === 'detail' && !main.querySelector('[data-region]') && !first(main, row)) return main;
    return null;
}

function focusRegion(name: Region, fromDetail = false): boolean {
    const root = region(name);
    if (!root) return false;
    const last = memory.get(root);
    const active = name === 'results' ? first(root, row) : undefined;
    // A table in an editor can itself be a region. Do not return to it
    // when cycling to its parent, or F6 appears stuck on the same row.
    const nested = name === 'detail' ? region('results') : null;
    const remembered = last && root.contains(last) && !nested?.contains(last)
        && last.tabIndex >= 0 && visible(last) ? last : null;
    const target = (fromDetail && active) || remembered || active || first(root, control) || root;
    if (!target.hasAttribute('tabindex') && target.tabIndex < 0) target.tabIndex = -1;
    if (target === active) focusRow(target);
    else target.focus();
    return document.activeElement === target;
}

function cycle(target: Element, reverse: boolean) {
    const names = order.filter(name => region(name)).sort((a, b) => {
        const left = region(a)!, right = region(b)!;
        return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });
    if (!names.length) return false;
    let at = names.length - 1;
    while (at >= 0 && !region(names[at])?.contains(target)) at--;
    const next = at < 0 ? (reverse ? names.length - 1 : 0) : (at + (reverse ? -1 : 1) + names.length) % names.length;
    return focusRegion(names[next]);
}

type Action = 'save' | 'search';
type Binding = { run: () => unknown; enabled: () => boolean; pending: boolean };
const current = new Map<Action, Binding>();

// Bind only mounted, enabled commands from the active view. Keeping the pending
// flag across renders prevents a validation round trip from admitting two saves.
export function useShortcut(action: Action, run: () => unknown, enabled: boolean | (() => boolean) = true) {
    const [binding] = useState<Binding>(() => ({ run, enabled: () => false, pending: false }));
    useLayoutEffect(() => {
        if (!enabled) return;
        binding.run = run;
        binding.enabled = typeof enabled === 'function' ? enabled : () => true;
        current.set(action, binding);
        return () => { if (current.get(action) === binding) current.delete(action); };
    }, [action, run, enabled, binding]);
}

function available(action: Action) {
    const command = current.get(action);
    return !!command && !command.pending && command.enabled() && (action !== 'save' || !getState('editorSave'));
}

function invoke(action: Action) {
    const command = current.get(action);
    if (!command || !available(action)) return;
    command.pending = true;
    try {
        const result = command.run();
        Promise.resolve(result).finally(() => { command.pending = false; });
    } catch (error) {
        command.pending = false;
        throw error;
    }
}

let temporaryHelp: { key: string; enabled: boolean } | undefined;
function helpEnabled() {
    if (temporaryHelp?.key === scopedKey('keyboard-help-off')) return temporaryHelp.enabled;
    try { return localStorage.getItem(scopedKey('keyboard-help-off')) !== '1'; }
    catch { return true; }
}

const bindings = {
    palette: { keys: 'Ctrl/Cmd+K', label: 'Command palette', key: 'k', scope: 'Outside code editors' },
    save: { keys: 'Ctrl/Cmd+S', label: 'Save changes', key: 's', scope: 'Active editor with Save available' },
    search: { keys: 'Ctrl/Cmd+Enter', label: 'Run search', key: 'enter', scope: 'Messages and Events filters' },
    regions: { keys: 'F6 / Shift+F6', label: 'Next or previous region', key: 'F6', scope: 'Use Focus commands in the palette if reserved' },
    help: { keys: '?', label: 'Keyboard shortcuts', key: '?', scope: 'Outside text fields and editors' }
};

export function showShortcuts() {
    const toggle = h('input', { type: 'checkbox', checked: helpEnabled(), onChange: (e: Event) => {
        const key = scopedKey('keyboard-help-off');
        const enabled = (e.target as HTMLInputElement).checked;
        try {
            localStorage.setItem(key, enabled ? '0' : '1');
            temporaryHelp = undefined;
        } catch { temporaryHelp = { key, enabled }; }
    } });
    modal({
        title: bindings.help.label,
        body: h('div.keyboard-help',
            ...Object.values(bindings).map(info => h('p', h('kbd', info.keys), h('strong', info.label), ' — ', info.scope)),
            h('p', h('kbd', 'Tab / Shift+Tab'), 'Enter or leave controls. On macOS Safari try Option+Tab.'),
            h('p', h('kbd', '↑ ↓ Home End Page ↑ ↓'), 'Move through displayed rows. In Messages and Events, inspect one at a time. Enter returns to single inspection.'),
            h('p', h('kbd', '← →'), 'Open or close a branch, move to parent or child, or switch tabs.'),
            h('p', h('kbd', 'Space / Shift+↑ ↓'), 'Select or toggle. Extend a range in lists that allow multiple selections.'),
            h('p', h('kbd', 'Enter / F2'), 'Open or select a row. F2 enters row controls. Escape returns to the row or closes one layer.'),
            h('p', h('kbd', 'Shift+F10'), 'Open row or column actions. The Menu key and the actions button also work.'),
            h('p', h('kbd', 'Ctrl+M'), 'Toggle Tab navigation in code editors (Ctrl+Shift+M on macOS), then Tab out. Read-only and diff panes allow Tab directly.'),
            h('p', h('kbd', 'Alt+↑ ↓'), 'Move an item or group while customizing navigation.'),
            h('label.check', toggle, 'Use ? to open keyboard shortcuts')),
        buttons: [{ label: 'Close', primary: true }]
    });
}

// Produce fresh commands per palette opening. A mounted editor may have been
// replaced by the time a palette entry runs. Never transfer its action.
export function keyboardCommands(): Command[] {
    const section = 'Keyboard';
    const actions: Action[] = ['save', 'search'];
    return [
        { id: 'keyboard-help', section, label: bindings.help.label, hint: bindings.help.keys, run: showShortcuts },
        ...order.map(name => ({
            id: 'focus-' + name, label: 'Focus ' + regions[name], section,
            hint: bindings.regions.keys, visible: () => !!region(name), run: () => focusRegion(name)
        })),
        ...actions.map(action => {
            const target = current.get(action);
            return {
                id: 'keyboard-' + action, label: bindings[action].label, section, hint: bindings[action].keys,
                visible: () => current.get(action) === target && available(action), run: () => invoke(action)
            };
        })
    ];
}

export function composing(e: KeyboardEvent) {
    return e.isComposing || e.keyCode === 229 || e.key === 'Dead' || e.getModifierState('AltGraph');
}

// Capture only repeated activations, before a newly mounted dialog can consume
// a held Enter/Escape. Text entry, editor repeat and movement are left alone.
export function guardActivation(e: KeyboardEvent) {
    if (!e.repeat || composing(e) || e.defaultPrevented || !(e.target instanceof Element)) return;
    if (e.target.closest(editor + ',textarea,[contenteditable=true]')) return;
    if (e.altKey || (e.ctrlKey && e.metaKey)) return;
    const activation = e.target.closest('button,a[href],[role=button],[role=menuitem],[role=option],[role=tab],input[type=submit],input[type=button],[data-row-key],tr[tabindex]');
    // Space types in an editable cell. Read-only inputs can still open an editor.
    if (e.key === ' ' && activation !== e.target && e.target instanceof HTMLInputElement && !e.target.readOnly
        && ['text', 'search', 'url', 'email', 'tel', 'password'].includes(e.target.type)) return;
    const escape = e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.shiftKey
        && (document.querySelector(layer) || e.target.closest('[data-region=detail],.rail,.filter-popover-pop'));
    if (escape || (e.key === 'Enter' && (activation || e.target.closest('input,form,.cmdk')))
        || (e.key === ' ' && activation && !e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        e.stopImmediatePropagation();
    }
}

// The dependency dialog has an existing navigation workflow during the
// confirmed library write. Its progress layer can open a destination picker.
// No editor, task, search, or other command is admitted through that layer.
export function paletteAccess(): 'normal' | 'destinations' | 'blocked' {
    const dialogs = document.querySelectorAll('[role=dialog][data-state=open]:not(.cmdk),.compare-overlay,[role=menu][data-state=open]');
    if (!dialogs.length) return 'normal';
    return dialogs.length === 1 && dialogs[0].matches('.modal-deps[aria-busy=true]')
        && dialogs[0].querySelector('[data-library-write]') ? 'destinations' : 'blocked';
}

export function useShellKeys(togglePalette: () => void, cancelPending: () => void) {
    useLayoutEffect(() => {
        const remember = (e: FocusEvent) => {
            const target = e.target;
            if (!(target instanceof HTMLElement)) return;
            const root = target.closest<HTMLElement>('[data-region]');
            if (root) memory.set(root, target);
        };
        const key = (e: KeyboardEvent) => {
            const target = e.target;
            if (!(target instanceof Element) || e.defaultPrevented || composing(e) || e.altKey || (e.ctrlKey && e.metaKey)) return;
            const mod = (e.ctrlKey || e.metaKey) && !e.shiftKey;
            const k = e.key.toLowerCase();
            if (!mod && e.key !== 'F6' && e.key !== '?' && e.key !== 'Escape') return;
            const popup = target.closest('.filter-popover-pop');
            const blocked = document.querySelector(layer);
            if (mod && k === bindings.search.key && target.closest('[data-region="filter"],.filter-popover-pop')
                && !target.closest('textarea,[contenteditable=true],' + editor) && (!blocked || blocked === popup)
                && available('search')) {
                e.preventDefault();
                if (!e.repeat) invoke('search');
                return;
            }
            if (mod && k === bindings.palette.key && !target.closest(editor) && (paletteAccess() !== 'blocked' || target.closest('.cmdk'))) {
                e.preventDefault();
                if (!e.repeat) togglePalette();
                return;
            }
            if (blocked) return;
            if (mod && k === bindings.save.key && available('save')) {
                e.preventDefault();
                if (!e.repeat) invoke('save');
                return;
            }
            if (e.ctrlKey || e.metaKey || target.closest(editor)) return;
            if (e.key === bindings.regions.key) {
                if (cycle(target, e.shiftKey)) e.preventDefault();
            } else if (e.key === bindings.help.key && !target.closest(typing) && helpEnabled()) {
                e.preventDefault();
                if (!e.repeat) showShortcuts();
            } else if (e.key === 'Escape' && !e.shiftKey) {
                cancelPending();
                if (target.closest('.rail') && matchMedia('(max-width: 768px)').matches) {
                    setRailCollapsed(true);
                    document.querySelector<HTMLElement>('.rail-toggle')?.focus();
                    e.preventDefault();
                } else if (!target.closest(typing) && target.closest('[data-region=detail]') && focusRegion('results', true)) {
                    e.preventDefault();
                }
            }
        };
        document.addEventListener('focusin', remember);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('focusin', remember);
            document.removeEventListener('keydown', key);
        };
    }, [togglePalette, cancelPending]);
}
