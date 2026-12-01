import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { mockEngine } from './mock.js';

const preventsClose = (page: Page) => page.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

for (const editor of ['edit', 'guided']) {
    test(`JMS name drafts are protected until accepted or discarded in ${editor}`, async ({ page }) => {
        const id = 'jms-property-navigation';
        const route = `/channels/${id}/${editor}`;
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const channel = makeChannel(id, { source: {
            transportName: listener.name,
            properties: {
                ...listener.properties(),
                connectionProperties: { '@class': 'linked-hash-map', entry: [
                    { string: ['brokerURL', 'primary'] }, { string: ['clientID', 'client'] }
                ] }
            }
        } });
        let writes = 0;
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: () => { writes++; return ''; },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        const openSource = async () => {
            await page.evaluate(async path => {
                const routerModule = '/core/router.js';
                const router = await import(routerModule);
                router.navigate(path);
            }, route);
            if (editor === 'guided') await page.locator('.wiz-steps').getByRole('button', { name: 'Source', exact: true }).click();
            else await page.getByRole('tab', { name: 'Source', exact: true }).click();
        };
        const name = page.getByPlaceholder('Name', { exact: true }).first();
        await openSource();
        await expect(name).toHaveValue('brokerURL');
        await name.click();
        await name.fill('CLIENTid');
        expect(await preventsClose(page)).toBe(false);
        await name.fill('renamed');
        await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
        expect(await preventsClose(page)).toBe(true);
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        expect(await preventsClose(page)).toBe(false);

        await name.fill('renamed');
        await expect(name).toBeFocused();
        expect(await preventsClose(page)).toBe(true);
        await page.goBack();
        const unsaved = page.getByRole('dialog', { name: editor === 'guided' ? 'Unsaved channel' : 'Unsaved Changes', exact: true });
        await unsaved.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`${route}$`));
        await expect(name).toHaveValue('renamed');
        expect(await preventsClose(page)).toBe(true);

        await page.goBack();
        await unsaved.getByRole('button', { name: editor === 'guided' ? 'Discard' : "Don't Save", exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(name).toHaveCount(0);
        expect(await preventsClose(page)).toBe(false);
        expect(writes).toBe(0);
        await openSource();
        await expect(name).toHaveValue('brokerURL');

        await name.click();
        await name.fill('kept-on-reload');
        const nativePrompt = page.waitForEvent('dialog');
        await page.evaluate(() => { window.setTimeout(() => window.location.reload()); });
        const prompt = await nativePrompt;
        expect(prompt.type()).toBe('beforeunload');
        await prompt.dismiss();
        await expect(name).toHaveValue('kept-on-reload');
    });
}

for (const tab of ['Source', 'Destinations']) {
    test(`a JMS name draft stays open across channel editor tabs on ${tab}`, async ({ page }) => {
        const id = `jms-property-tabs-${tab.toLowerCase()}`;
        const map = () => ({ '@class': 'linked-hash-map', entry: [
            { string: ['brokerURL', 'primary'] }, { string: ['clientID', 'client'] }
        ] });
        const listener = CASES.find(connector => connector.name === 'JMS Listener')!;
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const channel = makeChannel(id, {
            source: { transportName: listener.name, properties: { ...listener.properties(), connectionProperties: map() } },
            destination: { transportName: sender.name, properties: { ...sender.properties(), connectionProperties: map() } }
        });
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto('/dashboard');
        await page.evaluate(async path => {
            const routerModule = '/core/router.js';
            const router = await import(routerModule);
            router.navigate(path);
        }, `/channels/${id}/edit`);
        const name = page.getByPlaceholder('Name', { exact: true }).first();
        const open = async () => {
            await page.getByRole('tab', { name: tab, exact: true }).click();
            if (tab === 'Destinations') await page.getByRole('cell', { name: sender.name, exact: true }).first().click();
            await expect(name).toBeVisible();
        };
        await open();
        await expect(name).toHaveValue('brokerURL');

        await name.fill('renamed');
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await expect(name).toHaveCount(0);
        expect(await preventsClose(page)).toBe(false);
        await open();
        await expect(name).toHaveValue('renamed');
        expect(await preventsClose(page)).toBe(true);
        await name.press('Escape');
        await expect(name).toHaveValue('brokerURL');
        expect(await preventsClose(page)).toBe(false);

        await name.fill('accepted');
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await open();
        await expect(name).toHaveValue('accepted');
        await name.press('Enter');
        await expect(name).toHaveValue('accepted');
        expect(await preventsClose(page)).toBe(true);
    });
}
