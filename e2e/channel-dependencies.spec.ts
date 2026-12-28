import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

async function captureSubmittedLibraries(page: Page) {
    // WebKit's intercepted postData omits multipart Blob contents. Observe
    // the submitted FormData without changing what fetch transmits.
    await page.addInitScript(() => {
        (window as any).submittedLibraries = [];
        const send = window.fetch;
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            if (String(args[0]).includes('/codeTemplateLibraries/_bulkUpdate') && args[1]?.body instanceof FormData) {
                const libraries = args[1].body.get('libraries');
                (window as any).submittedLibraries.push(JSON.parse(typeof libraries === 'string' ? libraries : await (libraries as Blob).text()));
            }
            return send(...args);
        };
    });
}

test('F02: classic overwrites a library conflict like Swing', async ({ page }) => {
    await captureSubmittedLibraries(page);
    let writes = 0;
    let libraries: any[] = [{ '@version': '4.6.0', id: 'shared', name: 'Shared', revision: 1, includeNewChannels: false, codeTemplates: '' }];
    await mockEngine(page, {
        'GET /channels/deps': { channel: makeChannel('deps') },
        'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: libraries } }),
        'POST /codeTemplateLibraries/_bulkUpdate': (req: any) => {
            writes++;
            expect(new URL(req.url()).searchParams.get('override')).toBe(writes === 1 ? 'false' : 'true');
            if (writes === 1) return { result: { overrideNeeded: true, librariesSuccess: false } };
            return { result: { overrideNeeded: false, librariesSuccess: true } };
        },
        'PUT /channels/deps': true,
    });
    await page.goto('/channels/deps/edit');
    await page.getByRole('button', { name: 'Set Dependencies', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Channel Dependencies', exact: true });
    await dialog.getByRole('checkbox').first().check();
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('dialog', { name: 'Save Code Template Libraries', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Code Template Libraries Modified', exact: true });
    await expect(conflict).toBeVisible();
    libraries = [...libraries, { ...libraries[0], id: 'new', name: 'Added during prompt' }];
    await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect(page.locator('.toast-msg', { hasText: 'Code template libraries saved' })).toBeVisible();
    expect(writes).toBe(2);
    const submitted = await page.evaluate(() => (window as any).submittedLibraries);
    expect(submitted).toHaveLength(writes);
    expect(submitted[1].list.codeTemplateLibrary).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'new', name: 'Added during prompt' }),
    ]));
});
