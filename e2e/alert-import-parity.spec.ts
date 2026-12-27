import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

async function choose(page: any, content: string, format = 'xml') {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Alert', exact: true }).first().click();
    await (await chooser).setFiles({ name: `alerts.${format}`, mimeType: `application/${format}`, buffer: Buffer.from(content) });
}
const alert = (name: string, id = 'foreign-id') => `<alertModel version="4.6.0"><id>${id}</id><name>${name}</name><enabled>true</enabled></alertModel>`;

test('invalid unique alert name warns before explicit Swing overwrite (json, Invalid!)', async ({ page }) => {
    const writes: string[] = [];
    await mockEngine(page, { 'POST /alerts': (request: any) => { writes.push(request.postData()); return ''; } });
    await page.goto('/alerts');
    await expect(page.getByText('Error Alert', { exact: true })).toBeVisible();
    await choose(page, JSON.stringify({ alertModel: { '@version': '4.6.0', id: 'foreign-id', name: 'Invalid!' } }), 'json');
    const dialog = page.getByRole('dialog', { name: 'Import Alert', exact: true });
    await expect(dialog).toContainText('special characters');
    expect(writes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toContain('foreign-id');
    await expect(page.locator('.toast-msg', { hasText: 'Imported 1 alert' })).toBeVisible();
});

test('invalid alert may be renamed; imported names participate in subsequent conflicts', async ({ page }) => {
    const writes: string[] = [];
    await mockEngine(page, { 'POST /alerts': (request: any) => { writes.push(request.postData()); return ''; } });
    await page.goto('/alerts');
    await choose(page, `<list>${alert('Invalid!', 'one')}${alert('Renamed', 'two')}</list>`);
    await page.getByRole('dialog', { name: 'Import Alert', exact: true }).getByRole('button', { name: 'Create New', exact: true }).click();
    const rename = page.getByRole('dialog', { name: 'Import Alert', exact: true });
    await rename.getByRole('textbox').fill('Renamed');
    await rename.getByRole('button', { name: 'OK', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    const conflict = page.getByRole('dialog', { name: 'Import Alert', exact: true });
    await expect(conflict).toContainText('already exists');
    await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[0].match(/<id>(.*?)<\/id>/)?.[1]).toBe(writes[1].match(/<id>(.*?)<\/id>/)?.[1]);
    expect(writes[0]).not.toContain('<id>one</id>');
    expect(writes[1]).not.toContain('<id>two</id>');
});
