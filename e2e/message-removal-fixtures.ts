export const CID = 'c-started';
export const MESSAGE_ID = '73';
export const NAMES: Record<number, string> = { 0: 'Source', 2: 'Alerts', 7: 'Archive' };
export const MESSAGE = {
    messageId: MESSAGE_ID, channelId: CID, processed: true,
    // Historical processing order differs from the current connector order.
    connectorMessages: { '@class': 'linked-hash-map', entry: [0, 7, 2].map(metaDataId => ({
        int: metaDataId,
        connectorMessage: {
            metaDataId, connectorName: NAMES[metaDataId],
            status: metaDataId === 0 ? 'TRANSFORMED' : 'SENT',
            raw: { content: `connector-${metaDataId}`, dataType: 'RAW' },
        },
    })) },
};

export function removalFixtures<T>({ remove = () => '', includeSource = true }: { remove?: () => unknown; includeSource?: boolean } = {}) {
    const deletes: T[] = [];
    let searches = 0;
    const message = { ...MESSAGE, connectorMessages: { ...MESSAGE.connectorMessages,
        entry: MESSAGE.connectorMessages.entry.filter(entry => includeSource || entry.int !== 0) } };
    const fixtures = {
        [`GET /channels/${CID}/messages`]: () => {
            searches++;
            return { list: { message: [message] } };
        },
        [`GET /channels/${CID}/messages/count`]: { long: 1 },
        [`GET /channels/${CID}/connectorNames`]: { map: { entry: [0, 2, 7]
            .map(int => ({ int, string: NAMES[int] })) } },
        [`GET /channels/${CID}/metaDataColumns`]: '',
        [`GET /channels/${CID}/messages/${MESSAGE_ID}`]: MESSAGE,
        [`GET /channels/${CID}/messages/${MESSAGE_ID}/attachments`]: '',
        [`DELETE /channels/${CID}/messages/${MESSAGE_ID}`]: (request: T) => {
            deletes.push(request);
            return remove();
        },
    };
    return { fixtures, deletes, searches: () => searches };
}
