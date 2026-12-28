export const CHANNEL_ID = 'rt-channel';

export const FULL_CHANNEL = {
    '@version': '4.6.0', id: CHANNEL_ID, nextMetaDataId: 2, name: 'RT Channel',
    description: 'desc', revision: 3,
    sourceConnector: {
        '@version': '4.6.0', metaDataId: 0, name: 'sourceConnector',
        properties: {
            '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties', '@version': '4.6.0',
            pluginProperties: null,
            sourceConnectorProperties: { '@version': '4.6.0', responseVariable: 'None', respondAfterProcessing: true, processBatch: false, firstResponse: false, processingThreads: 1, queueBufferSize: 1000, resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } } }
        },
        transformer: {
            '@version': '4.6.0',
            elements: { 'com.mirth.connect.plugins.mapper.MapperStep': { '@version': '4.6.0', name: 'Map Patient Id', sequenceNumber: '0', enabled: true, variable: 'patientId', mapping: "msg['PID']['PID.3']['PID.3.1'].toString()", defaultValue: '', replacements: null, scope: 'CHANNEL' } },
            inboundTemplate: '', outboundTemplate: '', inboundDataType: 'HL7V2', outboundDataType: 'HL7V2', inboundProperties: null, outboundProperties: null
        },
        filter: { '@version': '4.6.0', elements: '' },
        transportName: 'Channel Reader', mode: 'SOURCE', enabled: true, waitForPrevious: true
    },
    destinationConnectors: {
        connector: [{
            '@version': '4.6.0', metaDataId: 1, name: 'Send To Downstream',
            properties: { '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties', '@version': '4.6.0', pluginProperties: null, destinationConnectorProperties: { '@version': '4.6.0', queueEnabled: false, sendFirst: false, retryIntervalMillis: 10000, regenerateTemplate: false, retryCount: 0, rotate: false, includeFilterTransformer: false, threadCount: 1, threadAssignmentVariable: null, validateResponse: false, reattachAttachments: true, resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } }, queueBufferSize: 1000 }, channelId: 'none', channelTemplate: '${message.encodedData}' },
            transformer: { '@version': '4.6.0', elements: '', inboundDataType: 'HL7V2', outboundDataType: 'HL7V2', inboundProperties: null, outboundProperties: null },
            responseTransformer: { '@version': '4.6.0', elements: '', inboundDataType: 'HL7V2', outboundDataType: 'HL7V2', inboundProperties: null, outboundProperties: null },
            filter: { '@version': '4.6.0', elements: '' }, transportName: 'Channel Writer', mode: 'DESTINATION', enabled: true, waitForPrevious: true
        }]
    },
    preprocessingScript: 'return message;', postprocessingScript: 'return;', deployScript: 'return;', undeployScript: 'return;',
    properties: { '@version': '4.6.0', clearGlobalChannelMap: true, messageStorageMode: 'DEVELOPMENT', encryptData: false, removeContentOnCompletion: false, removeOnlyFilteredOnCompletion: false, removeAttachmentsOnCompletion: false, storeAttachments: false, metaDataColumns: { metaDataColumn: [{ name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' }] }, attachmentProperties: { '@version': '4.6.0', type: 'None', properties: null }, resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } }, initialState: 'STARTED' },
    exportData: { metadata: { enabled: true, lastModified: { time: 1751000000000, timezone: 'America/New_York' } }, channelTags: null }
};
