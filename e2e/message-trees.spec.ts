import type { Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { fixtureDestinations } from './connector-fixtures.js';
import { MAPPER, OUTBOUND, treeFixture } from './message-trees-fixtures.js';

const BUILDER = 'com.mirth.connect.plugins.messagebuilder.MessageBuilderStep';
const RULE = 'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule';

async function openTrees(page: Page, options?: Parameters<typeof treeFixture>[0]) {
    const { fixtures, writes, route } = treeFixture(options);
    await mockEngine(page, fixtures);
    await page.goto(route);
    await page.getByRole('tab', { name: 'Message Trees', exact: true }).click();
    return writes;
}

const tree = (page: Page, varName = 'msg') =>
    page.getByRole('region', { name: `${varName === 'msg' ? 'Inbound' : 'Outbound'} message tree (${varName})` });
const row = (page: Page, field: string, varName = 'msg') =>
    tree(page, varName).getByRole('row').filter({ has: page.getByText(field, { exact: true }) });
const stepField = (page: Page, label: string) => page.locator(`.step-editor-fill .field:has(label:text-is("${label}")) input`);

test('message tree rows map, drag and copy their accessors', async ({ page, browserName, context }) => {
    const writes = await openTrees(page);
    await row(page, 'PID').locator('.twisty').click();
    await row(page, 'PID.5').locator('.twisty').click();

    // The ⋯ button opens the row menu from the keyboard too.
    await row(page, 'PID.5.1').click();
    await expect(tree(page)).toContainText("msg['PID']['PID.5']['PID.5.1'].toString()");
    await row(page, 'PID.5.1').getByRole('button', { name: 'Actions for PID.5.1' }).press('Enter');
    await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    await expect(stepField(page, 'Mapping')).toHaveValue("msg['PID']['PID.5']['PID.5.1'].toString()");

    // Drag a row into a step editor field: the accessor lands at the drop point.
    await row(page, 'PID.8').dragTo(stepField(page, 'Default Value'));
    await expect(stepField(page, 'Default Value')).toHaveValue("msg['PID']['PID.8']['PID.8.1'].toString()");

    if (browserName === 'chromium') {
        await context.grantPermissions(['clipboard-read', 'clipboard-write']);
        await tree(page).getByRole('button', { name: 'Copy', exact: true }).click();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("msg['PID']['PID.5']['PID.5.1'].toString()");
    }

    // The outbound tree offers Map to Message only.
    await page.getByRole('radio', { name: 'Outbound' }).click();
    await expect(tree(page)).toBeHidden();
    await row(page, 'PID', 'tmp').locator('.twisty').click();
    await row(page, 'PID.3', 'tmp').click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Map to Variable' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Map to Message' }).click();
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    await expect(stepField(page, 'Message Segment')).toHaveValue("tmp['PID']['PID.3']");

    await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    const elements = writes[0].sourceConnector.transformer.elements;
    expect(elements[MAPPER][0]).toMatchObject({
        mapping: "msg['PID']['PID.5']['PID.5.1'].toString()",
        defaultValue: "msg['PID']['PID.8']['PID.8.1'].toString()"
    });
    expect(elements[BUILDER][0]).toMatchObject({ name: 'Patient Identification - Patient Identifier List (PID.3) (out)', messageSegment: "tmp['PID']['PID.3']" });
});

test('dropping an inbound field onto the transformer grid creates a Mapper', async ({ page }) => {
    const writes = await openTrees(page);
    await row(page, 'PID').locator('.twisty').click();
    const grid = page.locator('.element-list-pane .panel');
    await row(page, 'PID.8').dragTo(grid);
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    const accessor = "msg['PID']['PID.8']['PID.8.1'].toString()";
    await expect(stepField(page, 'Mapping')).toHaveValue(accessor);
    await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].sourceConnector.transformer.elements[MAPPER][0]).toMatchObject({ mapping: accessor, enabled: true });
});

for (const connectorId of [0, 1]) {
    test(`${connectorId ? 'destination' : 'source'} filter uses its connector's inbound template and can create a rule`, async ({ page }) => {
        await page.route('**/vendor/monaco/**', route => route.abort());
        const writes = await openTrees(page, { kind: 'filter', connectorId });
        await expect(tree(page, 'tmp')).toHaveCount(0);
        await row(page, 'PID').locator('.twisty').click();
        if (connectorId) {
            await row(page, 'PID.8').dragTo(page.locator('.element-list-pane .panel'));
        } else {
            await row(page, 'PID.8').click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Filter by Value' }).click();
        }
        await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
        const accessor = "msg['PID']['PID.8']['PID.8.1'].toString()";
        await expect(stepField(page, 'Field')).toHaveValue(accessor);

        await page.getByRole('tab', { name: 'Message Templates', exact: true }).click();
        await expect(page.getByText('Outbound Data Type', { exact: true })).toHaveCount(0);
        const template = 'MSH|^~\\&|EDITED';
        await page.getByRole('textbox', { name: 'Inbound Template', exact: true }).fill(template);
        await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        const saved = connectorId ? fixtureDestinations(writes[0])[0] : writes[0].sourceConnector;
        expect(Buffer.from(saved.transformer.inboundTemplate.$, 'base64').toString('utf8')).toBe(template);
        expect(Buffer.from(saved.transformer.outboundTemplate.$, 'base64').toString('utf8')).toBe(OUTBOUND);
        expect(saved.filter.elements[RULE][0]).toMatchObject({ field: accessor, condition: 'EXISTS' });
        expect(saved.filter.inboundTemplate).toBeUndefined();
    });
}

test('message tree rows drop their accessor into a script editor', async ({ page }) => {
    await openTrees(page);
    await page.getByRole('button', { name: 'Add New Step' }).first().click();
    await page.locator('tr[data-path].selected select').last().selectOption({ label: 'JavaScript' });
    await expect(page.locator('.step-editor-fill .ce-monaco')).toBeVisible();
    await page.getByRole('tab', { name: 'Message Trees', exact: true }).click();
    await row(page, 'PID').locator('.twisty').click();
    await row(page, 'PID.8').dragTo(page.locator('.step-editor-fill .ce-monaco .view-lines'));
    const script = () => page.evaluate(() => {
        const monaco = (window as any).monaco;
        return monaco.editor.getEditors().filter((e: any) => !e.getOption(monaco.editor.EditorOption.readOnly))
            .map((e: any) => e.getValue()).join('\n');
    });
    // Inserted once, at the drop point.
    await expect.poll(async () => (await script()).split("msg['PID']['PID.8']['PID.8.1'].toString()").length).toBe(2);
});

for (const fallback of [false, true]) {
    test(`tree drops in the expanded ${fallback ? 'textarea' : 'Monaco editor'} use the modifier held at release`, async ({ page }) => {
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        const writes = await openTrees(page);
        await page.getByRole('button', { name: 'Add New Step' }).first().click();
        await page.locator('tr[data-path].selected select').last().selectOption({ label: 'JavaScript' });
        const editor = page.locator('.step-editor-fill');
        const input = fallback ? 'textarea.ce-area' : '.ce-monaco .view-lines';
        await expect(editor.locator(input)).toBeVisible();
        await editor.locator('.ce-pop-btn').click({ force: true });
        const overlay = page.locator('.ce-popout-overlay');
        await overlay.getByRole('tab', { name: 'Message Trees' }).click();
        await row(page, 'PID').locator('.twisty').click();
        const transfer = await page.evaluateHandle(() => new DataTransfer());
        await row(page, 'PID.8').dispatchEvent('dragstart', { dataTransfer: transfer });
        const path = "msg['PID']['PID.8']['PID.8.1']";
        expect(await transfer.evaluate(data => data.getData('text/plain'))).toBe(path + '.toString()');
        const modifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey');
        await overlay.locator(input).dispatchEvent('drop', { dataTransfer: transfer, [modifier]: true });
        await row(page, 'PID.8').dispatchEvent('dragend', { dataTransfer: transfer });
        const secondTransfer = await page.evaluateHandle(() => new DataTransfer());
        await row(page, 'PID.1').dispatchEvent('dragstart', { dataTransfer: secondTransfer, altKey: true });
        const secondPath = "msg['PID']['PID.1']['PID.1.1']";
        expect(await secondTransfer.evaluate(data => data.getData('text/plain'))).toBe(secondPath);
        await overlay.locator(input).dispatchEvent('drop', { dataTransfer: secondTransfer });
        await overlay.getByRole('button', { name: 'Back', exact: true }).click();
        await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        const steps = writes[0].sourceConnector.transformer.elements;
        const script = steps['com.mirth.connect.plugins.javascriptstep.JavaScriptStep'][0].script;
        expect(script.split(path)).toHaveLength(2);
        expect(script).not.toContain(path + '.toString()');
        expect(script.split(secondPath + '.toString()')).toHaveLength(2);
    });
}

for (const theme of ['light', 'dark']) {
    test(`message tree passes an accessibility scan in the ${theme} theme`, async ({ page }) => {
        await openTrees(page);
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        await tree(page).getByRole('button', { name: 'Expand all' }).click();
        await expect(row(page, 'PID.5.1')).toBeVisible();
        expect((await new AxeBuilder({ page }).include('.mtree').analyze()).violations).toEqual([]);
    });
}

test('text on an attributed XML root stays visible and searchable', async ({ page }) => {
    // The XML serializer returns this document unchanged.
    const xml = '<value code="patient-name">DOE^JANE</value>';
    const preprocessingScript = "channelMap.put('msg', 'prior'); return message;";
    const writes = await openTrees(page, { dataType: 'XML', template: xml, serialize: () => xml, preprocessingScript });
    // The root is a row, and starts expanded like the Swing tree's root.
    await expect(row(page, 'value')).toContainText('DOE^JANE');
    await expect(row(page, '@code')).toContainText('patient-name');
    await page.getByRole('textbox', { name: 'Filter fields' }).fill('doe^jane');
    await expect(row(page, 'value')).toBeVisible();
    await row(page, 'value').click();
    await expect(tree(page).locator('.mt-foot')).toContainText('msg.toString()');
    await row(page, 'value').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    await expect(stepField(page, 'Variable')).toHaveValue('');
    await expect(stepField(page, 'Mapping')).toHaveValue('msg.toString()');
    await page.getByRole('button', { name: 'Validate Step', exact: true }).click();
    const error = page.getByRole('dialog', { name: /Error validating transformer steps/i });
    await expect(error).toContainText('The variable name cannot be blank.');
    await error.getByRole('button', { name: 'Close' }).last().click();
    await stepField(page, 'Variable').fill('patientName');
    await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].preprocessingScript).toBe(preprocessingScript);
    expect(writes[0].sourceConnector.transformer.elements[MAPPER][0]).toMatchObject({ variable: 'patientName', mapping: 'msg.toString()' });
});

// axe reports these as incomplete (the page background is a dot gradient), so
// measure the text against its composited background directly (WCAG 2.2 1.4.3).
for (const theme of ['light', 'dark']) {
    test(`message tree text meets AA contrast in the ${theme} theme`, async ({ page }) => {
        await openTrees(page);
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        await tree(page).getByRole('button', { name: 'Expand all' }).click();
        await page.mouse.move(0, 0);
        await expect(row(page, 'PID.2')).toHaveClass(/mt-empty/);
        const checks = await tree(page).evaluate(root => {
            const parse = (value: string) => {
                const n = (value.match(/-?[\d.]+/g) || []).map(Number);
                const srgb = value.startsWith('color(');
                const rgb = n.slice(0, 3).map(x => (srgb ? x * 255 : x));
                return { rgb, a: n.length > 3 ? n[3] : 1 };
            };
            const background = (el: Element) => {
                const layers: { rgb: number[]; a: number }[] = [];
                for (let node: Element | null = el; node; node = node.parentElement) {
                    const layer = parse(getComputedStyle(node).backgroundColor);
                    if (layer.a > 0) layers.push(layer);
                    if (layer.a >= 1) break;
                }
                let rgb = [255, 255, 255];
                for (const layer of layers.reverse()) rgb = rgb.map((c, i) => layer.rgb[i] * layer.a + c * (1 - layer.a));
                return rgb;
            };
            const luminance = (rgb: number[]) => rgb.reduce((sum, c, i) => {
                const v = c / 255;
                return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            }, 0);
            const selectors = ['tr.mt-empty td', '.mt-joined', '.mt-count', '.mt-root-label', '.mt-foot'];
            return selectors.flatMap(selector => [...root.querySelectorAll(selector)].slice(0, 3).map(el => {
                const [hi, lo] = [luminance(parse(getComputedStyle(el).color).rgb), luminance(background(el))].sort((a, b) => b - a);
                return { selector, text: (el.textContent || '').trim().slice(0, 24), ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100 };
            }));
        });
        expect(new Set(checks.map(c => c.selector))).toEqual(new Set(['tr.mt-empty td', '.mt-joined', '.mt-count', '.mt-root-label', '.mt-foot']));
        expect(checks.filter(c => c.ratio < 4.5)).toEqual([]);
    });
}
