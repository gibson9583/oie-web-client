type FieldEvent = { target: EventTarget | null };

export const insertionHint = 'Move the caret with an arrow key or click a field to choose it.';

/** Tab can cross several other fields on the way to a reference list. Only
 * a deliberate caret move, edit or click chooses a new insertion point. */
export function insertionTarget(labelFor: (field: HTMLElement) => string | null, initial = '') {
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
        const name = labelFor(target);
        if (!name) return;
        field = target;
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
        if (!editing || event.target !== field) return;
        editing = false;
        // Monaco owns its cursor independently of its hidden textarea.
        if (field?.closest('.monaco-editor')) return;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
            if (field.selectionStart !== null && field.selectionEnd !== null) {
                range = [field.selectionStart, field.selectionEnd];
            }
        }
    }
    return {
        choose, clear,
        chooseInitial(target: EventTarget | null) {
            if (!field?.isConnected) choose(target);
        },
        statusRef(node: HTMLElement | null) {
            status = node;
            if (field && !field.isConnected) clear();
            else show(label);
        },
        events: {
            onClickCapture: (event: FieldEvent) => choose(event.target),
            onInputCapture: (event: FieldEvent) => choose(event.target),
            onBlurCapture: rememberRange,
            onKeyDownCapture(event: FieldEvent & { key: string; ctrlKey: boolean; metaKey: boolean }) {
                if (event.key === 'Tab') return rememberRange(event);
                if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
                    || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')) choose(event.target);
            }
        },
        resolve() {
            if (field && (!field.isConnected || !labelFor(field))) clear();
            if (range && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) {
                field.setSelectionRange(...range);
            }
            return field;
        }
    };
}
