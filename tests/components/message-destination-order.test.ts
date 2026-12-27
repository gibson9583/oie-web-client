// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { cell, click, visible } from './message-actions.js';

const CID = 'c-started';
const names: Record<number, string> = {
    0: 'Source', 2: 'Create Dicom message File Writer',
    3: 'Send Dicom message', 4: 'Get Dicom message vars',
};

// OIE 4.6.0's connector-message search orders by CHAIN_ID, ORDER_ID.
// DonkeyMessageController preserves that order in Message's LinkedHashMap,
// and Swing's MessageBrowserTableModel iterates its keys without sorting IDs.
function message(id: number, order: number[], includeSource: boolean) {
    const entries = [0, ...order].map((metaDataId, index) => ({
        int: metaDataId,
        connectorMessage: {
            metaDataId, connectorName: names[metaDataId],
            chainId: index < 3 ? 0 : 1, orderId: index < 3 ? index : 1,
            status: metaDataId === 0 ? 'TRANSFORMED' : 'SENT',
            // Timestamps do not determine processing order (parallel chains).
            receivedDate: { time: 1700000000000 - index },
            encoded: { content: `connector-${metaDataId}`, dataType: 'RAW' },
        },
    }));
    return {
        messageId: id, channelId: CID, processed: true,
        connectorMessages: { '@class': 'linked-hash-map',
            entry: entries.filter(entry => includeSource || entry.int !== 0) },
    };
}

const destinations = () => Array.from(document.querySelectorAll('.msg-table tbody tr.child'));

for (const includeSource of [true, false]) {
    test(`preserves each message's destination order ${includeSource ? 'with' : 'without'} its source`, async () => {
        const messages = [message(25, [4, 2, 3], includeSource), message(24, [2, 3, 4], includeSource)];
        await mountApp(`/messages/${CID}`, { fixtures: {
            [`GET /channels/${CID}/messages`]: { list: { message: messages } },
            [`GET /channels/${CID}/messages/count`]: { long: 2 },
            // Current connector configuration differs from message 25's history.
            [`GET /channels/${CID}/connectorNames`]: { map: { entry: [0, 2, 3, 4]
                .map(int => ({ int, string: names[int] })) } },
            [`GET /channels/${CID}/messages/25`]: messages[0],
            [`GET /channels/${CID}/messages/25/attachments`]: '',
        } });
        const expected = [4, 2, 3, 2, 3, 4].map(id => names[id]);
        const order = () => destinations().map(row => row.querySelector('td:nth-child(3)')?.textContent);
        await waitFor(() => expect(destinations()).toHaveLength(6));
        expect(order()).toEqual(expected);

        fireEvent.click(destinations()[0]);
        expect(destinations()[0].classList.contains('selected')).toBe(true);
        expect((await screen.findByRole('tabpanel', { name: 'Encoded' })).textContent).toContain('connector-4');

        fireEvent.click(screen.getByRole('columnheader', { name: 'Received Date' }));
        expect(order()).toEqual(expected);
        const toggle = () => fireEvent.click(document.querySelector('.msg-table tbody .msg-twisty')!);
        toggle();
        expect(destinations()).toHaveLength(3);
        toggle();
        expect(order()).toEqual(expected);
        await click('Search');
        expect(order()).toEqual(expected);
    });
}

test('a singleton destination and an empty result remain valid', async () => {
    const single = message(25, [4], false);
    let reads = 0;
    await mountApp(`/messages/${CID}`, { fixtures: {
        [`GET /channels/${CID}/messages`]: () => ({ list: { message: reads++ === 0
            ? [{ ...single, connectorMessages: { entry: single.connectorMessages.entry[0] } }] : [] } }),
        [`GET /channels/${CID}/messages/count`]: { long: 1 },
    } });
    expect(isInaccessible(await cell(names[4]))).toBe(false);
    expect(destinations()).toHaveLength(1);
    await click('Search');
    await visible('No messages found');
});
