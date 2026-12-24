import { rememberOpener } from './restore-focus.js';
import { leaveEditorRow } from '../core/editor-rows.js';
/*
 * Radix-backed renderer for core/ui.js's modal() factory.
 *
 * core/ui.js is loaded by plugins as a URL module and resolves bare specifiers
 * through the page import map, which has no `react` and no `@radix-ui/*` — so it
 * cannot import them, and its own DOM overlay has to stay as the fallback.
 * Instead the app registers THIS renderer at boot, and every modal() call in the
 * app — all of them, plus confirmDialog/promptDialog/detailModal/errorModal,
 * which are built on it — is rendered by Radix without a call site changing.
 *
 * Radix supplies the focus trap, Escape (including the nested-dialog stack),
 * dismiss-on-outside-click, the portal, and hiding the rest of the app from
 * assistive tech. What this file keeps is the factory's own contract:
 *   - `body`/`title` may be a DOM NODE (built with h()), mounted by ref
 *   - a footer button's onClick may be async, and returning false keeps it open
 *   - onClose fires exactly once, however the dialog was dismissed
 *   - modal() returns synchronously with { close }
 *   - initial focus prefers a form field over the header's Close button, which
 *     is what promptDialog relies on instead of a deferred focus()
 * The class names (.modal-overlay, .modal, .modal-header/-body/-foot) and the
 * overlay > dialog nesting are unchanged, so the existing CSS and every spec
 * that targets them still apply.
 */

import { isValidElement, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { icon } from '@oie/web-ui';

/* ---- the open-dialog store (outside React, since modal() is called from anywhere) ---- */

let dialogs: any[] = [];
let seq = 0;
const listeners = new Set();
const emit = () => { dialogs = dialogs.slice(); listeners.forEach((f: any) => f()); };
const subscribe = (f: any) => { listeners.add(f); return () => listeners.delete(f); };
const snapshot = () => dialogs;

/** modal()'s renderer: pushes a dialog and returns its handle synchronously. */
export function openRadixDialog(opts: any = {}) {
    const id = ++seq;
    let closed = false;
    /* Where focus goes when the dialog closes. Radix's modal Content restores to
       its <Dialog.Trigger>, and these dialogs have none — they are opened from
       code — so without this focus would land nowhere. Captured here, before the
       dialog mounts, which is also what the DOM factory did. */
    const opener = rememberOpener();

    const close = () => {
        if (closed) return;          // idempotent: an outside click and a button can race
        closed = true;
        dialogs = dialogs.filter((d: any) => d.id !== id);
        emit();
        if ((opts as any).onClose) (opts as any).onClose();
    };
    const entry = { id, opts, close, opener, node: null };
    dialogs = dialogs.concat(entry);
    /* Rendered SYNCHRONOUSLY so `el` is a real node by the time this returns.
       Plugins built against the DOM factory do things like
           const h = modal(...); h.el.style.width = '…';
       on the very next line, and an async render would hand them null. */
    try { flushSync(emit); } catch { emit(); }
    return { close, get el() { return entry.node; } };
}

/** Remove session-owned forms and message content when access ends. */
export function closeSessionDialogs() {
    for (const entry of [...dialogs].reverse()) entry.close();
}

/* ---- rendering ---- */

/** Mounts whatever h() produced — a node, a list of them, or plain text. */
function NodeSlot({ content, className, id, inert }: any) {
    const ref = useRef<any>(null);
    useEffect(() => {
        const host = ref.current;
        if (!host || content === null || content === undefined || isValidElement(content)) return undefined;
        for (const part of Array.isArray(content) ? content : [content]) {
            if (part instanceof Node) host.appendChild(part);
            else if (part !== null && part !== undefined) host.append(String(part));
        }
        // Leave the nodes as the caller gave them: detach on unmount rather than
        // destroying them, since some callers reuse a body across opens.
        return () => host.replaceChildren();
    }, [content]);
    return <div ref={ref} className={className} id={id} inert={inert}>{isValidElement(content) ? content : null}</div>;
}

/* core/ui.js's icon() returns a DOM node, so it mounts by ref like everything else. */
function IconSlot({ name }: any) {
    return <span ref={(el: any) => { if (el && !el.firstChild) el.appendChild(icon(name)); }} />;
}

function OneDialog({ entry }: any) {
    const { opts, close, opener } = entry;
    const buttons = opts.buttons || [];
    const contentRef = useRef<any>(null);
    const pendingRef = useRef(false);
    const [pending, setPending] = useState(false);

    return (
        <Dialog.Root open onOpenChange={(open: any) => { if (!open && !pendingRef.current) close(); }}>
            <Dialog.Portal>
                {/* Content nests INSIDE the overlay: that is what the existing
                    `.modal-overlay { display: flex }` centering expects, and it
                    keeps `.modal-overlay` a real ancestor for anything walking up
                    from the dialog. */}
                <Dialog.Overlay className="modal-overlay">
                    <Dialog.Content
                        ref={(node: any) => { contentRef.current = node; entry.node = node; }}
                        className={'modal' + (opts.size ? ' ' + opts.size : '')}
                        /* Radix labels the dialog from its <Title>; `label` is the
                           escape hatch for dialogs whose title is a node, and it
                           has to REPLACE aria-labelledby, not sit beside it. */
                        {...(opts.label ? { 'aria-label': opts.label, 'aria-labelledby': undefined } : null)}
                        aria-describedby={undefined}
                        aria-busy={pending || undefined}
                        onEscapeKeyDown={event => {
                            // Radix handles Escape on document capture, before
                            // Monaco can close an editor widget or consume it.
                            const editor = event.target instanceof Element && event.target.closest('.monaco-editor');
                            if (pendingRef.current || event.repeat || event.isComposing || event.keyCode === 229 ||
                                (editor && editor.querySelector('.suggest-widget.visible,.find-widget.visible,.parameter-hints-widget.visible')))
                                event.preventDefault();
                            else if (contentRef.current?.contains(event.target)) leaveEditorRow(event);
                        }}
                        onInteractOutside={(e: any) => { if (pendingRef.current) e.preventDefault(); }}
                        onCloseAutoFocus={(e: any) => {
                            // preventDefault also suppresses Radix's own restore-to-trigger.
                            e.preventDefault();
                            opener();
                        }}
                        onOpenAutoFocus={(e: any) => {
                            /* Radix would focus the first tabbable, which is the
                               header's Close button. Prefer a form field — that is
                               where the caret belongs in a prompt. */
                            const root = contentRef.current;
                            const primary = opts.focusPrimary && root?.querySelector(':scope > .modal-foot > .btn-primary');
                            // Start on the active row when the first field belongs
                            // to a composite. F2 enters its controls deliberately.
                            const target = primary || root?.querySelector(
                                '[data-active-editor-row], input:not(:disabled,[type=hidden],[tabindex="-1"]), textarea:not(:disabled,[tabindex="-1"]), select:not(:disabled,[tabindex="-1"])');
                            if (!target) return;
                            e.preventDefault();
                            target.focus();
                        }}>
                        <div className="modal-header">
                            <Dialog.Title asChild>
                                <span>{opts.title instanceof Node || Array.isArray(opts.title)
                                    ? <NodeSlot content={opts.title} />
                                    : opts.title}</span>
                            </Dialog.Title>
                            <Dialog.Close asChild>
                                <button className="icon-btn" title="Close" aria-label="Close" disabled={pending}>
                                    <IconSlot name="x" />
                                </button>
                            </Dialog.Close>
                        </div>
                        <NodeSlot content={opts.body} className="modal-body" inert={pending || undefined} />
                        {pending && <div role="status" className="px-4 py-2">Working…</div>}
                        {buttons.length ? (
                            <div className="modal-foot">
                                {buttons.map((btn: any, i: any) => (
                                    <button key={i}
                                        aria-disabled={pending || undefined}
                                        className={'btn' + (btn.primary ? ' btn-primary' : '') + (btn.danger ? ' btn-danger' : '')}
                                        onClick={async () => {
                                            if (pendingRef.current) return;
                                            pendingRef.current = true;
                                            // Same rule as the DOM factory: a handler
                                            // that returns false keeps the dialog open.
                                            try {
                                                const result = btn.onClick ? btn.onClick() : true;
                                                if (result && typeof result.then === 'function') setPending(true);
                                                if (await result !== false) close();
                                            } finally { pendingRef.current = false; setPending(false); }
                                        }}>
                                        {btn.label}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                    </Dialog.Content>
                </Dialog.Overlay>
            </Dialog.Portal>
        </Dialog.Root>
    );
}

/** Mounted once by the app root; renders every open dialog. */
export function DialogHost() {
    const open = useSyncExternalStore(subscribe, snapshot, snapshot);
    return open.map((entry: any) => <OneDialog key={entry.id} entry={entry} />);
}
