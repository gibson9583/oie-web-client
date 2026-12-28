import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

async function fixture(page: Page) {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await mockEngine(page, { 'GET /webplugins': [] });
    await page.route('**/webadmin/plugins.json', route => route.fulfill({ json: [
        { id: 'settings-rbac-integration', entry: '/plugins/settings-rbac-integration/entry.js' },
    ] }));
    await page.route('**/plugins/settings-rbac-integration/entry.js*', route => route.fulfill({
        contentType: 'application/javascript',
        body: `export function register(p) {
            let allowed = [];
            const records = [];
            const controller = { checkTask: group => !group.startsWith('settings_')
                || allowed.some(label => group === 'settings_' + label) };
            window.settingsRbacIntegration = {
                records,
                allow(labels) { allowed = labels; p.setAuthorizationController(controller); },
            };
            p.setAuthorizationController(controller);
            for (const label of ['Merge A', 'Merge B']) {
                function Panel(ctx) {
                    const React = p.React;
                    const [value, setValue] = React.useState('original');
                    React.useEffect(() => {
                        const record = { id: records.length, label, ctx, calls: 0,
                            edit(value) { setValue(value); ctx.markDirty(); } };
                        records.push(record);
                        record.save = () => {
                            record.calls++;
                            return new Promise(resolve => { record.finish = resolve; }).then(success => {
                                if (success) ctx.markClean();
                                return success;
                            });
                        };
                        ctx.setSave(record.save);
                        ctx.setTasks(label + ' Tasks', [p.ui.taskButton('Save ' + label, 'save', record.save)]);
                        return () => { record.unmounted = true; ctx.setSave(null); };
                    }, []);
                    return React.createElement('input', {
                        'aria-label': label + ' draft', value, onChange: event => setValue(event.target.value),
                    });
                }
                p.registerSettingsPanel({ label, component: Panel });
            }
        }`,
    }));
    await page.goto('/settings?tab=Merge%20A');
    return errors;
}

const draft = (page: Page) => page.getByRole('textbox', { name: 'Merge A draft', exact: true });
const allow = (page: Page, labels: string[]) => page.evaluate(labels => (window as any).settingsRbacIntegration.allow(labels), labels);
const dirty = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const guard = (page: Page) => page.evaluate(async () => {
    const { platform } = await import(String('@oie/web-shell'));
    return platform.store.getState('navGuard') == null ? null : 'installed';
});

test('all-denied Settings mounts no plugin editor and recovers without remounting a surviving draft', async ({ page }) => {
    const errors = await fixture(page);
    await expect(page.getByRole('heading', { name: 'Access denied', exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).settingsRbacIntegration.records.length)).toBe(0);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.locator('.view-tasks button')).toHaveCount(0);
    expect(await dirty(page)).toBe(false);
    expect(await guard(page)).toBeNull();
    await allow(page, ['Merge A']);
    await expect(draft(page)).toHaveValue('original');
    await draft(page).fill('surviving draft');
    await allow(page, ['Merge A', 'Merge B']);
    await expect(page.getByRole('tab', { name: 'Merge B', exact: true })).toBeVisible();
    await expect(draft(page)).toHaveValue('surviving draft');
    expect(await page.evaluate(() => (window as any).settingsRbacIntegration.records.length)).toBe(1);
    expect(await dirty(page)).toBe(true);
    expect(errors).toEqual([]);
});
