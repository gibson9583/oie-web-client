import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { mockEngine } from './mock.js';
import { fixtureDestinations, makeChannel } from './connector-fixtures.js';
import { ruleType, step, stepType, templateText, xml } from './editor-import-fixtures.js';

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

test('Swing source XML replaces source with id zero, aligns destinations and automatic attachment handling', async ({ page }) => {
    const channel = makeChannel('import-source');
    channel.properties.attachmentProperties.type = 'DICOM';
    const imported = structuredClone(channel.sourceConnector);
    imported.metaDataId = 55;
    imported.transformer.outboundDataType = 'XML';
    imported.transformer.inboundDataType = 'RAW';
    imported.transformer.elements = { [stepType]: step('Imported source step') };
    imported.properties.sourceConnectorProperties.processBatch = false;
    const writes = await setup(page, channel);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await upload(page, 'Import Connector', xml('connector', imported));
    await expect(page.getByRole('button', { name: 'Edit Transformer (1)', exact: true })).toBeVisible();
    const sent = await save(page, writes);
    expect(sent.sourceConnector.metaDataId).toBe(0);
    expect(sent.sourceConnector.properties.sourceConnectorProperties.processBatch).toBe(false);
    expect(fixtureDestinations(sent)[0].transformer.inboundDataType).toBe('XML');
    expect(fixtureDestinations(sent)[0].transformer.inboundProperties['@class']).toContain('XML');
    expect(sent.properties.attachmentProperties.type).toBe('None');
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

test('cancelled replacement and malformed XML preserve the edited draft', async ({ page }) => {
    const channel = makeChannel('cancel-transformer');
    channel.sourceConnector.transformer.elements = { [stepType]: step('Existing') };
    const writes = await setup(page, channel, 'transformer/0');
    await page.locator('input.grid-name').fill('Local draft');
    await upload(page, 'Import Transformer', xml('transformer', { elements: { [stepType]: step('Imported') } }));
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.locator('input.grid-name')).toHaveValue('Local draft');
    await upload(page, 'Import Transformer', '<filter><elements/></filter>');
    await expect(page.getByText(/Expected a valid <transformer> export/)).toBeVisible();
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.locator('input.grid-name')).toHaveValue('Local draft');
    const sent = await save(page, writes);
    expect(sent.sourceConnector.transformer.elements[stepType][0].name).toBe('Local draft');
});

test('empty modern filter XML can replace all rules and legacy layouts fail without clearing the draft', async ({ page }) => {
    const channel = makeChannel('empty-filter');
    channel.sourceConnector.filter.elements = { [ruleType]: step('Keep until replaced') };
    const writes = await setup(page, channel, 'filter/0');
    await upload(page, 'Import Filter', '<filter version="3.4.0"><rules><rule><name>Legacy rule</name></rule></rules></filter>');
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('legacy export requires engine migration');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.locator('input.grid-name')).toHaveValue('Keep until replaced');
    await upload(page, 'Import Filter', '<filter version="4.6.0"/>');
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(page.locator('input.grid-name')).toHaveCount(0);
    const sent = await save(page, writes);
    expect(sent.sourceConnector.filter.elements).toBeNull();
});
