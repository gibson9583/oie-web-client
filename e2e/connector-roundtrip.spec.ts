import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const asArray = (v: any) => (Array.isArray(v) ? v : v == null ? [] : [v]);

function setAt(obj: any, key: any, val: any) {
    const ks = key.split('.');
    const last = ks.pop();
    ks.reduce((o: any, k: any) => o[k], obj)[last] = val;
}

for (const c of CASES.filter(x => x.name === 'TCP Listener')) {
    test(`${c.name} (${c.mode}) round-trips an edited panel field`, async ({ page }) => {
        const id = `wt-${c.name.toLowerCase().replace(/\s+/g, '-')}-${c.mode.toLowerCase()}`;
        const channel = c.mode === 'SOURCE'
            ? makeChannel(id, { source: { transportName: c.name, properties: c.properties() } })
            : makeChannel(id, { destination: { transportName: c.name, properties: c.properties() } });

        await mockEngine(page, { [`GET /channels/${id}`]: { channel } });

        let putBody: any = null;
        await page.route((url) => url.pathname === `/api/channels/${id}`, async (route) => {
            const req = route.request();
            if (req.method() === 'PUT') { putBody = req.postData(); return route.fulfill({ status: 200, contentType: 'text/plain', body: 'true' }); }
            return route.fallback();
        });

        await page.goto(`/channels/${id}/edit`);
        const tab = c.mode === 'SOURCE' ? 'Source' : 'Destinations';
        await page.getByRole('tab', { name: tab, exact: true }).click();
        if (c.mode === 'DESTINATION') await page.getByRole('cell', { name: c.name, exact: true }).first().click();
        await expect(page.locator('.cform-section').first()).toBeVisible();

        // Edit the field in the panel (targeted by its property key), then Save.
        const input = page.locator(`[data-fkey="${c.edit!.key}"]`).first();
        await expect(input).toBeVisible();
        await input.fill(String(c.edit!.value));
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => putBody, { timeout: 8000 }).not.toBeNull();

        const expected = c.properties();
        setAt(expected, c.edit!.key, c.edit!.value);   // the one field the panel should have changed
        const sent = JSON.parse(putBody).channel;
        const props = c.mode === 'SOURCE'
            ? sent.sourceConnector.properties
            : asArray(sent.destinationConnectors.connector)[0].properties;
        expect(props).toEqual(expected);
    });
}
