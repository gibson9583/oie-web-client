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
    completionScope?: {
        channelId?: string;
        context: string;
    };
    [extra: string]: any;
}
export declare class CodeEditor {
    opts: CodeEditorOptions;
    gutter: HTMLElement;
    area: HTMLTextAreaElement;
    el: HTMLElement;
    /** Set by mountMonaco when the in-place upgrade lands. */
    monaco?: MonacoNs.editor.IStandaloneCodeEditor;
    __maxCleanup?: () => void;
    _lines?: number;
    _tabFocus?: boolean;
    constructor(opts?: CodeEditorOptions);
    handleKey(e: KeyboardEvent): void;
    syncGutter(): void;
    getValue(): string;
    setValue(value: string | null | undefined): void;
    focus(): void;
    dispose(): void;
}
export declare function createCodeEditor(opts?: CodeEditorOptions): CodeEditor;
export declare function setCodeEditorFactory(fn: (opts?: CodeEditorOptions) => CodeEditor): void;
