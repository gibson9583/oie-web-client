// A started channel with two connector child rows (source + a destination).
export const STATUSES_WITH_CONNECTORS = {
    list: {
        dashboardStatus: [
            {
                channelId: 'c-conn', name: 'Conn Channel', state: 'STARTED', statistics: {},
                childStatuses: {
                    dashboardStatus: [
                        { channelId: 'c-conn', metaDataId: 0, name: 'Source', state: 'STARTED', statistics: {} },
                        { channelId: 'c-conn', metaDataId: 1, name: 'Destination 1', state: 'STARTED', statistics: {} },
                    ],
                },
            },
            { channelId: 'c-stopped', name: 'Demo Stopped', state: 'STOPPED', statistics: {} },
        ],
    },
};
