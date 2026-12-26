import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, findNullSchemeProperties, makeChannel } from './connector-fixtures.js';

const asArray = (v: any) => (Array.isArray(v) ? v : v == null ? [] : [v]);

/*
 * Switching Method INSIDE the panel and saving immediately must also omit
 * schemeProperties for FILE/WEBDAV. The load-time cleanup the tests above
 * exercise doesn't run here: a scheme change only repaints the form, so if the
 * change handler writes schemeProperties:null, only tabbing away and back
 * (a remount) would heal the payload before the PUT.
 */
const ftpSchemeProperties = () => ({ '@class': 'com.mirth.connect.connectors.file.FTPSchemeProperties', initialCommands: null });

for (const s of [
    { name: 'File Reader', mode: 'SOURCE', to: 'FILE' },
    { name: 'File Writer', mode: 'DESTINATION', to: 'WEBDAV' }
]) {
    test(`${s.name}: switching Method from FTP to ${s.to} then saving sends no schemeProperties`, async ({ page }) => {
        const id = `sv-scheme-switch-${s.mode.toLowerCase()}`;
        const c = CASES.find((x) => x.name === s.name);
        const properties = { ...c!.properties(), scheme: 'FTP', schemeProperties: ftpSchemeProperties() };
        const channel = s.mode === 'SOURCE'
            ? makeChannel(id, { source: { transportName: s.name, properties } })
            : makeChannel(id, { destination: { transportName: s.name, properties } });

        await mockEngine(page, { [`GET /channels/${id}`]: { channel } });

        let putBody: any = null;
        await page.route((url) => url.pathname === `/api/channels/${id}`, async (route) => {
            const req = route.request();
            if (req.method() === 'PUT') { putBody = req.postData(); return route.fulfill({ status: 200, contentType: 'text/plain', body: '' }); }
            return route.fallback();
        });

        await page.goto(`/channels/${id}/edit`);
        await expect(page.getByRole('tab', { name: 'Summary', exact: true })).toBeVisible();
        const tab = s.mode === 'SOURCE' ? 'Source' : 'Destinations';
        await page.getByRole('tab', { name: tab, exact: true }).click();
        if (s.mode === 'DESTINATION') {
            await page.getByRole('cell', { name: s.name, exact: true }).first().click();
        }
        await expect(page.locator('.cform-section').first()).toBeVisible();

        // The repro: switch Method, then Save without leaving the panel.
        await page.locator('[data-fkey="scheme"]').first().selectOption(s.to);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => putBody, { timeout: 8000 }).not.toBeNull();

        const payload = JSON.parse(putBody);
        const props = s.mode === 'SOURCE'
            ? payload.channel.sourceConnector.properties
            : asArray(payload.channel.destinationConnectors.connector)[0].properties;

        expect(props.scheme).toBe(s.to);
        // The key must be ABSENT — not null, not an empty object.
        expect('schemeProperties' in props).toBe(false);
        expect(putBody).not.toContain('"schemeProperties":null');
        expect(findNullSchemeProperties(payload)).toEqual([]);
    });
}
