export const channelId = 'c-started';
export const messageId = '12345';
export const messagesPath = `/channels/${channelId}/messages`;
export const reprocessPath = `${messagesPath}/${messageId}/_reprocess`;
export const entries = [
    { int: 0, string: 'Source' },
    { int: 2, string: 'Succeeded Sender' },
    { int: 7, string: 'Failed Sender' },
];
export const message = {
    messageId, channelId, processed: true,
    connectorMessages: { entry: entries.map(({ int, string }, index) => ({
        int, connectorMessage: { metaDataId: int, connectorName: string, status: ['RECEIVED', 'SENT', 'ERROR'][index] }
    })) },
};

export function withRaw(metaDataId = 0, content = 'input') {
    return { ...message, connectorMessages: { entry: message.connectorMessages.entry.map(entry =>
        entry.int === metaDataId ? { ...entry, connectorMessage: { ...entry.connectorMessage, raw: { content } } } : entry
    ) } };
}

export function status(connectors = entries) {
    return { dashboardStatus: { channelId, statusType: 'CHANNEL', childStatuses: {
        dashboardStatus: connectors.map(({ int, string }) => ({
            channelId, metaDataId: int, name: string, statusType: int === 0 ? 'SOURCE_CONNECTOR' : 'DESTINATION_CONNECTOR'
        }))
    } } };
}
