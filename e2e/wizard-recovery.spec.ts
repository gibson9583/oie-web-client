import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { readbackFixture } from './wizard-readback-fixtures.js';

test('wizard save stops after idle logout during readback', async ({ page }, testInfo) => {
    await page.clock.install();
    const { fixtures, count, events, release, writes } = readbackFixture(true);
    await mockEngine(page, fixtures);
    try {
        await page.goto('/channels/readback-session/guided');
        await page.locator('.view-body input').first().fill('Readback session boundary');
        await page.getByRole('button', { name: 'Next', exact: true }).click();
        await page.getByRole('checkbox').first().check();
        await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
        await page.getByRole('button', { name: 'Add channel', exact: true }).first().click();
        await page.locator('.modal').getByText('Prerequisite', { exact: true }).click();
        await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
        for (let step = 0; step < 5; step++) await page.getByRole('button', { name: 'Next', exact: true }).click();
        await page.getByRole('main').getByRole('button', { name: 'Save & Deploy', exact: true }).click();
        await expect.poll(() => events.includes('readback-held')).toBe(true);
        await page.clock.fastForward(90_000);
        await expect.poll(() => count('revocation-request')).toBe(1);
        await expect(page.locator('.shell')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        events.push('login-visible');
        release();
        await expect.poll(() => events.includes('readback-released')).toBe(true);
        // Let the rejected response and the callers' async continuations finish.
        await page.waitForTimeout(500);
        expect(writes(), JSON.stringify(events)).toEqual({ libraryWrites: 0, graphWrites: 0, deploys: 0 });
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('.toast-msg')).toHaveCount(0);
        await expect(page).toHaveURL(/\/$/);
    } finally {
        release();
        await testInfo.attach('readback-session-observations', { body: JSON.stringify({ surface: 'wizard', leave: false, expire: true, events }, null, 2), contentType: 'application/json' });
    }
});

test('F08: a lost creation response with cleared metadata columns and description "Recovery description" resumes pending libraries without another create', async ({ page }) => {
    const description = 'Recovery description';
    let channel: any = null, creates = 0, updates = 0, libraryWrites = 0;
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
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /channels/*': () => ({ channel }),
        'PUT /channels/*': () => { updates++; return true; },
        'POST /codeTemplateLibraries/_bulkUpdate': () => {
            libraryWrites++;
            return { result: { librariesSuccess: true, overrideNeeded: false } };
        },
    });
    await page.route('**/api/channels', async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        creates++;
        const singleton = (value: any): any => Array.isArray(value)
            ? value.length === 1 ? singleton(value[0]) : value.map(singleton)
            : value && typeof value === 'object'
                ? Object.fromEntries(Object.entries(value).map(([key, node]) => [key, singleton(node)])) : value;
        channel = singleton(route.request().postDataJSON().channel);
        expect(channel.description).toBe(description);
        expect(channel.properties.metaDataColumns).toEqual({ metaDataColumn: [] });
        channel.properties.metaDataColumns = null;
        channel.revision = 1;
        await gate;
        await route.abort('failed'); // Engine accepted the write; its receipt is lost.
    });
    await page.goto('/channels/new/guided');
    await page.locator('.view-body input').first().fill('Lost receipt');
    await page.getByLabel('Description', { exact: true }).fill(description);
    const next = page.getByRole('button', { name: 'Next', exact: true });
    await next.click();
    await page.getByRole('checkbox').first().check();
    await next.click();
    const metadata = page.locator('.panel').filter({ has: page.getByText('Custom Metadata Columns', { exact: true }) });
    await expect(metadata.locator('button.btn-danger')).not.toHaveCount(0);
    while (await metadata.locator('button.btn-danger').count()) await metadata.locator('button.btn-danger').first().click();
    await expect(metadata).toContainText('No custom columns.');
    for (let step = 0; step < 4; step++) await next.click();
    const create = page.getByRole('main').getByRole('button', { name: 'Create Channel', exact: true });
    await create.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect.poll(() => creates).toBe(1);
    await expect(page.locator('.content-row')).toHaveJSProperty('inert', true);
    release();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Channel save failed');
    expect(libraryWrites).toBe(0);
    expect(await page.evaluate(() => (window as any).submittedLibraries)).toHaveLength(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('main').getByRole('button', { name: 'Create Channel', exact: true }).click();
    await expect(page).toHaveURL(/\/channels$/);
    expect(creates).toBe(1);
    expect(updates).toBe(0);
    expect(libraryWrites).toBe(1);
    const submittedLibraries = await page.evaluate(() => (window as any).submittedLibraries);
    expect(submittedLibraries).toHaveLength(1);
    expect(submittedLibraries[0].list.codeTemplateLibrary).toEqual([
        expect.objectContaining({ id: 'lib-1', enabledChannelIds: { string: [channel.id] } }),
    ]);
});
