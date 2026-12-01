/** Registers a synchronous dirty check and returns its unregister function. */
export declare function registerUnsavedCheck(fn: () => boolean): () => void;
export declare function hasUnsavedWork(): boolean;
