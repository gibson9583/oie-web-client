import type * as Monaco from 'monaco-editor';
import type { createCodeEditor } from '@oie/web-ui';
import type { MessageDraftText } from './message-draft-text.js';

// Draft offsets are UTF-16 offsets in LF-normalized text. Resolve positions
// together so multi-caret edits only scan a large message once.
function positionsAt(value: string, offsets: number[]): Monaco.IPosition[] {
    const positions: Monaco.IPosition[] = [];
    let lineNumber = 1, start = 0, newline = value.indexOf('\n');
    for (const { offset, index } of offsets.map((offset, index) => ({ offset, index })).sort((a, b) => a.offset - b.offset)) {
        while (newline >= 0 && newline < offset) {
            lineNumber++;
            start = newline + 1;
            newline = value.indexOf('\n', start);
        }
        positions[index] = { lineNumber, column: offset - start + 1 };
    }
    return positions;
}

export function bindMessageDraftInput(editor: ReturnType<typeof createCodeEditor>, getDraft: () => MessageDraftText | undefined) {
    function replaceSelection(event: Event, text: string) {
        const payload = getDraft();
        if (!payload || !event.cancelable || !text) return;
        const instance = editor.monaco;
        if (instance) {
            const model = instance.getModel();
            const selections = instance.getSelections();
            if (!instance.hasTextFocus() || !model || !selections?.length) return;
            const monaco = (window as Window & { monaco?: typeof Monaco }).monaco;
            if (!monaco) return;
            // The draft uses LF offsets. Monaco's offsets include the model EOL.
            const offset = (position: Monaco.Position) => model.getOffsetAt(position)
                - (position.lineNumber - 1) * (model.getEOL().length - 1);
            const ranges = selections.map(selection => ({
                start: offset(selection.getStartPosition()), end: offset(selection.getEndPosition()), text
            }));
            const caretAdvance = ranges.map(() => 0);
            if (event.type === 'paste') {
                const clipboard = (event as ClipboardEvent).clipboardData;
                // Monaco includes per-selection text and whole-line copy intent
                // alongside the plain text on its own clipboard writes.
                let metadata;
                try { metadata = JSON.parse(clipboard?.getData('vscode-editor-data') || 'null'); }
                catch { /* Other applications may provide only plain text. */ }
                const copied = metadata?.version === 1 ? metadata : null;
                const spread = instance.getOption(monaco.editor.EditorOption.multiCursorPaste) === 'spread';
                const lines = text.replace(/(?:\r\n|[\r\n])$/, '').split(/\r\n|[\r\n]/);
                const pieces = Array.isArray(copied?.multicursorText) && copied.multicursorText.every((part: unknown) => typeof part === 'string')
                    && copied.multicursorText.length === ranges.length ? copied.multicursorText : spread ? lines : [];
                if (ranges.length > 1 && pieces.length === ranges.length) {
                    [...ranges].sort((a, b) => a.start - b.start).forEach((range, i) => { range.text = pieces[i]; });
                } else if (copied?.isFromEmptySelection && instance.getOption(monaco.editor.EditorOption.emptySelectionClipboard)
                    && selections.every(selection => selection.isEmpty()) && /^[^\r\n]*(?:\r\n|[\r\n])$/.test(text)) {
                    selections.forEach((selection, i) => {
                        caretAdvance[i] = selection.startColumn - 1;
                        ranges[i].start -= caretAdvance[i];
                        ranges[i].end = ranges[i].start;
                    });
                }
            }
            const before = model.getValue(monaco.editor.EndOfLinePreference.LF);
            payload.replace(ranges, (start, end, display, carets) => {
                const [from, to] = positionsAt(before, [start, end]);
                const range = monaco.Range.fromPositions(from, to);
                const after = before.slice(0, start) + display + before.slice(end);
                instance.pushUndoStop();
                const applied = instance.executeEdits('message-draft', [{ range, text: display }],
                    positionsAt(after, carets.map((caret, i) => caret + caretAdvance[i]))
                        .map(position => monaco.Selection.fromPositions(position)));
                instance.pushUndoStop();
                if (applied) {
                    event.preventDefault();
                    event.stopPropagation();
                    return { value: after, version: model.getAlternativeVersionId() };
                }
            });
        } else {
            const area = editor.area!;
            if (event.target !== area) return;
            const { selectionStart, selectionEnd } = area;
            payload.replace([{ start: selectionStart, end: selectionEnd, text }], (start, end, display, [caret]) => {
                area.setSelectionRange(start, end);
                if (area.ownerDocument.execCommand('insertText', false, display)) {
                    area.setSelectionRange(caret, caret);
                    event.preventDefault();
                    return { value: area.value, caret };
                }
                area.setSelectionRange(selectionStart, selectionEnd);
            });
        }
    }
    editor.area?.addEventListener('beforeinput', (event: InputEvent) => {
        if (!event.isComposing && ['insertLineBreak', 'insertParagraph'].includes(event.inputType)) {
            replaceSelection(event, '\n');
        }
    });
    editor.el.addEventListener('keydown', (event: KeyboardEvent) => {
        if (editor.monaco && event.key === 'Enter' && !event.isComposing && !event.ctrlKey
            && !event.altKey && !event.shiftKey && !event.metaKey) replaceSelection(event, '\n');
    }, true);
    editor.el.addEventListener('paste', (event: ClipboardEvent) => {
        replaceSelection(event, event.clipboardData?.getData('text/plain') ?? '');
    }, true);
}
