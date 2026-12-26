export const panels = [
    { tab: 'Server', path: '/server/settings', failure: 'Save failed:' },
    { tab: 'Administrator', path: '/users/1/preferences/backgroundColor', failure: 'Could not save background color:' },
    { tab: 'Tags', path: '/server/channelTags', failure: 'Save failed:' },
    { tab: 'Configuration Map', path: '/server/configurationMap', failure: 'Save failed:' },
    { tab: 'Resources', path: '/server/resources', failure: 'Save failed:' },
];
export const fixtures = {
    'GET /server/settings': { serverSettings: { serverName: 'Original server' } },
    'GET /server/channelTags': { set: { channelTag: [{ id: 'tag-1', name: 'Original tag', channelIds: { string: [] } }] } },
    'GET /server/configurationMap': { map: { entry: [{ string: 'key', 'com.mirth.connect.util.ConfigurationProperty': { value: 'value', comment: '' } }] } },
    'GET /server/resources': { list: { 'com.mirth.connect.plugins.directoryresource.DirectoryResourceProperties': [{
        id: 'Default Resource', name: 'Default Resource', type: 'Directory', pluginPointName: 'Directory Resource', directory: 'custom-lib',
    }] } },
};
export const serverConfiguration = '<serverConfiguration version="4.6.0"><date>test backup</date></serverConfiguration>';

export const actions = [
    { tab: 'Server', button: 'Restore Config', confirm: 'Restore Server Configuration', accept: 'Restore', path: '/server/configuration', method: 'PUT' },
    { tab: 'Server', button: 'Send Test Email', confirm: 'Send Test Email', accept: 'Send', path: '/server/_testEmail', method: 'POST' },
    { tab: 'Server', button: 'Clear All Statistics', confirm: 'Clear All Statistics', accept: 'Clear', path: '/channels/_clearAllStatistics', method: 'POST' },
    { tab: 'Resources', button: 'Reload Resource', confirm: 'Select an Option', accept: 'Yes', select: 'Default Resource', path: '/server/resources/Default%20Resource/_reload', method: 'POST' },
    { tab: 'Database Tasks', button: 'Run Task', select: 'Compact tables', confirm: 'Run Database Task', accept: 'Run', path: '/databaseTasks/task-1/_run', method: 'POST' },
    { tab: 'Database Tasks', button: 'Cancel Task', select: 'Compact tables', path: '/databaseTasks/task-1/_cancel', method: 'POST' },
];
