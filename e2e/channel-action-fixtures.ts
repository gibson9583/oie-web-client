import { makeChannel } from './connector-fixtures.js';

interface ChannelRequest {
    url(): string;
    postData(): unknown;
    postDataJSON(): any;
}
type Gate = { hold(): Promise<void> };
export type Channel = ReturnType<typeof makeChannel>;

export const invalidScript = 'var invalid = ;';
export const syntaxError = 'Error on line 1: syntax error.';
export const enableBeforeDeploy = 'Enable and save the channel before deploying.';
export const failure = (status: number, error: string) => ({ __status: status, body: { error } });
export const compilerOffline = failure(503, 'Compiler offline');
export const validate = (request: ChannelRequest) => ({ error: request.postData() === invalidScript ? syntaxError : null });

export function holdScriptValidation(script: string, pending: Gate, error: string | null = null) {
    return async (request: ChannelRequest) => {
        if (request.postData() !== script) return { error: null };
        await pending.hold();
        return { error };
    };
}

export function channelFixture(id: string, enabled: boolean, userId?: number) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: userId == null ? { enabled } : { enabled, userId } };
    return channel;
}

export function invalidPlaceholder(channel: Channel) {
    const { '@version': version, id, name, revision, exportData } = channel;
    return {
        '@version': version, id, name, revision, exportData,
        description: 'This channel is invalid. Verify all required extensions are loaded correctly.',
        nextMetaDataId: 1,
        sourceConnector: { filter: {}, transformer: {} },
        destinationConnectors: null
    };
}

export function requestedChannel(channels: Channel[], request: ChannelRequest) {
    const id = new URL(request.url()).pathname.split('/').at(-1);
    return channels.find(channel => channel.id === id);
}

export function channelActions(channels: Channel[], overrides: Record<string, unknown>,
    { beforeDisable, afterDisable, saveOverlap }: {
        beforeDisable?: Record<string, Gate>;
        afterDisable?: Record<string, Gate>;
        saveOverlap?: (submitted: Channel, commit: () => void) => unknown;
    } = {}) {
    const writes: string[] = [];
    const listDeploys: string[][] = [];
    let reads = 0;
    const fixtures = {
        'GET /channels': () => { reads++; return { list: { channel: channels } }; },
        'GET /channels/*': (request: ChannelRequest) => ({ channel: requestedChannel(channels, request) }),
        'PUT /channels/overlap': (request: ChannelRequest) => {
            const submitted = request.postDataJSON().channel;
            writes.push(`save=${submitted.exportData.metadata.enabled}`);
            const commit = () => { Object.assign(requestedChannel(channels, request), submitted); };
            if (saveOverlap) return saveOverlap(submitted, commit);
            commit();
            return true;
        },
        'POST /channels/overlap/_deploy': (request: ChannelRequest) => {
            const debug = new URL(request.url()).searchParams.get('debugOptions');
            writes.push(debug === null ? 'deploy' : `debug=${debug}`);
            return '';
        },
        'POST /channels/_deploy?returnErrors=true': recordDeploys(listDeploys),
        'POST /channels/*/enabled/*': async (request: ChannelRequest) => {
            const [id, , value] = new URL(request.url()).pathname.split('/').slice(-3);
            const enabled = value === 'true';
            if (!enabled && beforeDisable?.[id]) await beforeDisable[id].hold();
            channels.find(channel => channel.id === id).exportData.metadata.enabled = enabled;
            writes.push(`${id}=${enabled}`);
            if (!enabled && afterDisable?.[id]) await afterDisable[id].hold();
            return '';
        },
        ...overrides
    };
    return { fixtures, writes, listDeploys, listReads: () => reads };
}

export function editorFixture(channel: Channel) {
    const path = `/channels/${channel.id}`;
    const enabledWrites: boolean[] = [];
    let deploys = 0;
    const save = (request: ChannelRequest) => {
        channel = request.postDataJSON().channel;
        enabledWrites.push(channel.exportData.metadata.enabled);
        return true;
    };
    const deploy = () => { deploys++; return ''; };
    const routes = { [`GET ${path}`]: () => ({ channel }), [`PUT ${path}`]: save, [`POST ${path}/_deploy`]: deploy };
    return {
        get channel() { return channel; },
        get deploys() { return deploys; },
        enabledWrites, save, deploy, routes,
    };
}

export function onSecondRead(channel: Channel, change: () => void | Promise<void>) {
    let reads = 0;
    return async () => {
        const pending = ++reads === 2 ? change() : undefined;
        const snapshot = structuredClone(channel);
        await pending;
        return { channel: snapshot };
    };
}

export function recordDeploys(deploys: string[][]) {
    return (request: ChannelRequest) => {
        deploys.push(request.postDataJSON().set.string);
        return '';
    };
}
