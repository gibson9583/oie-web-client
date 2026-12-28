export const FIXTURES = {
    'GET /server/settings': {
        serverSettings: {
            environmentName: 'prod-env',
            serverName: 'Primary Engine',
            clearGlobalMap: true,
            smtpHost: 'smtp.example.org',
            smtpSecure: 'tls',
            administratorAutoLogoutIntervalEnabled: true,
            administratorAutoLogoutIntervalField: 10,
            defaultMetaDataColumns: { metaDataColumn: [{ name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' }] }
        }
    },
    'GET /server/channelTags': { set: { channelTag: [
        { id: 'tag-1', name: 'Inbound', channelIds: { string: ['c-started'] }, backgroundColor: { red: 200, green: 150, blue: 120, alpha: 255 } }
    ] } },
    'GET /channels/idsAndNames': { map: { entry: [{ string: ['c-started', 'Demo Started'] }] } },
    'GET /server/configurationMap': { map: { entry: [
        { string: 'db.url', 'com.mirth.connect.util.ConfigurationProperty': { value: 'jdbc:postgresql://db/oie', comment: 'Primary DB' } }
    ] } },
    'GET /databaseTasks': { map: { entry: [
        { string: 'task-1', databaseTask: { id: 'task-1', name: 'Compact tables', description: 'Reclaim disk space', status: 'IDLE' } }
    ] } }
};
