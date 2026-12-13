import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

const channelId = 'c-started';
const messageId = '12345';
const messagesPath = `/channels/${channelId}/messages`;
const entries = [
    { int: 0, string: 'Source' },
    { int: 2, string: 'Succeeded Sender' },
    { int: 7, string: 'Failed Sender' },
];
const message = {
    messageId, channelId, processed: true,
    connectorMessages: { entry: entries.map(({ int, string }, index) => ({
        int, connectorMessage: { metaDataId: int, connectorName: string, status: ['RECEIVED', 'SENT', 'ERROR'][index] }
    })) },
};

for (const action of ['destination task', 'destination row menu', 'source task', 'destination task with Select All']) {
    test(`reprocessing uses the chosen destinations through the ${action}`, async ({ page }) => {
        const reprocessPath = `${messagesPath}/${messageId}/_reprocess`;
        await mockEngine(page, {
            [`GET ${messagesPath}`]: { list: { message } },
            [`GET ${messagesPath}/${messageId}`]: message,
            [`GET /channels/${channelId}/connectorNames`]: { map: { entry: entries } },
            [`POST ${reprocessPath}`]: '',
        });
        await page.goto(`/messages/${channelId}`);

        const source = action === 'source task';
        const cell = page.getByRole('cell', { name: source ? messageId : 'Failed Sender', exact: true });
        if (action === 'destination row menu') {
            await cell.click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Reprocess Message', exact: true }).click();
        } else {
            await cell.click();
            await page.getByRole('button', { name: 'Reprocess Message', exact: true }).click();
        }

        const dialog = page.getByRole('dialog', { name: 'Reprocessing Options' });
        const succeeded = dialog.getByRole('row').filter({ hasText: 'Succeeded Sender' }).getByRole('checkbox');
        const failed = dialog.getByRole('row').filter({ hasText: 'Failed Sender' }).getByRole('checkbox');
        await expect(failed).toBeChecked();
        await expect(succeeded).toBeChecked({ checked: source });

        const selectAll = action === 'destination task with Select All';
        if (selectAll) await dialog.getByText('Select All', { exact: true }).click();
        const request = page.waitForRequest(req =>
            req.method() === 'POST' && new URL(req.url()).pathname === `/api${reprocessPath}`);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();

        const params = new URL((await request).url()).searchParams;
        const allDestinations = source || selectAll;
        expect(params.get('filterDestinations')).toBe(String(!allDestinations));
        expect(params.getAll('metaDataId')).toEqual(allDestinations ? [] : ['7']);
    });
}
