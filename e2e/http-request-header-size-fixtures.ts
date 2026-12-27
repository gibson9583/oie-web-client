import { CASES, makeChannel } from './connector-fixtures.js';

export const key = 'requestHeaderSize';

export function headerFixture(version: string, value?: string) {
    const id = 'http-header-size';
    const properties: Record<string, any> = CASES.find(c => c.name === 'HTTP Listener')!.properties();
    // An older imported channel on a newer engine must still expose the field.
    properties['@version'] = '4.6.0';
    if (value !== undefined) properties[key] = value;
    let stored = makeChannel(id, { source: { transportName: 'HTTP Listener', properties } });
    const state = { writes: [] as any[], fail: false };
    const fixtures = {
        'GET /server/version': version,
        [`GET /channels/${id}`]: () => ({ channel: stored }),
        [`PUT /channels/${id}`]: (request: { postDataJSON(): any }) => {
            const submitted = request.postDataJSON().channel;
            state.writes.push(submitted);
            if (state.fail) return { __status: 503, body: { error: 'Temporary save failure' } };
            stored = structuredClone(submitted);
            return true;
        }
    };
    return { id, state, fixtures };
}
