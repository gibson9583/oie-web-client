export const CHANNEL_ID = 'test-channel';

/* A realistic full channel: '@version'/'@class' present, id/name/revision, a
   source connector with a filter + a transformer carrying one Mapper step, one
   destination connector with its own filter/transformer/response, and channel
   properties (message storage, attachment handler, initial state). */
export const FULL_CHANNEL: any = {
    '@version': '4.6.0',
    id: CHANNEL_ID,
    nextMetaDataId: 2,
    name: 'Round Trip Channel',
    description: 'A full channel used to exercise the editor.',
    revision: 3,
    sourceConnector: {
        '@version': '4.6.0',
        metaDataId: 0,
        name: 'sourceConnector',
        properties: {
            '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties',
            '@version': '4.6.0',
            pluginProperties: null,
            sourceConnectorProperties: {
                '@version': '4.6.0',
                responseVariable: 'None',
                respondAfterProcessing: true,
                processBatch: false,
                firstResponse: false,
                processingThreads: 1,
                queueBufferSize: 1000,
                resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } }
            }
        },
        transformer: {
            '@version': '4.6.0',
            elements: {
                'com.mirth.connect.plugins.mapper.MapperStep': {
                    '@version': '4.6.0',
                    name: 'Map Patient Id',
                    sequenceNumber: '0',
                    enabled: true,
                    variable: 'patientId',
                    mapping: "msg['PID']['PID.3']['PID.3.1'].toString()",
                    defaultValue: '',
                    replacements: null,
                    scope: 'CHANNEL'
                }
            },
            inboundTemplate: '',
            outboundTemplate: '',
            inboundDataType: 'HL7V2',
            outboundDataType: 'HL7V2',
            inboundProperties: null,
            outboundProperties: null
        },
        filter: {
            '@version': '4.6.0',
            elements: ''
        },
        transportName: 'Channel Reader',
        mode: 'SOURCE',
        enabled: true,
        waitForPrevious: true
    },
    destinationConnectors: {
        connector: [
            {
                '@version': '4.6.0',
                metaDataId: 1,
                name: 'Send To Downstream',
                properties: {
                    '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties',
                    '@version': '4.6.0',
                    pluginProperties: null,
                    destinationConnectorProperties: {
                        '@version': '4.6.0',
                        queueEnabled: false,
                        sendFirst: false,
                        retryIntervalMillis: 10000,
                        regenerateTemplate: false,
                        retryCount: 0,
                        rotate: false,
                        includeFilterTransformer: false,
                        threadCount: 1,
                        threadAssignmentVariable: null,
                        validateResponse: false,
                        reattachAttachments: true,
                        resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } },
                        queueBufferSize: 1000
                    },
                    channelId: 'none',
                    channelTemplate: '${message.encodedData}'
                },
                transformer: {
                    '@version': '4.6.0', elements: '',
                    inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
                    inboundProperties: null, outboundProperties: null
                },
                responseTransformer: {
                    '@version': '4.6.0', elements: '',
                    inboundDataType: 'HL7V2', outboundDataType: 'HL7V2',
                    inboundProperties: null, outboundProperties: null
                },
                filter: { '@version': '4.6.0', elements: '' },
                transportName: 'Channel Writer',
                mode: 'DESTINATION',
                enabled: true,
                waitForPrevious: true
            }
        ]
    },
    preprocessingScript: '// preprocessor\nreturn message;',
    postprocessingScript: '// postprocessor\nreturn;',
    deployScript: '// deploy\nreturn;',
    undeployScript: '// undeploy\nreturn;',
    properties: {
        '@version': '4.6.0',
        clearGlobalChannelMap: true,
        messageStorageMode: 'DEVELOPMENT',
        encryptData: false,
        removeContentOnCompletion: false,
        removeOnlyFilteredOnCompletion: false,
        removeAttachmentsOnCompletion: false,
        storeAttachments: false,
        metaDataColumns: { metaDataColumn: [{ name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' }] },
        attachmentProperties: { '@version': '4.6.0', type: 'None', properties: null },
        resourceIds: { '@class': 'linked-hash-map', entry: { string: ['Default Resource', '[Default Resource]'] } },
        initialState: 'STARTED'
    },
    exportData: {
        metadata: { enabled: true, lastModified: { time: 1700000000000, timezone: 'UTC' }, pruningSettings: { archiveEnabled: true } }
    }
};

export const CHANNEL_FIXTURES = {
    [`GET /channels/${CHANNEL_ID}`]: { channel: FULL_CHANNEL },
    // Save round-trip targets — accept + no-op (the spec asserts UI, not the save).
    [`PUT /channels/${CHANNEL_ID}`]: true,
    'POST /channels': true,
};

export const CUSTOM_RESPONSE_RULE = 'com.example.responses.CustomRule';
export const customResponseFixtures = (handler: any) => ({
    'POST /extensions/websupport/elements/_responseVariables': handler,
    'POST /elements/_responseVariables': handler,
});
export function customResponseChannel() {
    const channel = structuredClone(FULL_CHANNEL);
    channel.sourceConnector.filter.elements = {
        [CUSTOM_RESPONSE_RULE]: {
            '@version': '4.6.0', name: 'Custom response', sequenceNumber: '0', enabled: true,
            responseKey: 'customAck',
        },
    };
    return channel;
}
