// Editors normalize line endings and Monaco treats an initial BOM as file metadata.
// Keep those details with the draft, separate from its editable text.
import type { editor } from 'monaco-editor';

const breaks = /\r\n|[\r\n]/g;
const countBreaks = (value: string) => value.match(breaks)?.length ?? 0;

export class MessageDraftText {
    readonly initialText: string;
    private readonly bom: string;
    private readonly initialEndings: string[];
    private endings: string[];
    private previous: string;

    constructor(raw: string) {
        this.bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
        this.initialText = raw.slice(this.bom.length).replace(breaks, '\n');
        this.initialEndings = raw.match(breaks) ?? [];
        this.previous = this.initialText;
        this.endings = this.initialEndings;
    }

    private replaceBreaks(line: number, removed: number, inserted: number) {
        if (removed === inserted) return;
        const style = this.endings[line] ?? this.endings[line - 1] ?? '\n';
        const keep = Math.min(removed, inserted);
        this.endings = this.endings.slice(0, line + keep)
            .concat(Array(inserted - keep).fill(style), this.endings.slice(line + removed));
    }

    update(value: string, changes?: readonly editor.IModelContentChange[], caret?: number) {
        const next = value.replace(/\r\n?/g, '\n');
        if (next === this.previous) return;
        if (next === this.initialText) {
            this.endings = this.initialEndings;
        } else if (changes?.length) {
            // Monaco supplies simultaneous changes from the end of the old model backwards.
            for (const { range, text } of changes) {
                this.replaceBreaks(range.startLineNumber - 1, range.endLineNumber - range.startLineNumber, countBreaks(text));
            }
        } else {
            // A textarea input is one replacement. The post-edit caret disambiguates
            // inserting/deleting an empty line next to another empty line.
            const old = this.previous;
            let start = 0, oldEnd = old.length, newEnd = next.length;
            const limit = Math.min(oldEnd, newEnd, caret ?? newEnd);
            while (start < limit && old[start] === next[start]) start++;
            while (oldEnd > start && newEnd > start && old[oldEnd - 1] === next[newEnd - 1]) { oldEnd--; newEnd--; }
            const removed = countBreaks(old.slice(start, oldEnd));
            const inserted = countBreaks(next.slice(start, newEnd));
            if (removed !== inserted) this.replaceBreaks(countBreaks(old.slice(0, start)), removed, inserted);
        }
        this.previous = next;
    }

    raw(value: string) {
        this.update(value);
        let index = 0;
        return this.bom + this.previous.replace(/\n/g, () => this.endings[index++] ?? '\n');
    }
}
