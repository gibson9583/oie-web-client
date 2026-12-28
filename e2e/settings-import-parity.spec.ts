import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

const propertyClass = 'com.mirth.connect.util.ConfigurationProperty';
const fixtures = {
    'GET /server/configurationMap': { map: { entry: [
        { string: 'kept', [propertyClass]: { value: 'old', comment: 'old comment' } },
        { string: 'omitted', [propertyClass]: { value: 'remove me', comment: '' } }
    ] } }
};
async function choose(page: any, content: string) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Map', exact: true }).click();
    await (await chooser).setFiles({ name: 'configuration.properties', mimeType: 'text/plain', buffer: Buffer.from(content) });
}

test('configuration map import replaces the draft, drops omitted keys/comments and saves only on request', async ({ page }) => {
    const writes: string[] = [];
    await mockEngine(page, { ...fixtures, 'PUT /server/configurationMap': (request: any) => { writes.push(request.postData()); return ''; } });
    await page.goto('/settings?tab=Configuration%20Map');
    await expect(page.locator('input[value="omitted"]')).toBeVisible();
    await choose(page, 'kept=new\ncolon:value\nescaped\\=key=line\\nnext\ncontinued=one\\\n two\nduplicate=first\nduplicate=second\n');
    const dialog = page.getByRole('dialog', { name: 'Import Configuration Map', exact: true });
    await expect(dialog).toContainText('Existing entries and comments will be replaced');
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.locator('input[value="omitted"]')).toHaveCount(0);
    await expect(page.locator('input[value="old comment"]')).toHaveCount(0);
    await expect(page.locator('input[value="escaped=key"]')).toBeVisible();
    expect(writes).toHaveLength(0);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    const saved = JSON.parse(writes[0]).map.entry;
    expect(saved).toEqual([
        { string: 'colon', [propertyClass]: { value: 'value', comment: '' } },
        { string: 'continued', [propertyClass]: { value: 'onetwo', comment: '' } },
        { string: 'duplicate', [propertyClass]: { value: 'first', comment: '' } },
        { string: 'escaped=key', [propertyClass]: { value: 'line\nnext', comment: '' } },
        { string: 'kept', [propertyClass]: { value: 'new', comment: '' } }
    ]);
    expect(writes[0]).not.toContain('second');
    expect(writes[0]).not.toContain('omitted');
    expect(writes[0]).not.toContain('old comment');
});

test('configuration includes are selected before replacing the draft and preserve file order', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.goto('/settings?tab=Configuration%20Map');
    await expect(page.locator('input[value="omitted"]')).toBeVisible();
    await choose(page, 'first=root\ninclude=sub/child.properties\nshared=after include');
    const include = page.getByRole('dialog', { name: 'Import Included Properties', exact: true });
    await expect(include).toContainText('sub/child.properties');
    await expect(page.locator('input[value="omitted"]')).toBeVisible();
    const chooser = page.waitForEvent('filechooser');
    await include.getByRole('button', { name: 'Select File', exact: true }).click();
    await (await chooser).setFiles({ name: 'child.properties', mimeType: 'text/plain', buffer: Buffer.from('shared=included\nincludeoptional=missing.properties') });
    await expect(include).toContainText('sub/missing.properties');
    await include.getByRole('button', { name: 'Skip', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Configuration Map', exact: true }).getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.locator('input[value="omitted"]')).toHaveCount(0);
    await expect(page.locator('input[value="included"]')).toBeVisible();
    await expect(page.locator('input[value="after include"]')).toHaveCount(0);
});
