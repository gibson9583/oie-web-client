import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { message } from './message-bulk-fixtures.js';

for (const action of ['Remove Results', 'Reprocess Results']) {
    test(`${action} operation continuation finishes normally`, async ({ page }, testInfo) => {
        let held = false, writes = 0, searches = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const events: string[] = [];
        const scopes: string[][] = [];
        const operation = async (req: any) => {
            scopes.push(new URL(req.url()).searchParams.getAll('includedMetaDataId'));
            writes++; events.push('write-submitted');
            held = true; await gate; events.push('write-released');
            return '';
        };
        await mockEngine(page, {
            'GET /channels/c-started/messages': () => {
                searches++; return { list: { message: Array.from({ length: 21 }, (_, i) => message(100 + i)) } };
            },
            'GET /channels/c-started/messages/count': async (req: any) => {
                scopes.push(new URL(req.url()).searchParams.getAll('includedMetaDataId'));
                events.push('count-submitted');
                return { long: 21 };
            },
            'DELETE /channels/c-started/messages': operation,
            'POST /channels/c-started/messages/_reprocess': operation,
        });
        const confirmAction = async () => {
            if (action === 'Remove Results') {
                const confirm = page.getByRole('dialog', { name: 'Remove Results', exact: true });
                await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
                await confirm.locator('input').fill('REMOVEALL');
                await confirm.getByRole('button', { name: 'OK', exact: true }).click();
            } else {
                await page.getByRole('dialog', { name: 'Reprocessing Options', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
                const confirm = page.getByRole('dialog', { name: 'Reprocess Results', exact: true });
                await confirm.locator('input').fill('REPROCESSALL');
                await confirm.getByRole('button', { name: 'OK', exact: true }).click();
            }
        };
        try {
            await page.goto('/messages/c-started?metaDataId=0');
            await expect(page.getByRole('cell', { name: '100', exact: true })).toBeVisible();
            // Staging Any must leave both count and write scoped to the displayed Source results.
            await page.getByRole('combobox', { name: 'Connector', exact: true }).selectOption('');
            await page.getByRole('button', { name: action, exact: true }).click();
            await confirmAction();
            await expect.poll(() => held).toBe(true);
            release();
            await expect.poll(() => events.some(event => event.endsWith('-released'))).toBe(true);
            await expect.poll(() => writes).toBe(1);
            await expect.poll(() => searches).toBe(2);
            await expect(page.getByRole('dialog')).toHaveCount(0);
            expect(scopes).toEqual(writes ? [['0'], ['0']] : [['0']]);
        } finally {
            release();
            await testInfo.attach('result-lifecycle-observations', {
                body: JSON.stringify({ action, boundary: 'operation', expire: false, writes, searches, events }, null, 2),
                contentType: 'application/json',
            });
        }
    });
}
