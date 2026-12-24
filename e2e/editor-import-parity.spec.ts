import { test, expect } from './base.js';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockEngine } from './mock.js';
import { fixtureDestinations, makeChannel } from './connector-fixtures.js';

const stepType = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
const ruleType = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
const templateText = (value: any) => value?.['@encoding'] === 'base64' ? Buffer.from(value.$, 'base64').toString('utf8') : value;
const step = (name: string) => ({ '@version': '4.6.0', name, sequenceNumber: '0', enabled: true, script: 'return true;' });
const xml = (key: string, value: any): string => {
    if (Array.isArray(value)) return value.map(child => xml(key, child)).join('');
    const escape = (text: any) => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
    if (!value || typeof value !== 'object') return `<${key}>${escape(value)}</${key}>`;
    const entries = Object.entries(value);
    return `<${key}${entries.filter(([name]) => name.startsWith('@')).map(([name, child]) => ` ${name.slice(1)}="${escape(child)}"`).join('')}>${entries.filter(([name]) => !name.startsWith('@')).map(([name, child]) => name === '$' ? escape(child) : xml(name, child)).join('')}</${key}>`;
};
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

for (const kind of ['filter', 'transformer', 'response']) {
    test(`${kind} XML append retains existing settings, order and disabled imported elements`, async ({ page }) => {
        const channel = makeChannel(`append-${kind}`);
        const connector = kind === 'response' ? channel.destinationConnectors.connector[0] : channel.sourceConnector;
        const key = kind === 'response' ? 'responseTransformer' : kind;
        const type = kind === 'filter' ? ruleType : stepType;
        connector[key].elements = { [type]: step('Existing') };
        const initial = structuredClone(connector[key]);
        const imported = { ...initial, elements: { [type]: { ...step('Imported'), enabled: false } }, inboundDataType: 'XML', outboundDataType: 'XML', inboundTemplate: 'imported template' };
        const writes = await setup(page, channel, `${kind}/${kind === 'response' ? 1 : 0}`);
        await upload(page, `Import ${kind === 'response' ? 'Response Transformer' : kind === 'filter' ? 'Filter' : 'Transformer'}`, xml(kind === 'filter' ? 'filter' : 'transformer', imported));
        await page.getByRole('button', { name: 'Append', exact: true }).click();
        await expect(page.locator('input.grid-name')).toHaveCount(2);
        const sent = await save(page, writes);
        const result = (kind === 'response' ? fixtureDestinations(sent)[0] : sent.sourceConnector)[key];
        expect(result.elements[type].map((element: any) => element.name)).toEqual(['Existing', 'Imported']);
        expect(result.elements[type][1].enabled).toBe(false);
        for (const property of ['inboundDataType', 'outboundDataType', 'inboundTemplate']) expect(templateText(result[property])).toEqual(initial[property]);
    });
}

test('full transformer XML replacement imports data types, properties and templates and clears existing steps', async ({ page }) => {
    const channel = makeChannel('replace-transformer');
    channel.sourceConnector.transformer.elements = { [stepType]: step('Existing') };
    channel.sourceConnector.transformer.outboundTemplate = 'old template';
    const imported = {
        '@version': '4.6.0', elements: '', inboundDataType: 'RAW', outboundDataType: 'XML',
        inboundTemplate: '001', outboundTemplate: '',
        inboundProperties: { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawDataTypeProperties', '@version': '4.6.0', batchProperties: { '@class': 'com.mirth.connect.plugins.datatypes.raw.RawBatchProperties', splitType: 'JavaScript', batchScript: 'return null;' } },
        outboundProperties: { '@class': 'com.mirth.connect.plugins.datatypes.xml.XMLDataTypeProperties', '@version': '4.6.0', serializationProperties: { '@class': 'com.mirth.connect.plugins.datatypes.xml.XMLSerializationProperties', stripNamespaces: false } }
    };
    const writes = await setup(page, channel, 'transformer/0');
    await upload(page, 'Import Transformer', xml('transformer', imported));
    await page.getByRole('button', { name: 'Replace', exact: true }).click();
    await expect(page.locator('input.grid-name')).toHaveCount(0);
    const sent = await save(page, writes);
    expect(sent.sourceConnector.transformer.elements).toBeNull();
    expect(templateText(sent.sourceConnector.transformer.inboundTemplate)).toBe('001');
    expect(templateText(sent.sourceConnector.transformer.outboundTemplate)).toBe('');
    expect(sent.sourceConnector.transformer.outboundDataType).toBe('XML');
    expect(sent.sourceConnector.transformer.outboundProperties.serializationProperties.stripNamespaces).toBe(false);
    expect(fixtureDestinations(sent)[0].transformer.inboundDataType).toBe('XML');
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

test('wrong connector mode and failed resource lookup leave destination list untouched', async ({ page }) => {
    const channel = makeChannel('failed-connector');
    const writes = await setup(page, channel);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await upload(page, 'Import Connector', xml('connector', channel.sourceConnector));
    await expect(page.getByText(/You must be on the Source tab/)).toBeVisible();
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.route('**/api/server/resources', route => route.fulfill({ status: 500, body: 'Resource lookup failed' }));
    await upload(page, 'Import Connector', xml('connector', channel.destinationConnectors.connector[0]));
    await expect(page.getByText(/Import failed:.*Resource lookup failed/)).toBeVisible();
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByRole('cell', { name: 'Destination 2', exact: true })).toHaveCount(0);
    expect(writes).toHaveLength(0);
});

test('destination import ignores a delayed resource response after the user leaves the destinations tab', async ({ page }) => {
    const channel = makeChannel('stale-connector');
    const writes = await setup(page, channel);
    let release: () => void = () => {};
    let requested = false;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/server/resources', async route => {
        requested = true;
        await pending;
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await upload(page, 'Import Connector', xml('connector', channel.destinationConnectors.connector[0]));
    await expect.poll(() => requested).toBe(true);
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    release();
    await page.locator('.panel input[type=text]').first().fill('Unrelated draft');
    const sent = await save(page, writes);
    expect(fixtureDestinations(sent)).toHaveLength(1);
    expect(fixtureDestinations(sent)[0]).toEqual(channel.destinationConnectors.connector[0]);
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

test('connector import stops when the engine session expires during resource lookup', async ({ page }) => {
    const channel = makeChannel('expired-connector');
    const writes = await setup(page, channel);
    let release: () => void = () => {};
    let requested = false;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/server/resources', async route => {
        requested = true;
        await pending;
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });
    await page.route('**/api/session-expiry-probe', route => route.fulfill({ status: 401, body: '' }));
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await upload(page, 'Import Connector', xml('connector', channel.destinationConnectors.connector[0]));
    await expect.poll(() => requested).toBe(true);
    await page.evaluate(async () => {
        const store = await import(String('/core/store.js'));
        (window as any).importChannelBeforeExpiry = store.getState('editingChannel');
        const api = await import(String('/core/api.js'));
        await api.get('/session-expiry-probe').catch(() => {});
    });
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    const completed = page.waitForResponse('**/api/server/resources');
    release();
    await completed;
    const beforeExpiry = await page.evaluate(() => (window as any).importChannelBeforeExpiry);
    expect(fixtureDestinations(beforeExpiry)).toHaveLength(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(writes).toHaveLength(0);
});

test('replacing a transformer refreshes the open message tree even if its old template finishes last', async ({ page }) => {
    const channel = makeChannel('replace-open-tree');
    const original = '<message><before>old</before></message>';
    const replacement = '<message xmlns:n="urn:new"><n:after>new</n:after></message>';
    Object.assign(channel.sourceConnector.transformer, {
        inboundDataType: 'XML', inboundTemplate: original, outboundTemplate: '', elements: { [stepType]: step('Existing') }
    });
    const writes = await setup(page, channel, 'transformer/0');
    let release!: () => void;
    const oldRequest = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/datatypes/_serialize*', async route => {
        const text = route.request().postData();
        if (text === original) await oldRequest;
        await route.fulfill({ json: { format: 'xml', data: text, meta: {} } });
    });
    const pending = page.waitForRequest(request => request.postData() === original);
    await page.getByRole('tab', { name: 'Message Trees', exact: true }).click();
    await pending;
    const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
    const oldResponse = page.waitForResponse(response => response.request().postData() === original);
    try {
        const transformer = { ...channel.sourceConnector.transformer, inboundTemplate: replacement };
        await upload(page, 'Import Transformer', JSON.stringify({ transformer }), 'transformer.json');
        await page.getByRole('button', { name: 'Replace', exact: true }).click();
        await expect(tree.getByText('n:after', { exact: true })).toBeVisible();
    } finally {
        release();
        await (await oldResponse).finished();
    }
    const after = tree.getByText('n:after', { exact: true });
    await after.click();
    const mapping = "msg.*::['after'].toString()";
    await expect(tree.locator('.mt-foot')).toContainText(mapping);
    await expect(tree.getByText('before', { exact: true })).toHaveCount(0);
    await after.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    const saved = await save(page, writes);
    expect(saved.sourceConnector.transformer.elements['com.mirth.connect.plugins.mapper.MapperStep'][0].mapping).toBe(mapping);
});

const columnsFile = (...columns: string[][]) => `<list>${columns.map(([name, type, mappingName]) => xml('metaDataColumn', { name, type, mappingName })).join('')}</list>`;
const source = { name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' };
const status = { name: 'STATUS', type: 'STRING', mappingName: 'status' };

async function metadataSetup(page: Page, id: string, columns: any[]) {
    const channel = makeChannel(id);
    channel.properties.metaDataColumns = columns.length ? { metaDataColumn: columns } : null;
    const writes = await setup(page, channel);
    const panel = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
    await expect(panel).toBeVisible({ timeout: 15_000 });
    const rows = () => panel.evaluate(element => {
        const values = [...element.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')].map(input => input.value);
        return Array.from({ length: values.length / 3 }, (_, index) => values.slice(index * 3, index * 3 + 3).join('/'));
    });
    return { writes, panel, rows };
}
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

test('custom metadata imports into an empty channel in file order, saves and reverts', async ({ page }) => {
    const { writes, panel, rows } = await metadataSetup(page, 'metadata-empty', []);
    // Indented, as Swing writes it.
    await upload(page, 'Import', `<list>
  <metaDataColumn>
    <name>VISIT_NO</name>
    <type>NUMBER</type>
    <mappingName>visitNo</mappingName>
  </metaDataColumn>
  <metaDataColumn>
    <name>patient_id</name>
    <type>STRING</type>
    <mappingName>patient.id</mappingName>
  </metaDataColumn>
</list>`);
    await expect.poll(rows).toEqual(['VISIT_NO/NUMBER/visitNo', 'PATIENT_ID/STRING/patient.id']);
    const sent = await save(page, writes);
    expect(sent.properties.metaDataColumns.metaDataColumn).toEqual([{ name: 'VISIT_NO', type: 'NUMBER', mappingName: 'visitNo' }, { name: 'PATIENT_ID', type: 'STRING', mappingName: 'patient.id' }]);
    await upload(page, 'Import', columnsFile(['OTHER', 'STRING', '']));
    await dialog(page, 'Import Custom Metadata').getByRole('button', { name: 'Append' }).click();
    await expect.poll(rows).toHaveLength(3);
    await panel.getByRole('button', { name: 'Revert', exact: true }).click();
    await dialog(page, 'Revert Custom Metadata').getByRole('button', { name: 'Revert' }).click();
    await expect.poll(rows).toEqual(['VISIT_NO/NUMBER/visitNo', 'PATIENT_ID/STRING/patient.id']);
});

test('custom metadata append keeps existing columns first and unchanged; replace takes the file; cancel does nothing', async ({ page }) => {
    const { rows } = await metadataSetup(page, 'metadata-existing', [source, status]);
    const content = columnsFile(['NEW', 'TIMESTAMP', 'eventTime'], ['STATUS', 'NUMBER', 'status'], ['SOURCE', 'STRING', 'mirth_source']);
    const existing = ['SOURCE/STRING/mirth_source', 'STATUS/STRING/status'];
    await upload(page, 'Import', content);
    await dialog(page, 'Import Custom Metadata').getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(rows).toEqual(existing);
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    await upload(page, 'Import', content);
    await dialog(page, 'Import Custom Metadata').getByRole('button', { name: 'Append' }).click();
    await expect(dialog(page, 'Warning')).toContainText('were not changed:\nSTATUS');
    await dialog(page, 'Warning').getByRole('button', { name: 'Close' }).last().click();
    await expect.poll(rows).toEqual([...existing, 'NEW/TIMESTAMP/eventTime']);
    await upload(page, 'Import', content);
    await dialog(page, 'Import Custom Metadata').getByRole('button', { name: 'Replace' }).click();
    await expect.poll(rows).toEqual(['NEW/TIMESTAMP/eventTime', 'STATUS/NUMBER/status', 'SOURCE/STRING/mirth_source']);
});

test('custom metadata import refuses other files and invalid columns without changing the channel', async ({ page }) => {
    const { rows } = await metadataSetup(page, 'metadata-invalid', [source]);
    for (const [content, problem] of [
        ['not xml', 'not a valid custom metadata file'],
        ['<list><metaDataColumn></list>', 'not a valid custom metadata file'],
        ['<list><string>A</string></list>', 'not a valid custom metadata file'],
        [xml('channel', { name: 'A' }), 'not a valid custom metadata file'],
        ['<list/>', 'There are no custom metadata columns'],
        [columnsFile(['GOOD', 'STRING', ''], ['A B', 'STRING', '']), 'The column name "A B" is not valid'],
        [columnsFile(['METADATA_ID', 'STRING', '']), 'METADATA_ID is a reserved keyword'],
        [columnsFile(['A', 'DATE', '']), 'must be one of: STRING, NUMBER, BOOLEAN, TIMESTAMP']
    ]) {
        await upload(page, 'Import', content);
        await expect(dialog(page, 'Error')).toContainText(problem);
        await dialog(page, 'Error').getByRole('button', { name: 'Close' }).last().click();
        expect(await rows()).toEqual(['SOURCE/STRING/mirth_source']);
    }
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
});

test('custom metadata import stops during a save and after the user leaves the tab', async ({ page }) => {
    const { writes, panel, rows } = await metadataSetup(page, 'metadata-busy', [source]);
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === '/api/channels/metadata-busy', async request => {
        if (request.request().method() === 'PUT') await held;
        return request.fallback();
    });
    const file = { name: 'import.xml', mimeType: 'text/xml', buffer: Buffer.from(columnsFile(['NEW', 'STRING', ''])) };
    const openPicker = async () => {
        const chooser = page.waitForEvent('filechooser');
        await panel.getByRole('button', { name: 'Import', exact: true }).click();
        return chooser;
    };
    await panel.locator('input').nth(1).fill('edited');
    const duringSave = await openPicker();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('Saving changes…')).toBeVisible();
    await duringSave.setFiles(file);
    await dialog(page, 'Import Custom Metadata').getByRole('button', { name: 'Append' }).click();
    await expect(dialog(page, 'Warning')).toContainText('Wait for the save to finish, then import again.');
    await dialog(page, 'Warning').getByRole('button', { name: 'Close' }).last().click();
    release();
    await expect.poll(() => writes.length).toBe(1);
    await expect.poll(rows).toEqual(['SOURCE/STRING/edited']);

    const afterLeaving = await openPicker();
    await page.getByText('Scripts', { exact: true }).click();
    await expect(panel).toHaveCount(0);
    await afterLeaving.setFiles(file);
    await page.getByText('Summary', { exact: true }).click();
    await expect.poll(rows).toEqual(['SOURCE/STRING/edited']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('custom metadata export writes unsaved edits and refuses an unnamed column', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    const { panel } = await metadataSetup(page, 'metadata-export', [source]);
    await panel.locator('input').nth(1).fill('patient.id');
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Export', exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/[ _]Custom[ _]Metadata\.xml$/);
    expect(readFileSync(await file.path(), 'utf8')).toBe(columnsFile(['SOURCE', 'STRING', 'patient.id']));
    await panel.getByRole('button', { name: 'Add', exact: true }).click();
    await panel.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog(page, 'Error')).toContainText('A custom metadata column has no name');
});
