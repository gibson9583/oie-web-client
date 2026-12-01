/*
 * Cross-view unsaved-work registry backing the tab-close guard. Views that hold
 * dirty state register a SYNCHRONOUS check alongside their navGuard; the shell's
 * single beforeunload listener consults them. navGuard itself can't serve this:
 * it is async and may open dialogs (forbidden inside beforeunload), and its mere
 * presence doesn't mean anything is dirty. The shell checks committed channel
 * edits through 'editingChannelDirty' and uses this registry for focused drafts
 * that have not reached the channel model yet.
 */

const checks = new Set<() => boolean>();

/** Registers a synchronous dirty check and returns its unregister function. */
export function registerUnsavedCheck(fn: () => boolean): () => void {
    checks.add(fn);
    return () => checks.delete(fn);
}

export function hasUnsavedWork(): boolean {
    for (const fn of checks) {
        try {
            if (fn()) return true;
        } catch {
            // a broken check must never block (or false-positive) the guard
        }
    }
    return false;
}
