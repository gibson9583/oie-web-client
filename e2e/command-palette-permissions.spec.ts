import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

// Exercise both command contracts through the public plugin API: the legacy
// task, additional route prerequisites, and runtime availability must all pass.
async function authorization(page: Page, denied: string[] = []) {
    await page.route('**/webadmin/plugins.json', async route => {
        const response = await route.fetch();
        const manifests = await response.json();
        manifests.push({ id: 'palette-permissions', authorization: true, entry: '/plugins/palette-permissions/entry.js' });
        await route.fulfill({ json: manifests });
    });
    await page.route('**/plugins/palette-permissions/entry.js*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `export function register(p) {
            const state = window.palettePermissions = { denied: ${JSON.stringify(denied)}, available: true, runs: 0 };
            p.setAuthorizationController({ checkTask: (group, task) => !state.denied.includes(group + '/' + task) });
            state.update = (denied, available = true) => {
                state.denied = denied;
                state.available = available;
                p.store.setState('webPlugins', [...p.store.getState('webPlugins')]);
            };
            p.registerCommand({ id: 'open-channel-transformer', label: 'Open channel transformer',
                task: 'doEditChannel', rbac: 'channel',
                permissions: [['view', 'doShowChannel'], ['channelEdit', 'doEditTransformer']],
                visible: () => state.available,
                run: () => { state.runs++; p.router.navigate('/channels/c-started/transformer/0'); }
            });
        }`,
    }));
}

async function update(page: Page, denied: string[], available = true) {
    await page.evaluate(({ denied, available }) => (window as any).palettePermissions.update(denied, available), { denied, available });
}

async function open(page: Page, query = '') {
    await expect(page.getByRole('button', { name: 'Events', exact: true })).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk')).toBeVisible();
    await page.locator('.cmdk-field input').fill(query);
}

test('permission removal requires reselection instead of running the next Settings command', async ({ page }) => {
    await authorization(page);
    await mockEngine(page);
    await page.goto('/events');
    await open(page, '>Settings:');
    await page.keyboard.press('ArrowDown');
    const selected = page.locator('.cmdk-opt[aria-selected="true"]');
    await expect(selected).toContainText('Settings: Administrator');
    await update(page, ['settings_Administrator/doRefresh', 'settings_Administrator/doSave']);
    await expect(page.locator('.cmdk-opt', { hasText: 'Settings: Administrator' })).toHaveCount(0);
    await expect(selected).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/events$/);
    await expect(page.locator('.cmdk')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(selected).toContainText('Settings: Server');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings\?tab=server$/);
});
