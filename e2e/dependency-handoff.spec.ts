import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

test('F09: request failure before accepting a reversion preserves wizard intents', async ({ page }) => {
    let channel: any = makeChannel('mixed');
    let graph: any[] = [], failLibrary = true;
    const writes: string[] = [];
    await mockEngine(page, {
        'GET /channels/mixed': () => ({ channel }),
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /channels/mixed': (req: any) => { channel = req.postDataJSON().channel; return true; },
        'POST /codeTemplateLibraries/_bulkUpdate': () => {
            if (failLibrary) { failLibrary = false; return { __status: 503, body: 'Library unavailable' }; }
            writes.push('library'); return { result: { librariesSuccess: true } };
        },
        'PUT /server/channelDependencies': (req: any) => { graph = req.postDataJSON().set.channelDependency; writes.push('graph'); return ''; },
    });
    await page.goto('/channels/mixed/guided');
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await page.getByRole('checkbox').first().check();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).first().click();
    await page.locator('.modal').getByText('Prerequisite', { exact: true }).click();
    await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await page.getByRole('button', { name: 'Set Dependencies', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Channel Dependencies', exact: true });
    await dialog.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await dialog.getByText('Prerequisite', { exact: true }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Save Code Template Libraries', exact: true });
    await confirm.getByRole('button', { name: 'OK', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Library unavailable');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.locator('.toast-msg', { hasText: 'Saved RT mixed' })).toBeVisible();
    expect(writes).toEqual(['library', 'graph']);
    expect(graph).toEqual([{ dependentId: 'mixed', dependencyId: 'root' }]);
});
