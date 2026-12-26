// A second Node test reporter. Record completed leaves, never the source
// text of a test that might have been skipped or filtered out.
import { relative } from 'node:path';
export default async function* cases(events) {
    for await (const { type, data } of events) {
        if (type !== 'test:pass' || data.skip || data.todo || !data.file) continue;
        yield JSON.stringify([relative(process.cwd(), data.file), data.name]) + '\n';
    }
}
