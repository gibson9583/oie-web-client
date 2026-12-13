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
    private applying = false;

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

    // Apply every selection to the original payload, then project the edited
    // span back into the editor. Including the adjacent line boundaries lets the
    // same tokenizer recognize separators formed across any edit boundary.
    replace(ranges: readonly { start: number; end: number; text: string }[],
        apply: (start: number, end: number, display: string, carets: number[]) =>
            { value: string; version?: number; caret?: number } | undefined) {
        const edits = ranges.map((range, order) => ({ ...range, order })).sort((a, b) => a.start - b.start);
        const first = edits[0].start, last = edits[edits.length - 1].end;
        const start = this.previous[first - 1] === '\n' ? first - 1 : first;
        const end = this.previous[last] === '\n' ? last + 1 : last;
        const index = countBreaks(this.previous.slice(0, start));
        let separator = index;
        let cursor = start;
        let raw = '';
        const carets: number[] = [];
        for (const edit of edits) {
            raw += this.previous.slice(cursor, edit.start).replace(/\n/g, () => this.endings[separator++]);
            separator += countBreaks(this.previous.slice(edit.start, edit.end));
            raw += edit.text;
            carets[edit.order] = raw.length;
            cursor = edit.end;
        }
        raw += this.previous.slice(cursor, end).replace(/\n/g, () => this.endings[separator++]);
        // Translate all raw cursor offsets in one pass, including a cursor
        // between the two code units of a newly formed CRLF.
        let extra = 0, nextBreak = 0;
        const separators = [...raw.matchAll(breaks)];
        for (const { order } of edits) {
            const offset = carets[order];
            while (nextBreak < separators.length && separators[nextBreak].index! + separators[nextBreak][0].length <= offset) {
                extra += separators[nextBreak++][0].length - 1;
            }
            carets[order] = start + offset - extra;
        }
        const splice = { index, before: this.endings.slice(index, separator), after: separators.map(match => match[0]) };
        this.applying = true;
        try {
            const result = apply(start, end, raw.replace(breaks, '\n'), carets);
            if (!result) return;
            this.applyBreakEdit(splice, false);
            const next = result.value.replace(breaks, '\n');
            if (result.version === undefined) this.updateTextarea(next, result.caret, splice);
            else {
                this.history.length = this.cursor;
                this.history.push({ version: result.version, ...splice });
                this.cursor++;
                this.latestVersion = result.version;
                this.previous = next;
            }
        } finally { this.applying = false; }
    }

    private replaceBreaks(index: number, removed: number, inserted: string, version?: number) {
        const after = inserted.match(breaks) ?? [];
        if (!removed && !after.length) return;
        const edit = { index, before: this.endings.slice(index, index + removed), after };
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
        if (this.applying) return;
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
                this.replaceBreaks(range.startLineNumber - 1, range.endLineNumber - range.startLineNumber, text, version);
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
        const edit = joined ?? this.replaceBreaks(countBreaks(old.slice(0, start)), countBreaks(before), after);
        this.textareaHistory.length = this.textareaCursor;
        this.textareaHistory.push({ start, before, after, breaks: edit });
        this.textareaCursor++;
        this.previous = next;
    }

    slice(start: number, end: number) {
        let index = countBreaks(this.previous.slice(0, start));
        return this.previous.slice(start, end).replace(/\n/g, () => this.endings[index++]);
    }

    raw(value: string) {
        this.update(value);
        let index = 0;
        return this.bom + this.previous.replace(/\n/g, () => this.endings[index++] ?? '\n');
    }
}
