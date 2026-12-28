export const CID = 'c-started';

// One message with a source (metaDataId 0) and one destination (metaDataId 1),
// in the XStream Map<Integer,ConnectorMessage> wire shape the client decodes.
const MESSAGE = {
    messageId: '12345', channelId: CID, serverId: 's1', receivedDate: { time: 1700000000000 }, processed: true,
    connectorMessages: { entry: [
        { int: 0, connectorMessage: {
            metaDataId: 0, connectorName: 'Source', status: 'RECEIVED', receivedDate: { time: 1700000000000 },
            raw: { content: 'MSH|^~\\&|SENDER|FAC|RECV|FAC|20231101||ADT^A01|MSG00001|P|2.3' }
        } },
        { int: 1, connectorMessage: {
            metaDataId: 1, connectorName: 'HTTP Sender', status: 'SENT', receivedDate: { time: 1700000001000 },
            sendDate: { time: 1700000002000 }, sendAttempts: 1, encoded: { content: '<x/>', dataType: 'XML' }
        } }
    ] }
};

export const FIXTURES = {
    [`GET /channels/${CID}/messages`]: (req: any) => {
        const offset = Number(new URL(req.url()).searchParams.get('offset') || 0);
        return { list: { message: offset > 0 ? [] : [MESSAGE] } };
    },
    [`GET /channels/${CID}/messages/count`]: { long: 1 },
    [`GET /channels/${CID}/connectorNames`]: { map: { entry: [{ int: 0, string: 'Source' }, { int: 1, string: 'HTTP Sender' }] } },
    [`GET /channels/${CID}/metaDataColumns`]: '',
    'GET /channels/idsAndNames': { map: { entry: [{ string: [CID, 'Demo Started'] }] } },
    [`GET /channels/${CID}/messages/12345`]: MESSAGE,
    [`GET /channels/${CID}/messages/12345/attachments`]: ''
};
