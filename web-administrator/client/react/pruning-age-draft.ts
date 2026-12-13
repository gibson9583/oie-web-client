import type { OieObject } from '../core/wire-types.js';

type PruningAge = 'pruneMetaDataDays' | 'pruneContentDays';

// The draft follows the shared working channel across editors. Disabled ages
// remain in the form draft only, since omission on the wire disables pruning.
const drafts = new WeakMap<object, Partial<Record<PruningAge, string>>>();

export function pruningAgeDraft(channel: object, pruning: OieObject) {
    let draft = drafts.get(channel);
    if (!draft) {
        draft = {};
        drafts.set(channel, draft);
    }
    const values = draft;
    const value = (key: PruningAge) => values[key] ?? String(pruning[key] ?? '');
    const setValue = (key: PruningAge, text: string) => {
        values[key] = text;
        // Preserve unfinished input for validation. A valid age stays a Java
        // Integer on the wire even when the user typed leading zeroes.
        const days = Number(text);
        pruning[key] = /^\d+$/.test(text) && Number.isSafeInteger(days) ? days : text;
    };
    const setEnabled = (key: PruningAge, enabled: boolean) => {
        if (enabled) {
            setValue(key, value(key));
        } else {
            values[key] = value(key);
            delete pruning[key];
        }
    };
    return { value, setValue, setEnabled };
}
