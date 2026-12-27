import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import {
    BUILDER, FILTER_ITERATOR, ITERATOR, MAPPER, PREFIX, RULE,
    children, iterator, iteratorFixture, mapper, mapping, type Element,
} from './iterator-fixtures.js';

const PAIR = 'org.apache.commons.lang3.tuple.ImmutablePair';
const row = (page: Page, name: string) => page.locator('tr[data-path]').filter({ has: page.locator(`input.grid-name[value="${name}"]`) });
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

async function openEditor(page: Page, elements: Element[], kind = 'transformer', template = '', dataType?: string) {
    const { fixtures, path, writes, saved } = iteratorFixture(elements, kind, template, dataType);
    await mockEngine(page, fixtures);
    await page.goto(path);
    return async () => {
        const previous = writes();
        await click(page, 'Save Channel');
        await expect.poll(writes).toBe(previous + 1);
        return saved();
    };
}

async function assign(page: Page, element: string, destination: string) {
    await row(page, element).locator('td.num').click();
    await click(page, 'Assign To Iterator');
    const dialog = page.getByRole('dialog', { name: 'Assign To Iterator' });
    await dialog.getByLabel('Iterator', { exact: true }).selectOption({ label: destination });
    await dialog.getByRole('button', { name: 'Use Iterator' }).click();
}

test('a converted empty Iterator can relinquish an index used in sibling scripts', async ({ page }) => {
    const script = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    const save = await openEditor(page, [
        { type: script, name: 'Select column', script: 'var label = "column", i = 7;' },
        { type: script, name: 'New loop', script: '' },
        { type: script, name: 'Read column', script: "channelMap.put('after', i);" },
    ]);
    const middle = page.locator('tr[data-path="1"]');
    await middle.locator('td.num').click();
    await middle.getByRole('combobox').selectOption(ITERATOR);
    await page.getByPlaceholder("msg['OBX']", { exact: true }).fill('msg.group');
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await expect(index).toHaveValue('i');
    expect((await save())[ITERATOR][0].properties.indexVariable).toBe('i');
    await page.reload();
    await middle.locator('td.num').click();
    await index.fill('j');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'false');
    const saved = await save();
    expect(saved[ITERATOR][0].properties.indexVariable).toBe('j');
    expect(saved[script].map((step: Element) => step.script)).toEqual(['var label = "column", i = 7;', "channelMap.put('after', i);"]);
    await page.reload();
    await middle.locator('td.num').click();
    await expect(index).toHaveValue('j');
});

test('assigning a Mapper to its current Iterator applies the parent index', async ({ page }) => {
    const boundDefault = PREFIX + "[i]['OBX.5'][1].toString()";
    const observation = { ...mapper(), defaultValue: boundDefault };
    const save = await openEditor(page, [iterator('Observations', 'i', [observation, { ...mapper(), name: 'Sibling' }])],
        'transformer', '', 'HL7V2');
    const selected = row(page, observation.name).locator('td.num');
    await selected.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move Step Down' }).click();
    const savedMapper = (elements: any) => children(elements, 'Observations')[MAPPER][1];
    expect(savedMapper(await save())).toMatchObject({ mapping: mapping(), defaultValue: boundDefault });

    await click(page, 'Assign To Iterator');
    const dialog = page.getByRole('dialog', { name: 'Assign To Iterator' });
    await expect(dialog.getByLabel('Iterator', { exact: true }).locator('option:checked')).toHaveText('Observations');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toBeHidden();

    await click(page, 'Assign To Iterator');
    await dialog.getByRole('button', { name: 'Use Iterator' }).click();
    expect(savedMapper(await save())).toMatchObject({ mapping: mapping('i'), defaultValue: boundDefault });
    await page.reload();
    await selected.click();
    await expect(page.locator('.step-editor-fill .field:has(label:text-is("Mapping")) input')).toHaveValue(mapping('i'));
});

test('renaming a populated Iterator updates child paths and rejects a nested index in use', async ({ page }) => {
    const observation = { ...mapper(), mapping: PREFIX + '[i].value.toString()' };
    const loop = iterator('Loop', 'i', [observation, iterator('Nested', 'nested', [], [PREFIX + '[i].item'])]);
    loop.properties.prefixSubstitutions = '';
    const save = await openEditor(page, [loop]);
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('');
    await index.pressSequentially('nested');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);
    await index.fill('k');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'false');
    const saved = (await save())[ITERATOR][0].properties;
    expect(saved.indexVariable).toBe('k');
    expect(saved.children[MAPPER][0].mapping).toBe(PREFIX + '[k].value.toString()');
    expect(saved.children[ITERATOR][0].properties.target).toBe(PREFIX + '[k].item');
});

test('editing Iterator prefixes after an index rename keeps the new binding and blank drafts', async ({ page }) => {
    const dependent = (index: string) => PREFIX + `[${index}]['OBX.5']`;
    const save = await openEditor(page, [iterator('Observations', 'i', [], [PREFIX, dependent('i')])]);
    const add = page.getByRole('button', { name: 'New prefix' });
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    const draft = page.getByRole('textbox', { name: 'Prefix 3' });
    await add.click();
    await draft.fill('  ');

    await index.fill('j');
    await add.click();
    await page.getByRole('textbox', { name: 'Prefix 4' }).fill("tmp['OBX']");
    expect((await save())[ITERATOR][0].properties).toMatchObject({
        indexVariable: 'j', prefixSubstitutions: { string: [PREFIX, dependent('j'), "tmp['OBX']"] }
    });
    await expect(draft).toHaveValue('  ');

    await index.fill('k');
    await draft.click();
    await expect(draft).toBeFocused();
    await draft.fill("tmp['value']");
    expect((await save())[ITERATOR][0].properties).toMatchObject({
        indexVariable: 'k', prefixSubstitutions: { string: [PREFIX, dependent('k'), "tmp['value']", "tmp['OBX']"] }
    });
});

test('a nested index rename checks a sibling accumulator and accepts the default script comment', async ({ page }) => {
    const inner = iterator('Inner', 'j', [], [PREFIX + "[i]['OBX.5']"]);
    const save = await openEditor(page, [iterator('Outer', 'i', [{ ...mapper(), mapping: mapping('i') }, inner])]);
    await row(page, 'Inner').locator('td.num').click();
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('_observations');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);

    await click(page, 'Add New Step');
    await page.locator('tr[data-path="0.1.0"] select').selectOption('com.mirth.connect.plugins.javascriptstep.JavaScriptStep');
    await row(page, 'Inner').locator('td.num').click();
    await index.fill('k');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'false');
    expect(children(await save(), 'Outer')[ITERATOR][0].properties.indexVariable).toBe('k');
});

test('renaming a loop index preserves variables shared by sibling JavaScript steps', async ({ page }) => {
    const js = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    const save = await openEditor(page, [
        { type: js, name: 'Remember count', script: 'var count = 41;' },
        iterator('Loop', 'i', [{ ...mapper(), mapping: mapping('i') }]),
        { type: js, name: 'Use count', script: "channelMap.put('count', count);" }
    ]);
    await row(page, 'Loop').locator('td.num').click();
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('count');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);

    await index.fill('position');
    await index.press('Enter');
    const props = (await save())[ITERATOR][0].properties;
    expect(props.indexVariable).toBe('position');
    expect(props.children[MAPPER][0].mapping).toBe(mapping('position'));
});

test('an index edit leaves the original stored mapping when one reference cannot be renamed', async ({ page }) => {
    const expression = PREFIX + '[i][fields[i]]';
    const save = await openEditor(page, [iterator('Loop', 'i', [{ ...mapper(), mapping: expression }])]);
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('j');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText(/Update references the editor cannot rename/)).toBeVisible();
    const target = page.locator('.step-editor-fill .field:has(label:text-is("Iterate On (target)")) input');
    await target.fill(PREFIX + '.children()');
    const stored = (await save())[ITERATOR][0].properties;
    expect(stored.indexVariable).toBe('i');
    expect(stored.children[MAPPER][0].mapping).toBe(expression);
});

test('a dynamic XSLT stylesheet prevents a partial Iterator index rename', async ({ page }) => {
    const xslt = { type: 'com.mirth.connect.plugins.xsltstep.XsltStep', name: 'Dynamic stylesheet',
        sourceXml: "'<r/>'", resultVariable: 'out', template: 'styles[i]' };
    const observation = { ...mapper(), mapping: mapping('i') };
    const save = await openEditor(page, [iterator('Loop', 'i', [observation, xslt])]);
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('j');
    await index.press('Tab');
    await expect(index).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);

    await row(page, observation.name).getByRole('checkbox').uncheck();
    const stored = (await save())[ITERATOR][0].properties;
    expect(stored.indexVariable).toBe('i');
    expect(stored.children[xslt.type][0].template).toBe(xslt.template);
    expect(stored.children[MAPPER][0]).toMatchObject({ enabled: false, mapping: observation.mapping });
});

test('reserved words and generated Mapper variables cannot replace an Iterator index', async ({ page }) => {
    const expression = PREFIX + '[i].value.toString()';
    const save = await openEditor(page, [iterator('Loop', 'i', [{ ...mapper(), mapping: expression }])]);
    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    for (const rejected of ['export', 'import', 'extends', 'super', 'phase', 'Packages', 'Object', 'JSON', 'mapping', '_observations']) {
        await index.fill(rejected);
        await index.press('Enter');
        await expect(index).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);
    }
    const enabled = row(page, 'Observation').getByRole('checkbox');
    await enabled.uncheck();
    for (const rejected of ['mapping', '_observations']) {
        await index.fill(rejected);
        await index.press('Enter');
        await expect(index).toHaveAttribute('aria-invalid', 'true');
        await expect(page.getByText(/Review generated variables/)).toBeVisible();
    }
    await index.fill('positions');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'false');
    const stored = (await save())[ITERATOR][0].properties;
    expect(stored.indexVariable).toBe('positions');
    expect(stored.children[MAPPER][0]).toMatchObject({ enabled: false, mapping: PREFIX + '[positions].value.toString()' });

    await page.reload();
    await enabled.check();
    await expect(index).toHaveValue('positions');
    await index.fill('i');
    await index.press('Enter');
    await expect(index).toHaveAttribute('aria-invalid', 'false');
    const restored = (await save())[ITERATOR][0].properties;
    expect(restored.indexVariable).toBe('i');
    expect(restored.children[MAPPER][0]).toMatchObject({ enabled: true, mapping: expression });
});

test('assign, reload and detach a Mapper with defaults and replacements', async ({ page }) => {
    const observation = mapper();
    observation.defaultValue = mapping('1');
    observation.replacements = { [PAIR]: [{ left: { '@class': 'string', $: mapping('2') }, right: { '@class': 'string', $: mapping('3') } }] };
    const save = await openEditor(page, [observation, iterator('Observations')]);
    await assign(page, observation.name, 'Observations');
    const assigned = children(await save(), 'Observations')[MAPPER][0];
    expect(assigned).toMatchObject({ variable: 'observations', mapping: mapping('i'), defaultValue: mapping('i'), scope: 'CHANNEL' });
    expect(assigned.replacements[PAIR]).toEqual({ left: { '@class': 'string', $: mapping('i') }, right: { '@class': 'string', $: mapping('i') } });
    await page.reload();
    await row(page, observation.name).locator('td.num').click();
    await expect(page.getByRole('textbox', { name: 'Regular Expression 1', exact: true })).toHaveValue(mapping('i'));
    await click(page, 'Remove From Iterator');
    const detached = (await save())[MAPPER][0];
    expect(detached.mapping).toBe(`${PREFIX}['OBX.5'].toString()`);
    expect(JSON.stringify(detached)).not.toContain('[i]');
});

for (const scenario of ['sibling', 'nested', 'legacy namespaced sibling', 'mixed namespace sibling']) {
    test(`a tree-created Mapper uses the ${scenario} Iterator after reload`, async ({ page }) => {
        const create = scenario === 'nested';
        const mixed = scenario === 'mixed namespace sibling';
        const ns = scenario === 'legacy namespaced sibling' || mixed ? 'v:' : '';
        const prefix = ns ? "msg.*::['OBX']" : PREFIX;
        const value = ns ? ".*::['value']" : "['value']";
        const other = mixed ? '<w:OBX><w:value>other</w:value></w:OBX>' : '';
        const xml = `<message xmlns:v="urn:observations" xmlns:w="urn:other"><${ns}OBX><${ns}value>one</${ns}value></${ns}OBX>${other}<${ns}OBX><${ns}value>two</${ns}value></${ns}OBX></message>`;
        const save = await openEditor(page, [iterator('Original', 'i', [], [prefix]), iterator('Destination', 'j', [], [prefix])], 'transformer', xml);
        await row(page, 'Original').locator('td.num').click();
        await page.getByRole('tab', { name: 'Message Trees' }).click();
        const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
        await tree.getByRole('row').filter({ has: page.getByText(ns + 'OBX[1]', { exact: true }) }).locator('.twisty').click();
        await tree.getByRole('row').filter({ has: page.getByText(ns + 'value', { exact: true }) }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
        await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'Yes' }).click();
        const dialog = page.getByRole('dialog', { name: 'Select Iterator' });
        const choice = dialog.getByLabel('Iterator', { exact: true });
        if (create) await choice.selectOption('new');
        else await choice.selectOption({ label: 'Destination' });
        await dialog.getByRole('button', { name: 'Use Iterator' }).click();
        const elements = await save();
        const nested = children(elements, 'Original');
        const mapped = create ? nested[ITERATOR][0].properties.children : children(elements, 'Destination');
        const bound = (index: string) => `${prefix}${index}${value}.toString()`;
        const expression = create ? `${prefix}[i]${value}[j].toString()` : bound('[j]');
        expect(mapped[MAPPER][0].mapping).toBe(expression);
        await page.reload();
        await row(page, mapped[MAPPER][0].name).locator('td.num').click();
        await expect(page.locator('.step-editor-fill .field:has(label:text-is("Mapping")) input')).toHaveValue(expression);
        if (ns) {
            await row(page, 'Destination').locator('td.num').click();
            const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
            await index.fill('k');
            await index.press('Enter');
            const renamed = children(await save(), 'Destination')[MAPPER][0];
            expect(renamed.mapping).toBe(bound('[k]'));
            await row(page, renamed.name).locator('td.num').click();
            await click(page, 'Remove From Iterator');
            expect((await save())[MAPPER][0].mapping).toBe(bound(''));
        }
    });
}

for (const { template, label, selector } of [
    {
        template: '<message xmlns:v="urn:values"><v:value>one</v:value><v:value>two</v:value></message>',
        label: 'v:value[1]', selector: ".*::['value']"
    },
    {
        template: '<message xmlns="urn:values" xmlns:w="urn:other"><value>one</value><w:value>other</w:value><value>two</value></message>',
        label: 'value[1]', selector: "['value']"
    }
]) {
    test(`a tree-created Mapper binds repeated ${label} to its Swing Iterator`, async ({ page }) => {
        const prefix = `msg${selector}`;
        const save = await openEditor(page, [iterator('Values', 'i', [], [prefix])], 'transformer', template);
        await row(page, 'Values').locator('td.num').click();
        await page.getByRole('tab', { name: 'Message Trees' }).click();
        const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
        await tree.getByRole('row').filter({ has: page.getByText(label, { exact: true }) }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
        await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();

        const expression = (index: string) => `${prefix}${index}.toString()`;
        const mapped = children(await save(), 'Values')[MAPPER][0];
        expect(mapped.mapping).toBe(expression('[i]'));
        await page.reload();
        await row(page, 'Values').locator('td.num').click();
        const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
        await index.fill('j');
        await index.press('Enter');
        expect(children(await save(), 'Values')[MAPPER][0].mapping).toBe(expression('[j]'));
        await row(page, mapped.name).locator('td.num').click();
        await click(page, 'Remove From Iterator');
        expect((await save())[MAPPER][0].mapping).toBe(expression(''));
    });
}

test('adding a tree Mapper checks the current index and permits retry after a rename', async ({ page }) => {
    const save = await openEditor(page, [iterator('Loop', 'mapping')], 'transformer', '<m><OBX>one</OBX><OBX>two</OBX></m>');
    await page.getByRole('tab', { name: 'Message Trees' }).click();
    const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
    async function mapRoot() {
        await tree.locator('.mt-root-label').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
        await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No', exact: true }).click();
    }
    await mapRoot();
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await expect(warning).toContainText('Mapper step uses the Iterator index name "mapping"');
    await warning.getByRole('button', { name: 'Close' }).last().click();
    await expect(page.locator('tr[data-path]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toHaveCount(0);

    const index = page.locator('.step-editor-fill .field:has(label:text-is("Index Variable")) input');
    await index.fill('i');
    await index.press('Enter');
    await mapRoot();
    const variable = page.locator('.step-editor-fill .field:has(label:text-is("Variable")) input');
    await expect(variable).toHaveValue('');
    await variable.fill('observations');
    expect(children(await save(), 'Loop')[MAPPER][0].variable).toBe('observations');
});

test('filter Iterator options survive a save and drive the generated predicate', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    const rule = { type: RULE, name: 'Observation rule', operator: 'NONE', field: mapping('i'), condition: 'EXISTS' };
    const save = await openEditor(page, [iterator('Observations', 'i', [rule], [PREFIX], FILTER_ITERATOR)], 'filter');
    // Existing wire models can omit both flags. 4.6.0 reads an absent boolean as false.
    const all = page.getByLabel('Accept Message If');
    const early = page.getByLabel('Break Early');
    await expect(all).toHaveValue('false');
    await expect(early).toHaveValue('false');
    await all.selectOption('true');
    await early.selectOption('true');
    expect((await save())[FILTER_ITERATOR][0]).toMatchObject({
        name: `Accept message if all of the iterations return true for each ${PREFIX}`,
        properties: { intersectIterations: true, breakEarly: true }
    });
    await page.reload();
    await expect(all).toHaveValue('true');
    await expect(early).toHaveValue('true');
    await page.getByRole('tab', { name: 'Generated Script' }).click();
    const script = page.getByRole('tabpanel', { name: 'Generated Script' }).locator('textarea.ce-area');
    await expect(script).toHaveValue(/var _iterator_flag_0 = true;[\s\S]*if \(!\([\s\S]*_iterator_flag_0 = false; break;/);

    await page.getByRole('tab', { name: 'Rule', exact: true }).click();
    await all.selectOption('false');
    await early.selectOption('false');
    expect((await save())[FILTER_ITERATOR][0]).toMatchObject({
        name: `Accept message if at least one of the iterations returns true for each ${PREFIX}`,
        properties: { intersectIterations: false, breakEarly: false }
    });
    await page.getByRole('tab', { name: 'Generated Script' }).click();
    await expect(script).toHaveValue(/var _iterator_flag_0 = false;[\s\S]*if \(\s*\(function[\s\S]*_iterator_flag_0 = true; }/);
});

for (const [prefix, bound] of [[PREFIX, PREFIX + "[i]['value']"], [PREFIX + "['value']", PREFIX + "['value'][i]"]]) {
    test(`a modified inbound tree drop saves a writable Message Builder target under ${prefix}`, async ({ page }) => {
        const builder = { type: BUILDER, name: 'Write observation', messageSegment: '', mapping: "'new'", defaultValue: '', replacements: '' };
        const save = await openEditor(page, [iterator('Observations', 'i', [builder], [prefix])], 'transformer',
            '<m><OBX><value><text>one</text></value></OBX><OBX><value><text>two</text></value></OBX></m>');
        await row(page, builder.name).locator('td.num').click();
        await page.getByRole('tab', { name: 'Message Trees' }).click();
        const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
        for (const name of ['OBX[0]', 'value']) {
            await tree.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }).locator('.twisty').click();
        }
        const source = tree.getByRole('row').filter({ has: page.getByText('text', { exact: true }) });
        const transfer = await page.evaluateHandle(() => new DataTransfer());
        await source.dispatchEvent('dragstart', { dataTransfer: transfer });
        const segment = page.locator('[data-message-segment]');
        await segment.dispatchEvent('drop', { dataTransfer: transfer, altKey: true });
        expect(children(await save(), 'Observations')[BUILDER][0].messageSegment).toBe(bound + "['text']");
    });
}

for (const kind of ['filter', 'transformer']) {
    test(`editing a second ${kind} comparison preserves the first expression across reload`, async ({ page }) => {
        const multiline = "(function(){\r\nreturn 'one';\r\n})()";
        const type = kind === 'filter' ? RULE : 'com.mirth.connect.plugins.destinationsetfilter.DestinationSetFilterStep';
        const save = await openEditor(page, [{ type, name: 'Compare', condition: 'EQUALS', field: mapping(),
            values: { string: [multiline, "'two'"] } }], kind);
        await page.getByRole('textbox', { name: 'Value 2' }).fill("'three'");
        // CRLF expressions use the lossless XML save path. Reload the actual payload.
        expect(await save()).toContain("<values><string>(function(){&#13;&#10;return 'one';&#13;&#10;})()</string><string>'three'</string></values>");
        await page.reload();
        await expect(page.getByRole('textbox', { name: 'Value 1' })).toHaveValue(multiline.replaceAll('\r\n', '\n'));
    });
}

for (const [prefix, bound] of [[PREFIX, PREFIX + "[i]['value']"], [PREFIX + "['value']", PREFIX + "['value'][i]"]]) {
    test(`dropping a repeated tree field into an existing Mapper uses the Iterator over ${prefix}`, async ({ page }) => {
        const save = await openEditor(page, [iterator('Observations', 'i', [mapper()], [prefix])], 'transformer',
            '<m><OBX><value>one</value></OBX><OBX><value>two</value></OBX></m>');
        await row(page, 'Observation').locator('td.num').click();
        await page.getByRole('tab', { name: 'Message Trees' }).click();
        const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
        await tree.getByRole('row').filter({ has: page.getByText('OBX[0]', { exact: true }) }).locator('.twisty').click();
        const field = page.locator('.step-editor-fill .field:has(label:text-is("Mapping")) input');
        await field.fill('');
        await tree.getByRole('row').filter({ has: page.getByText('value', { exact: true }) }).dragTo(field);
        const expression = bound + '.toString()';
        expect(children(await save(), 'Observations')[MAPPER][0].mapping).toBe(expression);
        await expect(field).toHaveValue(expression);
    });
}

test('a standalone namespaced Mapper binds to a Swing wildcard Iterator after save and reload', async ({ page }) => {
    // Six saves and two full reloads can exceed 30 seconds on hosted WebKit.
    test.setTimeout(60_000);
    const prefix = "msg.*::['OBX']";
    const bound = (index: string) => `${prefix}${index}.*::['value'].toString()`;
    const standalone = bound('[2]');
    const authored = "msg[new QName('urn:observations', 'OBX')][1].toString() + ' supplemental'";
    const xml = '<message xmlns:v="urn:observations" xmlns:w="urn:other">'
        + '<v:OBX><v:value>one</v:value></v:OBX><w:OBX><w:value>other</w:value></w:OBX>'
        + '<v:OBX><v:value>two</v:value></v:OBX></message>';
    const sibling = { ...mapper(), name: 'Unrelated' };
    const save = await openEditor(page, [sibling, iterator('Original', 'i', [], [prefix]), iterator('Destination', 'j', [], [prefix])], 'transformer', xml);
    await page.getByRole('tab', { name: 'Message Trees' }).click();
    const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
    await tree.getByRole('row').filter({ has: page.getByText('v:OBX[1]', { exact: true }) }).locator('.twisty').click();
    await tree.getByRole('row').filter({ has: page.getByText('v:value', { exact: true }) }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Map to Variable' }).click();
    await page.getByRole('dialog', { name: 'Select An Option' }).getByRole('button', { name: 'No' }).click();
    const field = (name: string) => page.locator(`.step-editor-fill .field:has(label:text-is("${name}")) input`);
    await field('Default Value').fill(authored);
    const saved = (await save())[MAPPER].find((el: Element) => el.name !== sibling.name);
    expect(saved).toMatchObject({ mapping: standalone, defaultValue: authored });

    await page.reload();
    await row(page, saved.name).locator('td.num').click();
    await expect(field('Mapping')).toHaveValue(standalone);
    await click(page, 'Assign To Iterator');
    const dialog = page.getByRole('dialog', { name: 'Assign To Iterator' });
    await expect(dialog.getByLabel('Iterator', { exact: true }).locator('option:checked')).toHaveText('Original');
    await dialog.getByRole('button', { name: 'Use Iterator' }).click();
    expect(children(await save(), 'Original')[MAPPER][0]).toMatchObject({ mapping: bound('[i]'), defaultValue: authored });

    await page.reload();
    await assign(page, saved.name, 'Destination');
    const reassigned = await save();
    expect(children(reassigned, 'Original')).toBe('');
    expect(children(reassigned, 'Destination')[MAPPER][0]).toMatchObject({ mapping: bound('[j]'), defaultValue: authored });
    await click(page, 'Remove From Iterator');
    const rootMapping = (elements: any) => elements[MAPPER].find((el: Element) => el.name === saved.name);
    expect(rootMapping(await save())).toMatchObject({ mapping: bound(''), defaultValue: authored });

    await assign(page, saved.name, 'Original');
    expect(children(await save(), 'Original')[MAPPER][0].mapping).toBe(bound('[i]'));
    await row(page, saved.name).locator('td.num').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move Step Down' }).click();
    await page.getByRole('dialog', { name: 'Move Step Down' }).getByRole('button', { name: 'OK' }).click();
    expect(rootMapping(await save())).toMatchObject({ mapping: bound(''), defaultValue: authored });
});

test('a namespaced tree drop preserves the draft and accepts a manually indexed Message Segment', async ({ page }) => {
    const prefix = 'msg.env.v::group';
    const builder = { type: BUILDER, name: 'Write value', messageSegment: 'msg.audit', mapping: "'updated'+i" };
    const xml = '<m xmlns:v="urn:v"><env><v:group><value>one</value></v:group><v:group><value>two</value></v:group></env></m>';
    const save = await openEditor(page, [
        { type: 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep', name: 'Namespace', script: "var v=new Namespace('urn:v');" },
        iterator('Groups', 'i', [builder], [prefix])
    ], 'transformer', xml);
    await row(page, builder.name).locator('td.num').click();
    await page.getByRole('tab', { name: 'Message Trees' }).click();
    const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
    for (const name of ['env', 'v:group[0]']) {
        await tree.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }).locator('.twisty').click();
    }
    const segment = page.locator('[data-message-segment]');
    await tree.getByRole('row').filter({ has: page.getByText('value', { exact: true }) }).dragTo(segment);
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await expect(warning).toContainText('Enter its indexed Message Segment manually');
    await warning.getByRole('button', { name: 'Close' }).last().click();
    await expect(segment).toHaveValue(builder.messageSegment);
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toBeHidden();
    const indexed = prefix + '[i].value';
    await segment.fill(indexed);
    await segment.blur();
    expect(children(await save(), 'Groups')[BUILDER][0].messageSegment).toBe(indexed);
    await page.reload();
    await row(page, builder.name).locator('td.num').click();
    await expect(page.locator('[data-message-segment]')).toHaveValue(indexed);
});

test('Message Segment drops preserve the parent Iterator and reject a wildcard attribute write', async ({ page }) => {
    const prefix = "msg.*::['group']";
    const builder = { type: BUILDER, name: 'Write attribute', messageSegment: '', mapping: "'updated'" };
    const xml = '<m xmlns:v="urn:v"><v:group code="first"/><v:group code="second" v:other="qualified"/></m>';
    const save = await openEditor(page, [iterator('Groups', 'i', [builder], [prefix])], 'transformer', xml);
    await row(page, builder.name).locator('td.num').click();
    await page.getByRole('tab', { name: 'Message Trees' }).click();
    const tree = page.getByRole('region', { name: 'Inbound message tree (msg)' });
    await tree.getByRole('row').filter({ has: page.getByText('v:group[1]', { exact: true }) }).locator('.twisty').click();
    const segment = page.locator('[data-message-segment]');
    await tree.getByRole('row').filter({ has: page.getByText('@v:other', { exact: true }) }).dragTo(segment);
    const warning = page.getByRole('dialog', { name: 'Warning' });
    await expect(warning).toContainText('enter a namespace-qualified Message Segment');
    await warning.getByRole('button', { name: 'Close' }).last().click();
    await expect(segment).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Save Channel', exact: true })).toBeHidden();
    await tree.getByRole('row').filter({ has: page.getByText('@code', { exact: true }) }).dragTo(segment);
    expect(children(await save(), 'Groups')[BUILDER][0].messageSegment).toBe(prefix + "[i]['@code']");
});
