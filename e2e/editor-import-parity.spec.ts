import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import { step, stepType, templateText, xml } from './editor-import-fixtures.js';

async function upload(page: Page, button: string, content: string, name = 'import.xml') {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button, exact: true }).click();
    await (await chooser).setFiles({ name, mimeType: name.endsWith('.json') ? 'application/json' : 'text/xml', buffer: Buffer.from(content) });
}
async function setup(page: Page, channel: any, route = 'edit') {
    await mockEngine(page, { [`GET /channels/${channel.id}`]: { channel } });
    const writes: any[] = [];
    await page.route(url => url.pathname === `/api/channels/${channel.id}`, async request => {
        if (request.request().method() !== 'PUT') return request.fallback();
        writes.push(JSON.parse(request.request().postData()!).channel);
        return request.fulfill({ status: 200, contentType: 'text/plain', body: 'true' });
    });
    await page.goto(`/channels/${channel.id}/${route}`);
    return writes;
}
async function save(page: Page, writes: any[]) {
    await page.getByRole('button', { name: /^(Save Changes|Save Channel)$/ }).click();
    await expect.poll(() => writes.length).toBe(1);
    return writes[0];
}

test('Swing destination XML appends with fresh identity and unique name, preserves original and aligns inbound type', async ({ page }) => {
    const channel = makeChannel('import-destination');
    const original = structuredClone(channel.destinationConnectors.connector[0]);
    const imported = structuredClone(original);
    imported.metaDataId = 77;
    imported.name = 'destination 1';
    imported.enabled = false;
    imported.waitForPrevious = false;
    imported.transformer.inboundDataType = 'XML';
    imported.transformer.outboundTemplate = { '@encoding': 'base64', '$': Buffer.from('001').toString('base64') };
    imported.properties.channelTemplate = 'false';
    const writes = await setup(page, channel);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await upload(page, 'Import Connector', xml('connector', imported));
    await expect(page.getByRole('cell', { name: 'Destination 2', exact: true })).toBeVisible();
    const sent = await save(page, writes);
    expect(sent.destinationConnectors.connector).toHaveLength(2);
    expect(sent.destinationConnectors.connector[0]).toEqual(original);
    const added = sent.destinationConnectors.connector[1];
    expect(added.metaDataId).toBe(2);
    expect(added.name).toBe('Destination 2');
    expect(added.enabled).toBe(false);
    expect(added.waitForPrevious).toBe(false);
    expect(added.transformer.inboundDataType).toBe('HL7V2');
    expect(templateText(added.transformer.outboundTemplate)).toBe('001');
    expect(added.properties.channelTemplate).toBe('false');
    expect(added.properties.destinationConnectorProperties.queueEnabled).toBe(false);
    expect(sent.nextMetaDataId).toBe(3);
});

test('an open template editor edits the replacement transformer after import', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    const channel = makeChannel('replace-open-templates');
    const original = channel.sourceConnector.transformer;
    Object.assign(original, { inboundDataType: 'RAW', inboundTemplate: 'old sample', elements: { [stepType]: step('Existing') } });
    const writes = await setup(page, channel, 'transformer/0');
    await page.getByRole('tab', { name: 'Message Templates', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Inbound Template', exact: true });
    await expect(input).toHaveValue('old sample');
    const transformer = { ...original, inboundDataType: 'XML', inboundTemplate: '<new/>' };
    await upload(page, 'Import Transformer', JSON.stringify({ transformer }), 'transformer.json');
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(input).toHaveValue('<new/>');
    await expect(page.locator('.field').filter({ has: page.getByText('Inbound Data Type', { exact: true }) }).getByRole('combobox')).toHaveValue('XML');
    await input.press('End');
    await input.pressSequentially(' ');
    const saved = await save(page, writes);
    expect(templateText(saved.sourceConnector.transformer.inboundTemplate)).toBe('<new/> ');
});
