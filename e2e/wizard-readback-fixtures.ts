import { makeChannel } from './connector-fixtures.js';
import { DEFAULT_FIXTURES } from './fixtures.js';

export function readbackFixture(expire: boolean) {
    let channel: any = makeChannel('readback-session');
    const libraries = structuredClone(DEFAULT_FIXTURES['GET /codeTemplateLibraries']);
    let saved = false, held = false;
    let graph: any[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    const fixtures = {
        'GET /server/publicSettings': { administratorAutoLogoutIntervalEnabled: true, administratorAutoLogoutIntervalField: '1' },
        'POST /users/_inactivityLogout': () => { events.push('revocation-request'); return { __status: 503, body: 'synthetic remote revocation failure' }; },
        'GET /channels/readback-session': async () => {
            if (saved && !held) {
                held = true;
                events.push('readback-held');
                await gate;
                events.push('readback-released');
                if (!expire) return { __status: 503, body: 'synthetic readback failure' };
            }
            return { channel };
        },
        'PUT /channels/readback-session': (req: any) => { channel = req.postDataJSON().channel; saved = true; events.push('channel-accepted'); return true; },
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /codeTemplateLibraries': () => libraries,
        'POST /codeTemplateLibraries/_bulkUpdate': () => {
            events.push('library-written');
            libraries.list.codeTemplateLibrary[0].enabledChannelIds = { string: [channel.id] } as any;
            return { result: { librariesSuccess: true, overrideNeeded: false } };
        },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (req: any) => { events.push('graph-written'); graph = req.postDataJSON().set.channelDependency; return ''; },
        'POST /channels/readback-session/_deploy': () => { events.push('deployed'); return ''; },
    };
    const count = (event: string) => events.filter(value => value === event).length;
    const writes = () => ({ libraryWrites: count('library-written'), graphWrites: count('graph-written'), deploys: count('deployed') });
    return { fixtures, events, count, writes, release };
}
