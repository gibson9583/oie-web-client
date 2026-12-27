export const CID = 'c-started';
export const MESSAGE = { messageId: '987654321', channelId: CID, serverId: 's1', connectorMessages: {} };
const detail = { ...MESSAGE, connectorMessages: {
    entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } },
} };
export const messagePath = `/channels/${CID}/messages`;
export const detailPath = `${messagePath}/${MESSAGE.messageId}`;
export const attachmentFixtures = {
    [`GET ${messagePath}`]: { list: { message: [detail] } },
    [`GET ${detailPath}`]: detail,
    [`GET ${detailPath}/attachments`]: { list: { attachment: [{ id: 'file-1', type: 'application/octet-stream' }] } },
};
export const attachment = { attachment: { content: 'c3ludGhldGlj', type: 'application/octet-stream' } };
