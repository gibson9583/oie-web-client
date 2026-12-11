// Editors normalize line endings and Monaco treats an initial BOM as file metadata.
// Keep those details with the draft, separate from its editable text.
import type { editor } from 'monaco-editor';

const breaks = /\r\n|[\r\n]/g;
const countBreaks = (value: string) => value.match(breaks)?.length ?? 0;

interface BreakEdit {
    index: number;
    before: string[];
    after: string[];
}

interface TextareaEdit {
    start: number;
    before: string;
    after: string;
    breaks?: BreakEdit;
}

export class MessageDraftText {
    readonly initialText: string;
    private readonly bom: string;
    private endings: string[];
    private previous: string;
    private joining = false;

    // Alternative model versions revisit the same state on undo/redo. Keep only
    // delimiter splices, so ordinary typing adds no history or payload copies.
    private history: (BreakEdit & { version: number })[] = [];
    private cursor = 0;
    private latestVersion = 0;

    private textareaHistory: TextareaEdit[] = [];
    private textareaCursor = 0;

    constructor(raw: string) {
        this.bom = raw.match(/^\uFEFF+/)?.[0] ?? '';
        this.initialText = raw.slice(this.bom.length).replace(breaks, '\n');
        this.previous = this.initialText;
        this.endings = raw.match(breaks) ?? [];
    }

    // Swing inserts literal text. An LF at the start of a line following a
    // lone CR completes that delimiter. Replace the displayed break as part of
    // the same native edit, preserving the editor's caret and undo history.
    joinLineFeed(startLine: number, endLine: number, text: string,
        replace: (display: string) => { value: string; version?: number; caret?: number } | undefined) {
        const index = startLine - 1;
        if (this.endings[index] !== '\r' || !text.startsWith('\n')) return;
        const edit = {
            index,
            before: this.endings.slice(index, endLine),
            after: ('\r' + text).match(breaks)!
        };
        this.joining = true;
        try {
            // A native multiline paste can dispatch several input events. Record
            // the complete replacement once, with its original delimiters.
            const result = replace(text.replace(breaks, '\n'));
            if (!result) return;
            this.applyBreakEdit(edit, false);
            const next = result.value.replace(breaks, '\n');
            if (result.version === undefined) this.updateTextarea(next, result.caret, edit);
            else {
                this.history.length = this.cursor;
                this.history.push({ version: result.version, ...edit });
                this.cursor++;
                this.latestVersion = result.version;
                this.previous = next;
            }
        } finally { this.joining = false; }
    }

    private replaceBreaks(line: number, removed: number, inserted: number, version?: number) {
        if (removed === inserted) return;
        const style = this.endings[line] ?? this.endings[line - 1] ?? '\n';
        const keep = Math.min(removed, inserted);
        const index = line + keep;
        const after = Array<string>(inserted - keep).fill(style);
        const edit = { index, before: this.endings.slice(index, line + removed), after };
        if (version !== undefined) {
            this.history.push({ version, ...edit });
            this.cursor++;
        }
        this.applyBreakEdit(edit, false);
        return edit;
    }

    private applyBreakEdit({ index, before, after }: BreakEdit, undo: boolean) {
        const removed = undo ? after : before;
        this.endings = this.endings.slice(0, index).concat(undo ? before : after, this.endings.slice(index + removed.length));
    }

    // Browsers may group several input events into one undo step. Walk their text
    // splices until we reach the actual value restored by the browser, then replay
    // precisely the corresponding delimiter changes. Redo walks the same path forward.
    private restoreTextarea(next: string, undo: boolean) {
        let cursor = this.textareaCursor;
        let text = this.previous;
        while (undo ? cursor > 0 : cursor < this.textareaHistory.length) {
            const edit = this.textareaHistory[undo ? --cursor : cursor++];
            const removed = undo ? edit.after : edit.before;
            const inserted = undo ? edit.before : edit.after;
            text = text.slice(0, edit.start) + inserted + text.slice(edit.start + removed.length);
            if (text !== next) continue;
            while (this.textareaCursor !== cursor) {
                const step = this.textareaHistory[undo ? --this.textareaCursor : this.textareaCursor++];
                if (step.breaks) this.applyBreakEdit(step.breaks, undo);
            }
            this.previous = next;
            return true;
        }
        return false;
    }

    update(value: string, changes?: readonly editor.IModelContentChange[], caret?: number, version?: number, inputType?: string) {
        if (this.joining) return;
        const next = value.replace(/\r\n?/g, '\n');
        if (version !== undefined) {
            if (version <= this.latestVersion) {
                while (this.cursor > 0 && this.history[this.cursor - 1].version > version) {
                    this.applyBreakEdit(this.history[--this.cursor], true);
                }
                while (this.cursor < this.history.length && this.history[this.cursor].version <= version) {
                    this.applyBreakEdit(this.history[this.cursor++], false);
                }
                this.previous = next;
                return;
            }
            this.history.length = this.cursor;
            this.latestVersion = version;
        }
        if (inputType === 'historyUndo' || inputType === 'historyRedo') {
            if (this.restoreTextarea(next, inputType === 'historyUndo')) return;
        }
        if (next === this.previous) return;
        if (changes?.length) {
            // Monaco supplies simultaneous changes from the end of the old model backwards.
            for (const { range, text } of changes) {
                this.replaceBreaks(range.startLineNumber - 1, range.endLineNumber - range.startLineNumber, countBreaks(text), version);
            }
        } else {
            this.updateTextarea(next, caret);
            return;
        }
        this.previous = next;
    }

    private updateTextarea(next: string, caret?: number, joined?: BreakEdit) {
        const old = this.previous;
        let start = 0, oldEnd = old.length, newEnd = next.length;
        // Bound the unchanged prefix by the edit location even when several
        // identical empty lines occur in a row.
        const limit = Math.min(oldEnd, newEnd, (caret ?? newEnd) - Math.max(0, newEnd - oldEnd));
        while (start < limit && old[start] === next[start]) start++;
        while (oldEnd > start && newEnd > start && old[oldEnd - 1] === next[newEnd - 1]) { oldEnd--; newEnd--; }
        const before = old.slice(start, oldEnd), after = next.slice(start, newEnd);
        const removed = countBreaks(before), inserted = countBreaks(after);
        const edit = joined ?? (removed === inserted ? undefined : this.replaceBreaks(countBreaks(old.slice(0, start)), removed, inserted));
        this.textareaHistory.length = this.textareaCursor;
        this.textareaHistory.push({ start, before, after, breaks: edit });
        this.textareaCursor++;
        this.previous = next;
    }

    raw(value: string) {
        this.update(value);
        let index = 0;
        return this.bom + this.previous.replace(/\n/g, () => this.endings[index++] ?? '\n');
    }
}
