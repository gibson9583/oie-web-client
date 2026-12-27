export const CID = 'c-started';
export const KEY = `oie-meta-search-keys:${CID}:e2e-server-1:1`;
export const KEYS = [
    { column: 'ACCESSION_NUMBER', operator: '=', ignoreCase: true },
    { column: 'FACILITY', operator: 'STARTS WITH', ignoreCase: false },
];
export const COLUMNS = { list: { metaDataColumn: KEYS.map(k => ({ name: k.column, type: 'STRING' })) } };
export const FIXTURES = {
    [`GET /channels/${CID}/metaDataColumns`]: COLUMNS,
    [`GET /channels/${CID}/messages`]: { list: { message: [] } },
};
