/** Registers a synchronous dirty check and an optional draft commit for an explicit save. */
export declare function registerUnsavedCheck(fn: () => boolean, commit?: () => void): () => void;
export declare function commitPendingEdits(): void;
export declare function hasUnsavedWork(): boolean;
