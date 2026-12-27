// Model the engine's bounded retained history and optional cursor filtering.
export function entry(id: number, message = `Server log entry ${id}`) {
    return { id: String(id), level: 'INFO', category: 'test', lineNumber: '1', message,
        date: { time: 1700000000000 + id, timezone: 'UTC' } };
}
export function logEngine(initial = [entry(10), entry(11)]) {
    const engine = {
        entries: initial,
        calls: [] as Array<{ cursor: number | null; size: number }>,
        read(request: { url(): string }) {
            const query = new URL(request.url()).searchParams;
            const cursor = query.has('lastLogId') ? Number(query.get('lastLogId')) : null;
            const size = Number(query.get('fetchSize') || 100);
            engine.calls.push({ cursor, size });
            return { serverLogItem: engine.entries
                .filter(row => cursor == null || Number(row.id) > cursor)
                .sort((a, b) => Number(b.id) - Number(a.id))
                .slice(0, Math.min(size, 100)).map(row => ({ ...row })) };
        }
    };
    return engine;
}
export function gate() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
}
