export function channelStatus(channelId: string, name: string, destinationId: number, errors = 1) {
    return {
        channelId, name, statusType: 'CHANNEL', state: 'STARTED',
        childStatuses: { dashboardStatus: [
            { channelId, metaDataId: 0, name: 'Source', statusType: 'SOURCE_CONNECTOR', state: 'STARTED' },
            { channelId, metaDataId: destinationId, name: `${name} destination`, statusType: 'DESTINATION_CONNECTOR', state: 'STARTED',
                statistics: { entry: [
                    { 'com.mirth.connect.donkey.model.message.Status': 'ERROR', long: errors },
                    { 'com.mirth.connect.donkey.model.message.Status': 'SENT', long: 17 }
                ] } },
            { channelId, metaDataId: 12, name: 'Archive', statusType: 'DESTINATION_CONNECTOR', state: 'STARTED' }
        ] }
    };
}
