export const CID = 'c-started';

// A message with a source (metaDataId 0) and one destination (metaDataId 1),
// in the XStream Map<Integer,ConnectorMessage> wire shape the client decodes.
export const MESSAGE = {
    messageId: '12345',
    channelId: CID,
    serverId: 's1',
    receivedDate: { time: 1700000000000 },
    processed: true,
    connectorMessages: {
        entry: [
            {
                int: 0,
                connectorMessage: {
                    metaDataId: 0,
                    connectorName: 'Source',
                    status: 'RECEIVED',
                    receivedDate: { time: 1700000000000 },
                    raw: { content: 'MSH|^~\\&|SENDER|FAC|RECV|FAC|20231101||ADT^A01|MSG00001|P|2.3' },
                    // An error block, so the Errors tab (and its popout) renders.
                    processingErrorContent: { content: 'DataTypeException: Invalid HL7 message\n\tat com.mirth.connect.plugins.datatypes.hl7v2.HL7v2Serializer' },
                    // Source map (intentionally unsorted) to exercise the Mappings tab's sort.
                    sourceMapContent: { content: { map: { entry: [
                        { string: ['zebra', 'val-z'] },
                        { string: ['alpha', 'val-a'] },
                        { string: ['mango', 'val-m'] }
                    ] } } }
                }
            },
            {
                int: 1,
                connectorMessage: {
                    metaDataId: 1,
                    connectorName: 'HTTP Sender',
                    status: 'SENT',
                    receivedDate: { time: 1700000001000 },
                    sendDate: { time: 1700000002000 },
                    sendAttempts: 1,
                    encoded: { content: '<encoded>payload</encoded>', dataType: 'XML' }
                }
            }
        ]
    }
};

export const MESSAGE_FIXTURES = {
    // Paginated search: the one message on the first batch, empty after.
    [`GET /channels/${CID}/messages`]: (req: any) => {
        const offset = Number(new URL(req.url()).searchParams.get('offset') || 0);
        return { list: { message: offset > 0 ? [] : [MESSAGE] } };
    },
    [`GET /channels/${CID}/messages/count`]: { long: 1 },
    // Connector names map (metaDataId -> name) for the Connector dropdown + dialogs.
    [`GET /channels/${CID}/connectorNames`]: { map: { entry: [
        { int: 0, string: 'Source' },
        { int: 1, string: 'HTTP Sender' }
    ] } },
    [`GET /channels/${CID}/metaDataColumns`]: '',
    // Channel name lookup for the 'Channel Messages - <name>' banner title.
    'GET /channels/idsAndNames': { map: { entry: [{ string: [CID, 'Demo Started'] }] } },
    // Deployed status drives Send Message and stop/remove/restart behavior.
    [`GET /channels/${CID}/status`]: { dashboardStatus: {
        channelId: CID, name: 'Demo Started', state: 'STARTED', statistics: {}, statusType: 'CHANNEL',
        childStatuses: { dashboardStatus: [
            { channelId: CID, metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR' },
            { channelId: CID, metaDataId: 1, name: 'HTTP Sender', statusType: 'DESTINATION_CONNECTOR' },
        ] },
    } },
    // Full message + attachments fetched when a row is selected (detail pane).
    [`GET /channels/${CID}/messages/12345`]: MESSAGE,
    [`GET /channels/${CID}/messages/12345/attachments`]: ''
};

export const attachmentPath = `/channels/${CID}/messages/${MESSAGE.messageId}/attachments`;
