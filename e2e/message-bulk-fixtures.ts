export const message = (id: number) => ({ messageId: String(id), channelId: 'c-started',
    connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } } });
export const rows = (ids: number[]) => ({ list: { message: ids.map(message) } });
