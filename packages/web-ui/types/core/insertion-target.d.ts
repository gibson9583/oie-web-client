import type { editor } from 'monaco-editor';
type FieldEvent = {
    target: EventTarget | null;
};
export declare const insertionHint = "Move the caret with an arrow key or click a field to choose it.";
/** Tab can cross several other fields on the way to a reference list. Only
 * a deliberate caret move, edit or click chooses a new insertion point. */
export declare function insertionTarget(labelFor: (field: HTMLElement) => string | null, initial?: string, fieldFor?: (target: HTMLElement) => HTMLElement): {
    choose: (target: EventTarget | null) => void;
    clear: () => void;
    validate: () => void;
    events: {
        onClickCapture: (event: FieldEvent) => void;
        onInputCapture: (event: FieldEvent) => void;
        onBlurCapture: (event: FieldEvent) => void;
        onKeyDownCapture(event: FieldEvent & {
            key: string;
            ctrlKey: boolean;
            metaKey: boolean;
        }): void;
    };
    chooseInitial(target: EventTarget | null): void;
    statusRef(node: HTMLElement | null): void;
    bind(root: HTMLElement): () => void;
    resolve(): HTMLElement | null;
};
/** Connector code fields are mounted independently and Monaco may replace its
 * inner elements. Remember the editor container and let Monaco own its range. */
export declare function connectorMappingTarget(resolve: (field: HTMLElement) => {
    monaco?: Pick<editor.IStandaloneCodeEditor, 'getRawOptions'>;
    el?: HTMLElement;
} | null): {
    choose: (target: EventTarget | null) => void;
    clear: () => void;
    validate: () => void;
    events: {
        onClickCapture: (event: FieldEvent) => void;
        onInputCapture: (event: FieldEvent) => void;
        onBlurCapture: (event: FieldEvent) => void;
        onKeyDownCapture(event: FieldEvent & {
            key: string;
            ctrlKey: boolean;
            metaKey: boolean;
        }): void;
    };
    chooseInitial(target: EventTarget | null): void;
    statusRef(node: HTMLElement | null): void;
    resolve(): HTMLElement | null;
    bind: (root: HTMLElement) => () => void;
};
export {};
