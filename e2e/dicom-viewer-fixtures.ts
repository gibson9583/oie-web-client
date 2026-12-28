export const CID = 'c-started';
export const MID = '12345';

export const DICOM_B64 =
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABESUNNAgAAAFVMBADOAAAAAgABAE9C' +
    'AAACAAAAAAECAAIAVUkaADEuMi44NDAuMTAwMDguNS4xLjQuMS4xLjcAAgADAFVJQAAxLjIuODI2LjAuMS4zNjgwMDQzLjguNDk4' +
    'LjI3MzczMDc0MzMyOTc2ODEwNzE0MDUzNzk4NjY5NDcwMDkyNDA4AgAQAFVJFAAxLjIuODQwLjEwMDA4LjEuMi4xAAIAEgBVSRwA' +
    'MS4yLjgyNi4wLjEuMzY4MDA0My44LjQ5OC4xAAIAEwBTSA4AUFlESUNPTSAyLjQuNCAIABYAVUkaADEuMi44NDAuMTAwMDguNS4x' +
    'LjQuMS4xLjcACAAYAFVJQAAxLjIuODI2LjAuMS4zNjgwMDQzLjguNDk4LjI3MzczMDc0MzMyOTc2ODEwNzE0MDUzNzk4NjY5NDcw' +
    'MDkyNDA4CAAgAERBCAAyMDI2MDgzMAgAYABDUwIAT1QIAGQAQ1MEAFNZTiAIADAQTE8KAEUyRSBESUNPTSAQABAAUE4KAEUyRV5W' +
    'SUVXRVIQACAATE8GAEUyRTAwMSAADQBVSUAAMS4yLjgyNi4wLjEuMzY4MDA0My44LjQ5OC42NTA4NDM1MDc3Mzc1NDAwODE5NTUw' +
    'MjM2MTU1NTA1MDQwNTY1NCAADgBVSUAAMS4yLjgyNi4wLjEuMzY4MDA0My44LjQ5OC4xMjI0OTY4NTkyMDMyODE1OTM4ODgyOTIy' +
    'NjIxMzAxOTg3NDE5NCgAAgBVUwIAAQAoAAQAQ1MMAE1PTk9DSFJPTUUyICgACABJUwIAMyAoABAAVVMCABAAKAARAFVTAgAQACgA' +
    'AAFVUwIACAAoAAEBVVMCAAgAKAACAVVTAgAHACgAAwFVUwIAAADgfxAAT0IAAAADAAAAECAwQFBgcICQoLDA0ODwABAgMEBQYHCA' +
    'kKCwwNDg8AAQIDBAUGBwgJCgsMDQ4PAAECAwQFBgcICQoLDA0ODwABAgMEBQYHCAkKCwwNDg8AAQIDBAUGBwgJCgsMDQ4PAAECAw' +
    'QFBgcICQoLDA0ODwABAgMEBQYHCAkKCwwNDg8AAQIDBAUGBwgJCgsMDQ4PAAECAwQFBgcICQoLDA0ODwABAgMEBQYHCAkKCwwNDg' +
    '8AAQIDBAUGBwgJCgsMDQ4PAAECAwQFBgcICQoLDA0ODwABAgMEBQYHCAkKCwwNDg8AAQIDBAUGBwgJCgsMDQ4PAAECAwQFBgcICQ' +
    'oLDA0ODwPExcbHyMnKy8zNzs/AwcLDxMXGx8jJysvMzc7PwMHCw8TFxsfIycrLzM3Oz8DBwsPExcbHyMnKy8zNzs/AwcLDxMXGx8' +
    'jJysvMzc7PwMHCw8TFxsfIycrLzM3Oz8DBwsPExcbHyMnKy8zNzs/AwcLDxMXGx8jJysvMzc7PwMHCw8TFxsfIycrLzM3Oz8DBws' +
    'PExcbHyMnKy8zNzs/AwcLDxMXGx8jJysvMzc7PwMHCw8TFxsfIycrLzM3Oz8DBwsPExcbHyMnKy8zNzs/AwcLDxMXGx8jJysvMzc' +
    '7PwMHCw8TFxsfIycrLzM3Oz8DBwsPExcbHyMnKy8zNzs/AwcLHiImKi4yNjo+AgYKDhIWGh4iJiouMjY6PgIGCg4SFhoeIiYqLjI' +
    '2Oj4CBgoOEhYaHiImKi4yNjo+AgYKDhIWGh4iJiouMjY6PgIGCg4SFhoeIiYqLjI2Oj4CBgoOEhYaHiImKi4yNjo+AgYKDhIWGh4' +
    'iJiouMjY6PgIGCg4SFhoeIiYqLjI2Oj4CBgoOEhYaHiImKi4yNjo+AgYKDhIWGh4iJiouMjY6PgIGCg4SFhoeIiYqLjI2Oj4CBgo' +
    'OEhYaHiImKi4yNjo+AgYKDhIWGh4iJiouMjY6PgIGCg4SFhoeIiYqLjI2Oj4CBgoOEhYaHiImKi4yNjo+AgYKDhIWGg=';

const MESSAGE = {
    messageId: MID,
    channelId: CID,
    receivedDate: { time: 1700000000000 },
    processed: true,
    connectorMessages: {
        entry: [{
            int: 0,
            connectorMessage: {
                metaDataId: 0, connectorName: 'Source', status: 'RECEIVED',
                receivedDate: { time: 1700000000000 },
                raw: { content: 'AAAA', dataType: 'DICOM' }
            }
        }]
    }
};

export const FIXTURES = {
    ['GET /channels/' + CID + '/messages']: { list: { message: [MESSAGE] } },
    ['GET /channels/' + CID + '/messages/count']: { long: 1 },
    ['GET /channels/' + CID + '/connectorNames']: { map: { entry: [{ int: 0, string: 'Source' }] } },
    ['GET /channels/' + CID + '/metaDataColumns']: '',
    'GET /channels/idsAndNames': { map: { entry: [{ string: [CID, 'Demo Started'] }] } },
    ['GET /channels/' + CID + '/messages/' + MID]: MESSAGE,
    ['GET /channels/' + CID + '/messages/' + MID + '/attachments']: {
        list: { attachment: [{ id: 'att-1', type: 'DICOM', encrypt: false }] }
    },
    // Swing getDICOMMessage: the reassembled object, Base64, as text/plain.
    ['POST /channels/' + CID + '/messages/' + MID + '/_getDICOMMessage']: DICOM_B64
};
