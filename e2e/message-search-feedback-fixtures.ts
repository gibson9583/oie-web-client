export const CID = 'c-started';
export const PATH = `/channels/${CID}/messages`;
export const message = (id: number, channelId = CID) => ({ messageId: String(id), channelId,
    connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } } });
export const rows = Array.from({ length: 21 }, (_, index) => message(1000 - index));
export const feedbackFixtures = {
    [`GET ${PATH}`]: { list: { message: rows } },
    [`GET ${PATH}/count`]: { long: rows.length },
    'GET /channels/idsAndNames': { map: { entry: [{ string: [CID, 'Demo Started'] }, { string: ['c-stopped', 'Demo Stopped'] }] } },
};
