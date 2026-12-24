/*
 * Lightweight code editor: textarea + synced line-number gutter, tab/indent
 * handling. Dependency-free so the administrator works air-gapped; views and
 * plugins can swap in a richer editor through the platform registry.
 */

import { actionList } from './action-list.js';
import { h } from './ui.js';
import { icon } from './icons.js';
import type * as MonacoNs from 'monaco-editor';

export interface CodeEditorOptions {
    value?: string;
    /** Defaults to Rhino JavaScript. Registered plugin languages load on demand. */
    language?: string;
    readOnly?: boolean;
    minHeight?: string;
    placeholder?: string;
    ariaLabel?: string;
    /** Indentation width; defaults to four. */
    tabSize?: number;
    /** Insert spaces for Tab; defaults to literal tabs. */
    insertSpaces?: boolean;
    /** Let Monaco infer indentation from the initial text (standard editors only). */
    detectIndentation?: boolean;
    /** Disable automatic typing assistance while retaining the chosen indentation. */
    literalInput?: boolean;
    /** Deliver onChange after Monaco has restored the model's undo/redo version. */
    trackUndoVersion?: boolean;
    onChange?(value: string, changes?: readonly MonacoNs.editor.IModelContentChange[], inputType?: string): void;
    /** Corner toggle opening the full-screen code view. */
    maximizable?: boolean;
    popoutable?: boolean;
    popoutTitle?: string;
    /** [[label, insertText]] variables rail, resolved on each code-view open. */
    popoutVars?: Array<[string, string]> | (() => Array<[string, string]>);
    /** This editor's own completion context (Swing's per-editor ContextType): it
        takes the code-template and Reference completion scope while focused. */
    completionScope?: { channelId?: string; context: string };
    [extra: string]: any;
}

function tabModeShortcut(): string {
    return navigator.userAgent.includes('Macintosh') ? 'Ctrl+Shift+M' : 'Ctrl+M';
}

export class CodeEditor {
    opts: CodeEditorOptions;
    gutter: HTMLElement;
    area: HTMLTextAreaElement;
    el: HTMLElement;
    /** Set by mountMonaco when the in-place upgrade lands. */
    monaco?: MonacoNs.editor.IStandaloneCodeEditor;
    __maxCleanup?: () => void;
    _lines?: number;
    _tabFocus?: boolean;
    constructor(opts: CodeEditorOptions = {}) {
        this.opts = opts;
        this.gutter = h('div.ce-gutter', '1');
        this.area = h('textarea.ce-area', {
            spellcheck: 'false',
            readOnly: !!opts.readOnly,
            'aria-label': opts.ariaLabel || opts.popoutTitle || 'Code editor',
            'aria-description': opts.readOnly ? undefined : 'Toggle Tab navigation with ' + tabModeShortcut(),
            placeholder: opts.placeholder || '',
            style: opts.tabSize === undefined ? null : {
                tabSize: String(Number.isInteger(opts.tabSize) && opts.tabSize > 0 ? opts.tabSize : 4)
            }
        }) as HTMLTextAreaElement;
        this.area.value = opts.value ?? '';
        this.el = h('div.ce', { style: opts.minHeight ? { minHeight: opts.minHeight } : null },
            this.gutter, this.area);

        this.area.addEventListener('input', event => {
            this.syncGutter();
            opts.onChange?.(this.getValue(), undefined, (event as InputEvent).inputType);
        });
        this.area.addEventListener('scroll', () => {
            this.gutter.scrollTop = this.area.scrollTop;
        });
        this.area.addEventListener('keydown', (e: KeyboardEvent) => this.handleKey(e));
        this.syncGutter();
    }

    handleKey(e: KeyboardEvent): void {
        if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.metaKey || e.getModifierState('AltGraph')) return;
        if (e.ctrlKey && e.key.toLowerCase() === 'm' && (!e.shiftKey || navigator.userAgent.includes('Macintosh'))) {
            e.preventDefault();
            if (e.repeat) return;
            this._tabFocus = !this._tabFocus;
        } else if (e.ctrlKey) return;
        else if (e.key === 'Tab' && !this.opts.readOnly && !this._tabFocus) {
            e.preventDefault();
            const { selectionStart: start, selectionEnd: end, selectionDirection: direction, value } = this.area;
            const tabSize = Number.isInteger(this.opts.tabSize) && this.opts.tabSize! > 0 ? this.opts.tabSize! : 4;
            const spaces = ' '.repeat(tabSize);
            const indentText = this.opts.insertSpaces ? spaces : '\t';
            let from = start, to = end, text = indentText, caret = start + indentText.length;
            if (e.shiftKey) {
                // Outdent the current line.
                const lineStart = start === 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
                const indent = value.startsWith('\t', lineStart) ? 1 : value.startsWith(spaces, lineStart) ? tabSize : 0;
                if (!indent) return;
                from = lineStart; to = lineStart + indent; text = ''; caret = Math.max(lineStart, start - indent);
            }
            if (value.slice(from, to) === text) {
                this.area.setSelectionRange(caret, caret);
                return;
            }
            let notified = false;
            if (this.opts.literalInput) {
                // Native commands preserve undo; assigning .value does not.
                const doc = this.area.ownerDocument;
                if (doc.activeElement !== this.area) return;
                const onInput = () => { notified = true; };
                this.area.addEventListener('input', onInput);
                this.area.setSelectionRange(from, to);
                try { doc.execCommand(text ? 'insertText' : 'delete', false, text); }
                catch { /* Unsupported commands leave the text/history intact. */ }
                finally { this.area.removeEventListener('input', onInput); }
            } else {
                this.area.value = value.slice(0, from) + text + value.slice(to);
            }
            const changed = this.area.value !== value;
            this.area.setSelectionRange(changed ? caret : start, changed ? caret : end, direction);
            // Some engines omit input for execCommand; never notify twice.
            if (changed && !notified) this.area.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (e.key === 'Enter' && !this.opts.readOnly && !this.opts.literalInput) {
            // Keep the indentation of the previous line.
            const { selectionStart: start, value } = this.area;
            const lineStart = value.lastIndexOf('\n', start - 1) + 1;
            const indent = (value.slice(lineStart).match(/^[\t ]*/) || [''])[0];
            if (indent) {
                e.preventDefault();
                const end = this.area.selectionEnd;
                this.area.value = value.slice(0, start) + '\n' + indent + value.slice(end);
                this.area.selectionStart = this.area.selectionEnd = start + 1 + indent.length;
                this.syncGutter();
                this.opts.onChange && this.opts.onChange(this.getValue());
            }
        }
    }

    syncGutter(): void {
        const lines = this.area.value.split('\n').length;
        if (this._lines === lines) return;
        this._lines = lines;
        const parts: number[] = [];
        for (let i = 1; i <= lines; i++) parts.push(i);
        this.gutter.textContent = parts.join('\n');
    }

    getValue(): string { return this.area.value; }

    setValue(value: string | null | undefined): void {
        this.area.value = value ?? '';
        this.syncGutter();
    }

    focus(): void { this.area.focus(); }

    // No-op for the baseline (its listeners are GC'd with the DOM); Monaco
    // overrides editor.dispose to release its model/listeners/timer.
    dispose(): void {}
}

/* Insert text into an editor at the cursor — Monaco when upgraded, else the
 * baseline textarea. Used by the code-view variables rail. */
function insertAtCursor(editor: { monaco?: MonacoNs.editor.IStandaloneCodeEditor; area?: HTMLTextAreaElement }, text: string): void {
    if (editor.monaco) {
        const inst = editor.monaco;
        const pos = inst.getPosition()!;
        const Range = (window as any).monaco.Range;
        inst.executeEdits('code-view-var', [{
            range: new Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
            text, forceMoveMarkers: true
        }]);
        inst.focus();
        return;
    }
    const area = editor.area;
    if (!area) return;
    const start = area.selectionStart ?? area.value.length;
    const end = area.selectionEnd ?? start;
    area.value = area.value.slice(0, start) + text + area.value.slice(end);
    area.selectionStart = area.selectionEnd = start + text.length;
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.focus();
}

/* Optional code-view toggle (opts.maximizable or opts.popoutable), top-right of
 * the editor: a dedicated full-screen writing surface appended to document.body.
 * It covers the whole viewport with a header (obvious "Back" button + title,
 * opts.popoutTitle) and, when opts.popoutVars ([[label, insertText]]) is provided
 * and the editor is editable, a variables reference rail on the right — click
 * inserts at the cursor; drag inserts at the drop point (Monaco's native drop is
 * bypassed, since it snippet-escapes ${...}). The editor element itself is
 * REPARENTED into the overlay and restored on close, so Monaco state (undo stack,
 * cursor, unsaved text) survives. Esc or Back returns to the form.
 *
 * The corner button is a child of editor.el; mountMonaco re-appends it after
 * wiping the shell for the Monaco host, so it survives the in-place upgrade. */
function attachCodeView(editor: CodeEditor, opts: CodeEditorOptions): void {
    const el = editor.el;
    let open = false;
    let overlay: HTMLElement | null = null;
    let placeholder: Comment | null = null;
    let dragToken: string | null = null;
    // Bubble inside this overlay. Monaco and nested menus get first claim.
    const onKey = (e: KeyboardEvent) => {
        // Safari uses Option+Tab to include controls skipped by plain Tab.
        if (!overlay || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey
            || (e.altKey && e.key !== 'Tab')) return;
        if (e.key === 'Escape' && !e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) set(false);
        } else if (e.key === 'Tab') {
            const stops = [...overlay.querySelectorAll<HTMLElement>('a[href],button,input,textarea,select,[tabindex]')]
                .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && !node.closest('[inert]') && node.getClientRects().length);
            if (stops.length && document.activeElement === (e.shiftKey ? stops[0] : stops.at(-1))) {
                e.preventDefault();
                (e.shiftKey ? stops.at(-1)! : stops[0]).focus();
            }
        }
    };

    const popBtn = h('button.ce-max-btn.ce-pop-btn', { type: 'button', title: 'Open code view' }, icon('popout'));

    function insertAtDrop(e: DragEvent, token: string): void {
        if (editor.monaco) {
            const inst = editor.monaco;
            let pos = inst.getPosition()!;
            if (inst.getTargetAtClientPoint) {
                const tgt = inst.getTargetAtClientPoint(e.clientX, e.clientY);
                if (tgt && tgt.position) pos = tgt.position;
            }
            const Range = (window as any).monaco.Range;
            inst.executeEdits('code-view-var', [{
                range: new Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
                text: token, forceMoveMarkers: true
            }]);
            inst.focus();
            return;
        }
        insertAtCursor(editor, token);
    }

    function buildVarsRail(): HTMLElement | null {
        const vars = typeof opts.popoutVars === 'function' ? opts.popoutVars() : opts.popoutVars;
        if (!Array.isArray(vars) || vars.length === 0 || opts.readOnly) return null;
        const list = h('div.ce-popout-vars-list');
        for (const [label, token] of vars) {
            list.appendChild(h('button.ce-popout-var', { type: 'button', class: 'block w-full text-left border-0 bg-transparent',
                title: token,
                draggable: 'true',
                onClick: () => insertAtCursor(editor, token),
                onDragstart: (e: DragEvent) => {
                    dragToken = token;
                    e.dataTransfer!.effectAllowed = 'copy';
                    e.dataTransfer!.setData('text/plain', token);
                },
                onDragend: () => { dragToken = null; }
            }, label));
        }
        actionList(list);
        return h('div.ce-popout-vars',
            h('div.ce-popout-vars-head', 'Variables'),
            list,
            h('div.ce-popout-vars-hint', 'Use arrows to browse, Enter to insert, or drag.'));
    }

    // Drag insertion. Monaco swallows/escapes native text drops, so the overlay
    // intercepts the drop over the editor and inserts the token itself.
    function onOverlayDragOver(e: DragEvent): void {
        const carrying = dragToken
            || (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('text/plain'));
        if (!carrying) return;
        if (el.contains(e.target as Node)) { e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; }
    }
    function onOverlayDrop(e: DragEvent, token: string | undefined): void {
        dragToken = null;
        if (token == null || !el.contains(e.target as Node)) return;
        e.preventDefault();
        e.stopPropagation();
        if (!token) return;
        insertAtDrop(e, token);
    }

    function openCodeView(): void {
        const origin = el.parentNode;
        placeholder = document.createComment('ce-code-view');
        el.parentNode!.insertBefore(placeholder, el);
        const slot = h('div.ce-popout-slot');
        slot.appendChild(el);
        el.classList.add('ce-popout');
        const body = h('div.ce-popout-body', slot);
        const rail = buildVarsRail();
        if (rail) body.appendChild(rail);
        overlay = h('div.ce-popout-overlay', { role: 'dialog', 'aria-modal': 'true', 'data-state': 'open',
            'aria-label': String(opts.popoutTitle || 'Code editor'), onKeydown: onKey },
            h('div.ce-popout-head',
                h('button.btn', { type: 'button', onClick: () => set(false) }, icon('chevL'), 'Back'),
                h('div.ce-popout-title', String(opts.popoutTitle || 'Code editor')),
                h('div.ce-popout-esc', opts.readOnly ? 'Esc closes' : tabModeShortcut() + ' toggles Tab navigation · Esc closes')),
            body);
        // A host supplying its own panel can resolve the dragged text at release.
        const detail = { open: true, overlay, body, editorEl: el, origin,
            getDropText: (event: DragEvent) => dragToken || event.dataTransfer?.getData('text/plain') || undefined };
        // Capture-phase so the insert wins over Monaco's own dnd handling.
        if (!opts.readOnly) {
            overlay.addEventListener('dragover', onOverlayDragOver, true);
            overlay.addEventListener('drop', event => onOverlayDrop(event, detail.getDropText(event)), true);
        }
        document.body.appendChild(overlay);
        // Host views can react (e.g. the transformer editor moves its full
        // Reference / Message Templates / Message Trees panel into the view).
        // `origin` is where the editor came from, since el itself has moved.
        document.dispatchEvent(new CustomEvent('oie:code-view', { detail }));
        if (editor.monaco) editor.monaco.layout();
        // Read-only Monaco can consume Escape even without an active edit.
        // Start at Back, with Tab entering the preview for reading/selection.
        if (opts.readOnly) overlay.querySelector<HTMLButtonElement>('.ce-popout-head button')?.focus();
        else editor.focus && editor.focus();
    }

    function closeCodeView(restoreFocus = true): void {
        document.dispatchEvent(new CustomEvent('oie:code-view', { detail: { open: false, editorEl: el } }));
        el.classList.remove('ce-popout');
        if (placeholder && placeholder.parentNode) {
            placeholder.parentNode.insertBefore(el, placeholder);
            placeholder.remove();
        }
        placeholder = null;
        if (overlay) overlay.remove();
        overlay = null;
        if (editor.monaco) editor.monaco.layout();
        if (restoreFocus && popBtn.isConnected) popBtn.focus();
    }

    function set(next: boolean): void {
        if (next === open) return;
        open = next;
        popBtn.replaceChildren(icon(open ? 'minimize' : 'popout'));
        popBtn.title = open ? 'Close code view (Esc)' : 'Open code view';
        if (open) {
            openCodeView();
        } else {
            closeCodeView();
        }
        if (editor.monaco) editor.monaco.layout();   // automaticLayout also catches it
    }
    popBtn.addEventListener('click', () => set(!open));
    el.appendChild(popBtn);
    editor.__maxCleanup = () => {
        if (open) { open = false; closeCodeView(false); }
    };
    // Cover the air-gapped (no-Monaco) path; the Monaco path cleans up in its own
    // dispose record (which replaces editor.dispose on upgrade).
    const baseDispose = editor.dispose.bind(editor);
    editor.dispose = () => { editor.__maxCleanup!(); baseDispose(); };
}

/**
 * Factory used across the app. The default creates the dependency-free
 * editor immediately and upgrades it in place to Monaco (locally served, with
 * Rhino-aware highlighting) when available — air-gapped installs simply keep
 * the baseline editor. Plugins may replace the factory entirely via
 * platform.setCodeEditorFactory().
 */
import { ensureMonaco, mountMonaco } from './monaco.js';

let factory: (opts?: CodeEditorOptions) => CodeEditor = (opts = {}) => {
    const editor = new CodeEditor(opts);
    if (opts.maximizable || opts.popoutable) attachCodeView(editor, opts);
    let disposed = false, edited = false;
    // Keep native undo history and explicit Tab navigation choices until remount.
    if (opts.literalInput) editor.area.addEventListener('input', () => { edited = true; }, { once: true });
    const dispose = editor.dispose.bind(editor);
    editor.dispose = () => { disposed = true; dispose(); };
    ensureMonaco(opts.language).then((monaco) => {
        if (!monaco || disposed || edited || editor._tabFocus !== undefined) return;
        try { mountMonaco(monaco, editor, opts); }
        catch (e) { console.warn('[codeeditor] Monaco upgrade failed:', e); }
    });
    return editor;
};

export function createCodeEditor(opts?: CodeEditorOptions): CodeEditor { return factory(opts); }
export function setCodeEditorFactory(fn: (opts?: CodeEditorOptions) => CodeEditor): void { factory = fn; }
