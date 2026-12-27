import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

test('dependency refresh carries local intent and external changes through a cancelled classic dialog', async ({ page }) => {
    let channel: any = makeChannel('refresh-intent');
    let graph: any[] = [];
    let graphWrites = 0;
    await mockEngine(page, {
        'GET /channels/refresh-intent': () => ({ channel }),
        'PUT /channels/refresh-intent': (req: any) => { channel = req.postDataJSON().channel; return true; },
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['local', 'Local prerequisite'] }, { string: ['external', 'External prerequisite'] }] } },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (req: any) => { graphWrites++; graph = req.postDataJSON().set.channelDependency; return ''; },
    });
    await page.goto('/channels/refresh-intent/guided');
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).first().click();
    await page.locator('.modal').getByText('Local prerequisite', { exact: true }).click();
    await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
    graph = [{ dependentId: 'refresh-intent', dependencyId: 'external' }];
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await page.getByRole('button', { name: 'Set Dependencies', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Channel Dependencies', exact: true });
    await dialog.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await expect(dialog.getByText('Local prerequisite', { exact: true })).toBeVisible();
    await expect(dialog.getByText('External prerequisite', { exact: true })).toBeVisible();
    await dialog.getByText('Local prerequisite', { exact: true }).click();
    await dialog.getByRole('button', { name: 'Remove', exact: true }).first().click();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await expect(page.getByText('Local prerequisite', { exact: true })).toBeVisible();
    await expect(page.getByText('External prerequisite', { exact: true })).toBeVisible();
    expect(graphWrites).toBe(0);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page).toHaveURL(/\/channels$/);
    expect(graphWrites).toBe(1);
    expect(graph).toEqual([
        { dependentId: 'refresh-intent', dependencyId: 'external' },
        { dependentId: 'refresh-intent', dependencyId: 'local' },
    ]);
});

test('F09: library-only edits stay dirty through both editor switches', async ({ page }) => {
    let channel: any = makeChannel('pending');
    const writes: string[] = [];
    let graph: any[] = [];
    await mockEngine(page, {
        'GET /channels/pending': () => ({ channel }),
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /server/resources': { list: { directoryResourceProperties: [{ id: 'shared-resource', name: 'Shared Resource', type: 'Directory' }] } },
        'PUT /channels/pending': (req: any) => { channel = req.postDataJSON().channel; writes.push('channel'); return true; },
        'POST /codeTemplateLibraries/_bulkUpdate': () => { writes.push('library'); return { result: { librariesSuccess: true, overrideNeeded: false } }; },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (req: any) => {
            writes.push('graph');
            graph = req.postDataJSON().set.channelDependency;
            expect(graph).toEqual([{ dependentId: 'pending', dependencyId: 'root' }]);
            return '';
        },
    });
    await page.goto('/channels/pending/guided');
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await page.getByRole('checkbox').first().check();
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save & Deploy', exact: true })).toBeVisible();
    const closeProtected = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    expect(await closeProtected()).toBe(true);
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved channel', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await page.getByRole('button', { name: 'Set Dependencies', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Channel Dependencies', exact: true });
    await expect(dialog.getByRole('checkbox').first()).toBeChecked();
    await dialog.getByRole('checkbox').first().uncheck(); // Cancel discards only this dialog edit.
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await expect(page.getByRole('checkbox').first()).toBeChecked();
    expect(await closeProtected()).toBe(true);
    // Saving in classic must include related writes retained from the wizard.
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.locator('.toast-msg', { hasText: `Saved ${channel.name}` })).toBeVisible();
    expect(writes).toEqual(['channel', 'library']);
    expect(await closeProtected()).toBe(false);
});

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
