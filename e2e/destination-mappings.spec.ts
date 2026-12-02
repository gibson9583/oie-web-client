import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel, CASES } from './connector-fixtures.js';
import type { Locator, Page } from '@playwright/test';

const JS = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
const RULE = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
const MAPPER = 'com.mirth.connect.plugins.mapper.MapperStep';
const scriptStage = (script: string, type = JS) => ({ [type]: { '@version': '4.6.0', enabled: true, name: 'Mappings script', sequenceNumber: 0, operator: 'NONE', script } });

function fixture(mode: string) {
    const spec = CASES.find((entry: any) => entry.name === (mode === 'js' ? 'JavaScript Writer' : 'File Writer'))!;
    const channel = makeChannel('destination-mappings', { destination: { transportName: spec.name, properties: spec.properties() } });
    channel.sourceConnector.filter.elements = scriptStage("$c('sourceRule', 1); $co('sourceLocal', 1);", RULE);
    channel.sourceConnector.transformer.elements = { [MAPPER]: { '@version': '4.6.0', name: 'Now', sequenceNumber: 0, enabled: true, variable: 'nowstr', mapping: "'now'", defaultValue: '', replacements: '', scope: 'CHANNEL' } };
    const earlier = channel.destinationConnectors.connector[0];
    earlier.metaDataId = 4;
    earlier.name = 'Get data from database';
    earlier.enabled = false;
    earlier.filter.elements = scriptStage("$g('earlierRule', 1); $co('earlierRuleLocal', 1);", RULE);
    earlier.transformer.elements = scriptStage("$c('patID', 1); $co('earlierLocal', 1); // $c('commented', 1);");
    earlier.responseTransformer.elements = scriptStage("$r('previousResponse', 1); $co('previousResponseLocal', 1);");
    const selected = structuredClone(earlier);
    selected.metaDataId = 9;
    selected.name = 'Send';
    selected.enabled = true;
    selected.filter.elements = scriptStage("$c('selectedRule', 1); $co('selectedRuleLocal', 1);", RULE);
    selected.transformer.elements = scriptStage("$co('selectedLocal', 1); $c('d4', 1);");
    selected.responseTransformer.elements = scriptStage("$c('selectedResponse', 1);");
    const later = structuredClone(selected);
    later.metaDataId = 12;
    later.name = 'Later';
    later.transformer.elements = scriptStage("$c('later', 1);");
    channel.destinationConnectors.connector = [earlier, selected, later];
    channel.nextMetaDataId = 13;
    return channel;
}

async function open(page: Page, surface: string, mode = 'js', fallback = true) {
    if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
    let channel = fixture(mode);
    const writes: any[] = [];
    await mockEngine(page, {
        'GET /channels/destination-mappings': () => ({ channel }),
        'PUT /channels/destination-mappings': (req: any) => {
            channel = req.postDataJSON().channel;
            writes.push(channel);
            return '';
        }
    });
    await page.goto(`/channels/destination-mappings/${surface === 'wizard' ? 'guided' : 'edit'}`);
    await destinations(page, surface);
    return writes;
}

async function destinations(page: Page, surface: string) {
    if (surface === 'wizard') await page.locator('.wiz-step', { hasText: 'Destinations' }).click();
    else await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
}

async function selectDestination(page: Page, surface: string, index: number) {
    const row = surface === 'wizard' ? page.locator('.step-list > .step-item').nth(index) : page.locator('.dest-grid tbody tr').nth(index).locator('td.num');
    await row.click();
}

const rail = (page: Page, surface: string) => surface === 'wizard'
    ? page.locator('.panel').filter({ has: page.locator('.panel-header', { hasText: 'Destination Mappings' }) }).last()
    : page.locator('.dest-mappings');
const mapping = (container: Locator, label: string) => container.locator('[draggable="true"][title]').filter({ hasText: new RegExp(`^${label}$`) });

async function codeField(page: Page, mode: string, fallback: boolean) {
    const editor = page.locator(`[data-fkey="${mode === 'js' ? 'script' : 'template'}"] .ce`);
    await expect(editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor')).toBeVisible();
    return editor;
}

async function focusEnd(editor: Locator) {
    await editor.evaluate(el => {
        const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
        if (instance) {
            instance.setPosition(instance.getModel().getPositionAt(instance.getValue().length));
            instance.focus();
        } else {
            const area = el.querySelector('textarea.ce-area') as HTMLTextAreaElement;
            area.focus();
            area.setSelectionRange(area.value.length, area.value.length);
        }
    });
}

const value = (editor: Locator) => editor.evaluate(el => {
    const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
    return instance?.getValue() ?? (el.querySelector('textarea.ce-area') as HTMLTextAreaElement).value;
});

async function drag(page: Page, source: Locator, target: Locator) {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent('dragstart', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
    await source.dispatchEvent('dragend', { dataTransfer });
    await dataTransfer.dispose();
}

for (const surface of ['classic', 'wizard']) {
    test(`dropping a destination mapping accepts the previous JMS property edit in ${surface}`, async ({ page }) => {
        const id = 'jms-property-mapping-drop';
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const channel = makeChannel(id, { destination: {
            transportName: sender.name,
            properties: {
                ...sender.properties(),
                connectionProperties: { '@class': 'linked-hash-map', entry: [
                    { string: ['brokerURL', 'primary'] }, { string: ['clientID', ''] }, { string: ['Property 1', ''] }
                ] }
            }
        } });
        await mockEngine(page, {
            [`GET /channels/${id}`]: { channel },
            [`PUT /channels/${id}`]: 'true',
            'GET /connectors/jms/templates': { 'linked-hash-map': {} }
        });
        await page.goto(`/channels/${id}/${surface === 'wizard' ? 'guided' : 'edit'}`);
        await destinations(page, surface);
        const values = page.getByPlaceholder('Value', { exact: true });
        const channelIdMapping = rail(page, surface).getByTitle('${channelId}', { exact: true });

        await values.nth(0).fill('secondary');
        await drag(page, channelIdMapping, values.nth(1));
        await expect(values.nth(1)).toHaveValue('${channelId}');
        await values.nth(1).press('Enter');
        await page.getByPlaceholder('Name', { exact: true }).nth(2).fill('connectionName');
        await drag(page, channelIdMapping, values.nth(2));
        await expect(values.nth(2)).toHaveValue('${channelId}');
        await values.nth(2).press('Enter');

        const write = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === `/api/channels/${id}`);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const dest = (await write).postDataJSON().channel.destinationConnectors.connector;
        expect((Array.isArray(dest) ? dest[0] : dest).properties.connectionProperties.entry).toEqual([
            { string: ['brokerURL', 'secondary'] },
            { string: ['clientID', '${channelId}'] },
            { string: ['connectionName', '${channelId}'] }
        ]);
    });
}

for (const surface of ['classic', 'wizard']) {
    for (const fallback of [true, false]) for (const mode of ['js', 'file']) {
        test(`${surface} ${mode} ${fallback ? 'textarea' : 'Monaco'}: channel mappings follow selection and insert through rail and code view`, async ({ page }) => {
            const writes = await open(page, surface, mode, fallback);
            const refs = rail(page, surface);
            await expect(mapping(refs, 'earlierLocal')).toHaveCount(1);
            await expect(mapping(refs, 'Get data from database')).toHaveCount(0);
            await selectDestination(page, surface, 1);
            const expected = ['sourceRule', 'earlierRule', 'Get data from database', 'selectedRule', 'selectedRuleLocal', 'nowstr', 'patID', 'previousResponse', 'selectedLocal', 'd4'];
            await expect.poll(async () => (await refs.locator('[draggable="true"][title]').allTextContents()).map(text => text.trim()).slice(-expected.length)).toEqual(expected);
            for (const excluded of ['sourceLocal', 'earlierLocal', 'earlierRuleLocal', 'previousResponseLocal', 'commented', 'selectedResponse', 'later', 'Later']) {
                await expect(mapping(refs, excluded)).toHaveCount(0);
            }
            const earlierToken = mode === 'js' ? "$('d4')" : '${d4.message}';
            await expect(mapping(refs, 'Get data from database')).toHaveAttribute('title', earlierToken);
            await expect(mapping(refs, 'Message Hash')).toHaveAttribute('title', mode === 'js' ? 'HashUtil.generate(connectorMessage.getEncodedData())' : '${HASH}');

            const editor = await codeField(page, mode, fallback);
            const before = await value(editor);
            await focusEnd(editor);
            await mapping(refs, 'nowstr').click();
            const variable = mode === 'js' ? "$('nowstr')" : '${nowstr}';
            await expect.poll(() => value(editor)).toBe(before + variable);
            await drag(page, mapping(refs, 'Get data from database'), editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor'));
            await expect.poll(() => value(editor)).toContain(earlierToken);
            // Actual HL7 metadata is stored in mirth_* map entries. The
            // connector message has no source/type/version bean properties.
            for (const [label, key] of [['Message Source', 'mirth_source'], ['Message Type', 'mirth_type'], ['Message Version', 'mirth_version']]) {
                const token = mode === 'js' ? `$('${key}')` : `\${${key}}`;
                await expect(mapping(refs, label)).toHaveAttribute('title', token);
                await focusEnd(editor);
                await mapping(refs, label).click();
                await expect.poll(() => value(editor)).toContain(token);
            }
            await editor.getByRole('button', { name: 'Open code view', exact: true }).click();
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^Get data from database$/ })).toHaveAttribute('title', earlierToken);
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^selectedResponse$/ })).toHaveCount(0);
            await overlay.locator('.ce-popout-var').filter({ hasText: /^selectedLocal$/ }).click();
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
            const savedValue = await value(editor);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).first().click();
            await expect.poll(() => writes.length).toBe(1);
            expect(writes[0].destinationConnectors.connector[1].properties[mode === 'js' ? 'script' : 'template']).toBe(savedValue);
        });
    }

    test(`${surface}: unsaved source and destination filter and transformer changes refresh mappings`, async ({ page }) => {
        const writes = await open(page, surface);
        for (const kind of ['Filter', 'Transformer']) {
            if (surface === 'wizard') {
                await page.locator('.wiz-step', { hasText: 'Source' }).click();
                await page.getByRole('tab', { name: new RegExp(`^${kind}(?: \\(\\d+\\))?$`) }).click();
            } else {
                await page.getByRole('tab', { name: 'Source', exact: true }).click();
                await page.getByRole('button', { name: new RegExp(`^Edit ${kind}`) }).click();
            }
            await page.locator('table.dt tbody tr').first().locator('td.num').click();
            if (kind === 'Filter') {
                await page.locator('.step-editor-fill textarea.ce-area').fill("$c('updatedRule', 1); return true;");
            } else {
                await page.locator('.step-editor-fill .field').filter({ has: page.locator('label').filter({ hasText: /^Variable$/ }) }).locator('input').fill('updatedStep');
            }
            if (surface === 'classic') {
                await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
                await expect(page.getByRole('tab', { name: 'Source', selected: true })).toBeVisible();
            }
            await destinations(page, surface);
            await selectDestination(page, surface, 1);
            const refs = rail(page, surface);
            await expect(mapping(refs, kind === 'Filter' ? 'updatedRule' : 'updatedStep')).toHaveCount(1);
            await expect(mapping(refs, kind === 'Filter' ? 'sourceRule' : 'nowstr')).toHaveCount(0);
            const editor = await codeField(page, 'js', true);
            await editor.getByRole('button', { name: 'Open code view', exact: true }).click();
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: new RegExp(`^${kind === 'Filter' ? 'updatedRule' : 'updatedStep'}$`) })).toHaveCount(1);
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
        }
        for (const kind of ['Filter', 'Transformer']) {
            if (surface === 'wizard') {
                await page.getByRole('tab', { name: new RegExp(`^${kind}(?: \\(\\d+\\))?$`) }).click();
            } else {
                await page.getByRole('button', { name: new RegExp(`^Edit ${kind}`) }).click();
            }
            await page.locator('table.dt tbody tr').first().locator('td.num').click();
            const key = kind === 'Filter' ? 'updatedDestinationRule' : 'updatedDestinationStep';
            await page.locator('.step-editor-fill textarea.ce-area').fill(`$co('${key}', 1);${kind === 'Filter' ? ' return true;' : ''}`);
            if (surface === 'wizard') await page.getByRole('tab', { name: 'Settings', exact: true }).click();
            else {
                await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
                await expect(page.getByRole('tab', { name: 'Destinations', selected: true })).toBeVisible();
                await expect(page.locator('.dest-grid tr.selected td.num')).toHaveText('9');
            }
            const refs = rail(page, surface);
            await expect(mapping(refs, key)).toHaveAttribute('title', `$('${key}')`);
            await expect(mapping(refs, kind === 'Filter' ? 'selectedRule' : 'selectedLocal')).toHaveCount(0);
            const editor = await codeField(page, 'js', true);
            await editor.getByRole('button', { name: 'Open code view', exact: true }).click();
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: new RegExp(`^${key}$`) })).toHaveCount(1);
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
        }
        expect(writes).toHaveLength(0);
    });
}

test('Back to Channel after correcting a response transformer restores its destination and unsaved edits', async ({ page }) => {
    const writes = await open(page, 'classic');
    await page.route('**/api/javascript/_validate', route => route.fulfill({
        json: { error: route.request().postData()?.includes('var broken = ;') ? 'Syntax error.' : null },
    }));
    await selectDestination(page, 'classic', 2);
    const selectedRow = page.locator('.dest-grid tr.selected');
    await selectedRow.locator('input.grid-name').fill('Renamed sink');
    await selectDestination(page, 'classic', 0);
    await page.locator('.dest-grid').getByRole('cell', { name: '12', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit Response', exact: true }).click();
    const script = page.locator('.step-editor-fill textarea.ce-area');
    await script.fill('var broken = ;');
    const back = page.getByRole('button', { name: 'Back to Channel', exact: true });
    await back.click();
    const error = page.getByRole('dialog', { name: 'Error validating response transformer steps' });
    await expect(error).toContainText('Syntax error.');
    await expect(page).toHaveURL(/\/response\/12$/);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    const corrected = "logger.info('corrected');";
    await script.fill(corrected);
    await back.click();
    await expect(page.getByRole('tab', { name: 'Destinations', selected: true })).toBeVisible();
    await expect(selectedRow.locator('td.num')).toHaveText('12');
    await expect(selectedRow.locator('input.grid-name')).toHaveValue('Renamed sink');
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Edit Response/ }).click();
    await expect(script).toHaveValue(corrected);
    expect(writes).toHaveLength(0);
});
