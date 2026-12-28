// Rendezvous at the exact API boundary, independent of timer resolution.
export function gate() {
    let release!: () => void;
    let entered!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    return { started, release, hold: () => { entered(); return pending; } };
}
