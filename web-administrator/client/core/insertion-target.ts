import type { editor } from 'monaco-editor';

type FieldEvent = { target: EventTarget | null };

export const insertionHint = 'Move the caret with an arrow key or click a field to choose it.';

/** Tab can cross several other fields on the way to a reference list. Only
 * a deliberate caret move, edit or click chooses a new insertion point. */
export function insertionTarget(labelFor: (field: HTMLElement) => string | null, initial = '',
    fieldFor = (target: HTMLElement) => target) {
    let field: HTMLElement | null = null;
    let status: HTMLElement | null = null;
    let label = initial;
    let range: [number, number] | null = null;
    let editing = false;

    function show(destination: string) {
        label = destination;
        const text = label ? 'Insert into ' + label : 'Choose an insertion field';
        if (status && status.textContent !== text) status.textContent = text;
    }
    function choose(target: EventTarget | null) {
        if (!(target instanceof HTMLElement)) return;
        const control = fieldFor(target);
        const name = labelFor(control);
        if (!name) return;
        field = control;
        range = null;
        editing = true;
        show(name);
    }
    function clear() {
        field = null;
        range = null;
        editing = false;
        show(initial);
    }
    function rememberRange(event: FieldEvent) {
        // Snapshot before Tab moves focus. Passing through a second time
        // may automatically select all the text, so only record real edits.
        if (!editing || !(event.target instanceof HTMLElement) || fieldFor(event.target) !== field) return;
        editing = false;
        // Monaco owns its cursor independently of its hidden textarea.
        if (field?.closest('.monaco-editor')) return;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
            if (field.selectionStart !== null && field.selectionEnd !== null) {
                range = [field.selectionStart, field.selectionEnd];
            }
        }
    }
    function validate() {
        if (field && (!field.isConnected || !labelFor(field))) clear();
    }
    const events = {
        onClickCapture: (event: FieldEvent) => choose(event.target),
        onInputCapture: (event: FieldEvent) => choose(event.target),
        onBlurCapture: rememberRange,
        onKeyDownCapture(event: FieldEvent & { key: string; ctrlKey: boolean; metaKey: boolean }) {
            if (event.key === 'Tab') return rememberRange(event);
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
                || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) choose(event.target);
        }
    };
    return {
        choose, clear, validate, events,
        chooseInitial(target: EventTarget | null) {
            if (!field?.isConnected) choose(target);
        },
        statusRef(node: HTMLElement | null) {
            status = node;
            validate();
            show(label);
        },
        bind(root: HTMLElement) {
            root.addEventListener('click', events.onClickCapture, true);
            root.addEventListener('input', events.onInputCapture, true);
            root.addEventListener('oie:connector-code-edit', events.onInputCapture, true);
            root.addEventListener('blur', events.onBlurCapture, true);
            root.addEventListener('keydown', events.onKeyDownCapture, true);
            return () => {
                root.removeEventListener('click', events.onClickCapture, true);
                root.removeEventListener('input', events.onInputCapture, true);
                root.removeEventListener('oie:connector-code-edit', events.onInputCapture, true);
                root.removeEventListener('blur', events.onBlurCapture, true);
                root.removeEventListener('keydown', events.onKeyDownCapture, true);
            };
        },
        resolve() {
            validate();
            if (range && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
                field.setSelectionRange(...range);
            }
            return field;
        }
    };
}

/** Connector code fields are mounted independently and Monaco may replace its
 * inner elements. Remember the editor container and let Monaco own its range. */
export function connectorMappingTarget(resolve: (field: HTMLElement) => {
    monaco?: Pick<editor.IStandaloneCodeEditor, 'getRawOptions'>;
    el?: HTMLElement;
} | null) {
    const tracker = insertionTarget(field => {
        if (!field.getClientRects().length || field.closest('[inert]')) return null;
        const target = resolve(field);
        if (!target) return null;
        const options = target.monaco?.getRawOptions();
        if (options?.readOnly) return null;
        return options?.ariaLabel || field.getAttribute('aria-label')
            || field.closest('.field')?.querySelector('label')?.textContent || 'selected field';
    }, '', field => field.closest<HTMLElement>('.monaco-editor') ?? field);

    function bind(root: HTMLElement) {
        const unbind = tracker.bind(root);
        const expanded = new Map<HTMLElement, () => void>();
        // Code view moves the editor out of its form. Follow only that editor,
        // so Tab through the overlay controls leaves the chosen field alone.
        const onCodeView = (event: Event) => {
            const { open, origin, editorEl } = (event as CustomEvent).detail ?? {};
            if (!(editorEl instanceof HTMLElement)) return;
            if (open && origin && root.contains(origin)) {
                expanded.set(editorEl, tracker.bind(editorEl));
            } else if (!open && expanded.has(editorEl)) {
                // Escape can reparent a focused textarea without firing blur.
                if (editorEl.contains(document.activeElement)) tracker.events.onBlurCapture({ target: document.activeElement });
                expanded.get(editorEl)!();
                expanded.delete(editorEl);
            }
        };
        document.addEventListener('oie:code-view', onCodeView);
        return () => {
            document.removeEventListener('oie:code-view', onCodeView);
            for (const detach of expanded.values()) detach();
            unbind();
        };
    }
    return { ...tracker, bind };
}
