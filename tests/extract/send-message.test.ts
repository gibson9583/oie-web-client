// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { platform } from '@oie/web-shell';
import * as monaco from '../../web-administrator/client/core/monaco.js';
import { openSendMessageDialog } from '../../web-administrator/client/react/views/messages.js';
import { statusXml } from '../../e2e/deployment-status.js';
import { installEngine, type EngineRequest } from '../engine.js';

for (const failure of [
    { name: 'empty response', body: '' },
    { name: 'empty status', body: '<dashboardStatus/>' },
    { name: 'wrong channel', body: statusXml().replaceAll('c-started', 'other') },
    { name: 'wrong child channel', body: statusXml().replace('<dashboardStatus><channelId>c-started</channelId><name>Selected', '<dashboardStatus><channelId>other</channelId><name>Selected') },
    { name: 'malformed destination collection', body: statusXml([], false).replace('<childStatuses></childStatuses>', '<childStatuses>invalid</childStatuses>') },
    { name: 'invalid destination', body: statusXml().replace('<metaDataId>3</metaDataId>', '<metaDataId>invalid</metaDataId>') },
    { name: 'duplicate destination', body: statusXml().replace('<metaDataId>7</metaDataId>', '<metaDataId>3</metaDataId>') },
    { name: 'missing destinations', body: '<dashboardStatus><channelId>c-started</channelId><statusType>CHANNEL</statusType></dashboardStatus>' },
    { name: 'missing name', body: statusXml().replace('<name>Selected</name>', '') },
    { name: 'wrong connector type', body: statusXml().replaceAll('DESTINATION_CONNECTOR', 'CHAIN') },
]) {
    test(`F07: ${failure.name} deployed discovery blocks sending and can be retried`, async () => {
        vi.spyOn(monaco, 'ensureMonaco').mockResolvedValue(null);
        const reads: EngineRequest[] = [], sends: unknown[] = [];
        const requests = await installEngine({
            'GET /channels/c-started/status': (request: EngineRequest) => {
                reads.push(request);
                return reads.length === 1 ? failure.body : statusXml();
            },
            'POST /channels/c-started/messagesWithObj': (request: EngineRequest) => {
                sends.push(request.postDataJSON());
                return { long: 1 };
            }
        });
        const opening = openSendMessageDialog(platform, 'c-started', undefined);
        const error = await screen.findByRole('dialog', { name: 'Unable to Load Destinations' });
        expect(error.textContent).toContain('No message has been sent');
        expect(screen.queryByRole('button', { name: 'Process Message' })).toBeNull();
        expect(reads).toHaveLength(1);
        expect(sends).toHaveLength(0);
        fireEvent.click(within(error).getByRole('button', { name: 'Retry' }));
        await opening;
        expect(error.isConnected).toBe(false);
        const dialog = screen.getByRole('dialog', { name: 'Message' });
        for (const name of ['Selected', 'Excluded']) {
            const row = within(dialog).getByRole('row', { name });
            expect((within(row).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
        }
        expect(reads).toHaveLength(2);
        for (const request of reads) expect(request.headers().accept).toContain('application/xml');
        expect(sends).toHaveLength(0);
        expect(requests.some(request => request.url().includes('/connectorNames'))).toBe(false);
        fireEvent.click(within(dialog).getByText('Close'));
    });
}
