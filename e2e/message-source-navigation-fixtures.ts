export const ORIGIN = 'c-started';
export const UPSTREAM = 'c-stopped';
export const ORIGINAL_ID = '12345';
export const LARGE_ID = '9223372036854775807';
export const map = (entry: any[]) => ({ content: { map: { entry } } });
export const singular = (channelId = UPSTREAM, messageId = '42') => map([
    { string: ['sourceChannelId', channelId] },
    { string: 'sourceMessageId', long: messageId },
]);

export function message(channelId: string, messageId: string, sourceMapContent = map([])) {
    return {
        channelId, messageId, processed: true,
        connectorMessages: { entry: [
            { int: 0, connectorMessage: {
                metaDataId: 0, connectorName: 'Source', status: 'RECEIVED', sourceMapContent,
                raw: { content: `Source ${channelId}/${messageId}` },
            } },
            { int: 1, connectorMessage: {
                metaDataId: 1, connectorName: 'HTTP Sender', status: 'SENT', sourceMapContent,
                encoded: { content: `Destination ${channelId}/${messageId}` },
            } },
        ] },
    };
}

interface Read {
    url(): string;
    headers(): Record<string, string>;
}

export function matchingMessages(messages: ReturnType<typeof message>[], request: Read) {
    const url = new URL(request.url());
    const channelId = decodeURIComponent(url.pathname.split('/')[3]);
    const min = url.searchParams.get('minMessageId');
    const max = url.searchParams.get('maxMessageId');
    const text = url.searchParams.get('textSearch');
    return messages.filter(m => m.channelId === channelId
        && (min == null || BigInt(m.messageId) >= BigInt(min))
        && (max == null || BigInt(m.messageId) <= BigInt(max))
        && (!text || `Source ${channelId}/${m.messageId}`.includes(text)))
        .sort((a, b) => BigInt(a.messageId) > BigInt(b.messageId) ? -1 : 1);
}

// Explicit engine fixtures model descending IDs, ranges, counts and paging;
// missing message details fail instead of silently returning fallback data.
export function navigationFixtures(messages: ReturnType<typeof message>[], checkMaximum: (accept: string) => void) {
    return {
        'GET /channels/idsAndNames': { map: { entry: [
            { string: [ORIGIN, 'Origin'] }, { string: [UPSTREAM, 'Upstream'] },
        ] } },
        'GET /channels/*/metaDataColumns': '',
        'GET /channels/*/messages/maxMessageId': (request: Read) => {
            checkMaximum(request.headers().accept);
            return `<long>${matchingMessages(messages, request)[0]?.messageId ?? '0'}</long>`;
        },
        'GET /channels/*/messages/count': (request: Read) => ({ long: matchingMessages(messages, request).length }),
        'GET /channels/*/messages': (request: Read) => {
            const params = new URL(request.url()).searchParams;
            const offset = Number(params.get('offset'));
            const limit = Number(params.get('limit'));
            return { list: { message: matchingMessages(messages, request).slice(offset, offset + limit) } };
        },
        'GET /channels/*/messages/*': (request: Read) => {
            const parts = new URL(request.url()).pathname.split('/');
            return messages.find(m => m.channelId === decodeURIComponent(parts[3]) && m.messageId === parts[5])
                ?? { __status: 404, body: { error: 'Unexpected message detail request' } };
        },
        'GET /channels/*/messages/*/attachments': { list: [] },
    };
}
