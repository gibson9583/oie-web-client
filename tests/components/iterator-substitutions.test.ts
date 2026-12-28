// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import {
    BUILDER, FILTER_ITERATOR, ITERATOR, MAPPER, PREFIX, RULE,
    children, iterator, iteratorFixture, mapper, mapping, type Element,
} from '../../e2e/iterator-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { disposeApp, mountApp } from './app.jsx';

const row = (name: string) => within(document.querySelector<HTMLElement>('.element-list-pane')!).getByDisplayValue(name).closest('tr')!;
const selectRow = (name: string) => fireEvent.click(row(name).querySelector('td.num')!);
const tasks = () => within(document.querySelector<HTMLElement>('.taskbar[data-pane-title]')!);
const click = (name: string) => fireEvent.click(tasks().getByRole('button', { name }));
const dialog = (name: string | RegExp) => within(screen.getByRole('dialog', { name }));
const expectClean = () => expect(tasks().queryByRole('button', { name: 'Save Channel' })).toBeNull();

async function choose(title: string | RegExp, name: string) {
    const buttons = dialog(title).getAllByRole('button', { name });
    await act(async () => { fireEvent.click(buttons.at(-1)!); });
}

function change(field: HTMLElement, value: string) {
    expect(isInaccessible(field)).toBe(false);
    expect(field.matches(':disabled, [readonly]')).toBe(false);
    if (field instanceof HTMLSelectElement) expect(Array.from(field.options, option => option.value)).toContain(value);
    fireEvent.change(field, { target: { value } });
}

interface EditorOptions {
    kind?: string;
    template?: string;
    dataType?: string;
    validate?: (source: string) => string | null;
}

async function openEditor(elements: Element[], { kind, template, dataType, validate }: EditorOptions = {}) {
    const { fixtures, path, writes, saved } = iteratorFixture(elements, kind, template, dataType);
    const submitted: string[] = [];
    const mount = async () => {
        await mountApp(path, {
            plugins: [{ id: 'transformer-steps', version: '1.0.0', entry: '/plugins/transformer-steps/web/plugin.js' }],
            fixtures: {
                ...fixtures,
                'POST /javascript/_validate': (request: EngineRequest) => {
                    const script = String(request.postData());
                    submitted.push(script);
                    return { error: validate?.(script) ?? null };
                },
            },
        });
        await screen.findByRole('button', { name: 'Back to Channel' });
    };
    await mount();
    const reload = async () => { await disposeApp(); await mount(); };
    const save = async () => {
        const previous = writes();
        await act(async () => { click('Save Channel'); });
        expect(writes()).toBe(previous + 1);
        expectClean();
        return saved();
    };
    return { save, reload, submitted };
}

const assignTitle = 'Assign To Iterator';

async function assign(element: string, destination: string) {
    selectRow(element);
    click(assignTitle);
    const select = dialog(assignTitle).getByLabelText('Iterator');
    change(select, within(select).getByRole<HTMLOptionElement>('option', { name: destination }).value);
    await choose(assignTitle, 'Use Iterator');
}

for (const create of [true, false]) {
    test(`assign a Mapper below a repeated sample row to a ${create ? 'new' : 'Swing-authored'} Iterator`, async () => {
        const target = PREFIX + "['OBX.5']";
        const source = { ...mapper(), mapping: PREFIX + "[0]['OBX.5']['OBX.5.1'].toString()" };
        const existing = iterator('All values', 'i', [], [target]);
        const { save } = await openEditor(create ? [source] : [source, existing], { dataType: 'HL7V2' });
        if (create) {
            click(assignTitle);
            change(dialog(assignTitle).getByLabelText('Iterate On'), target);
            await choose(assignTitle, 'Use Iterator');
        } else await assign(source.name, existing.name);
        const props = (await save())[ITERATOR][0].properties;
        expect(props.target).toBe(target);
        expect(props.children[MAPPER][0].mapping).toBe(target + "[i]['OBX.5.1'].toString()");
    });
}

test('a fallback expression offers the same single new-Iterator target as Swing', async () => {
    const expression = mapping() + " || 'unknown'";
    const { save } = await openEditor([{ ...mapper(), mapping: expression }]);
    click(assignTitle);
    expect(dialog(assignTitle).getByLabelText<HTMLSelectElement>('Iterate On').value).toBe(expression);
    await choose(assignTitle, 'Cancel');
    expect(document.querySelectorAll('tr[data-path]')).toHaveLength(1);
    expectClean();
    click(assignTitle);
    await choose(assignTitle, 'Use Iterator');
    const props = (await save())[ITERATOR][0].properties;
    expect(props.target).toBe(expression);
    expect(props.children[MAPPER][0].mapping).toBe(expression + '[i]');
});

test('assignment preserves the Message Builder target for a qualified child inside the loop', async () => {
    const prefix = "tmp['group']";
    const step = { type: BUILDER, name: 'Write value', mapping: "'changed'", messageSegment: "tmp['group'][0][new QName('urn:value','child')]" };
    const { save } = await openEditor([step, iterator('Rows', 'i', [], [prefix])], { dataType: 'XML' });
    await assign(step.name, 'Rows');
    expect(children(await save(), 'Rows')[BUILDER][0]).toMatchObject({
        mapping: step.mapping, messageSegment: "tmp['group'][i][new QName('urn:value','child')]"
    });
});

for (const { name, dataType, prefix, suffix } of [
    { name: 'HL7 regex cleanup', dataType: 'HL7V2', prefix: PREFIX, suffix: "['OBX.5'].toString().replace(/-/g, '')" },
    { name: 'wildcard XML regex cleanup', dataType: 'XML', prefix: "msg.*::['row']", suffix: "['value'].toString().replace(/-/g, '')" },
]) {
    test(`assigning and detaching a Mapper preserves its ${name} and first-row selector`, async () => {
        const original = prefix + '[0]' + suffix;
        const { save, reload } = await openEditor([{ ...mapper(), mapping: original }, iterator('Groups', 'i', [], [prefix])],
            { dataType });
        await assign('Observation', 'Groups');
        expect(children(await save(), 'Groups')[MAPPER][0].mapping).toBe(prefix + '[i][0]' + suffix);
        await reload();
        selectRow('Observation');
        click('Remove From Iterator');
        expect((await save())[MAPPER][0].mapping).toBe(original);
    });
}

test(`a JSON regex Mapper reads each object in ${PREFIX} and the first object on detach`, async () => {
    const path = (index: string) => `${PREFIX}[${index}]['OBX.5'].toString().replace(/-/g, '')`;
    const { save, reload } = await openEditor([{ ...mapper(), mapping: path('0') }, iterator('Groups')], { dataType: 'JSON' });
    await assign('Observation', 'Groups');
    expect(children(await save(), 'Groups')[MAPPER][0].mapping).toBe(path('i'));
    await reload();
    selectRow('Observation');
    click('Remove From Iterator');
    expect((await save())[MAPPER][0].mapping).toBe(path('0'));
});

test('a new Iterator preserves an existing column selector from a preceding script', async () => {
    const mapping = "msg['rows'][0]['values'][i]";
    const { save } = await openEditor([
        { type: 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep', name: 'Choose column', script: 'var i = 1;' },
        { ...mapper(), mapping }
    ]);
    selectRow('Observation');
    click(assignTitle);
    change(dialog(assignTitle).getByLabelText('Iterate On'), "msg['rows']");
    expect(dialog(assignTitle).getByLabelText<HTMLInputElement>('Index Variable').value).toBe('j');
    await choose(assignTitle, 'Use Iterator');
    const props = (await save())[ITERATOR][0].properties;
    expect(props.indexVariable).toBe('j');
    expect(props.children[MAPPER][0].mapping).toBe("msg['rows'][j]['values'][i]");
});

test('moving a child and its Iterator preserves the stored mapping and default', async () => {
    const expression = PREFIX + "[i]['OBX.5'][1].toString()";
    const observation = { ...mapper(), mapping: expression, defaultValue: expression };
    const { save } = await openEditor([iterator('Loop', 'i', [observation, { ...mapper(), name: 'Inner sibling' }]),
        { ...mapper(), name: 'Outer sibling' }]);
    for (const [element, path] of [['Observation', '0.1'], ['Loop', '1']]) {
        fireEvent.contextMenu(row(element).querySelector('td.num')!);
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Move Step Down' }));
        expect(row(element).dataset.path).toBe(path);
    }
    expect(children(await save(), 'Loop')[MAPPER][1]).toMatchObject({ mapping: expression, defaultValue: expression });
});

test('reassigning a response Message Builder moves its source and writable target', async () => {
    const outbound = "tmp['OBX']";
    const builder = { type: BUILDER, name: 'Build observation', mapping: `${PREFIX} [i].value.toString()`,
        messageSegment: `${outbound} [i].value`, defaultValue: '', replacements: '' };
    const prefixes = [PREFIX, outbound];
    const { save } = await openEditor([iterator('First', 'i', [builder], prefixes), iterator('Second', 'j', [], prefixes)], { kind: 'response' });
    await assign(builder.name, 'Second');
    const elements = await save();
    expect(children(elements, 'First')).toBe('');
    expect(children(elements, 'Second')[BUILDER][0]).toMatchObject({ mapping: `${PREFIX}[j].value.toString()`, messageSegment: `${outbound}[j].value` });
});

test('filter rules substitute their field and comparison values', async () => {
    const rule = { type: RULE, name: 'Compare observations', field: mapping(), condition: 'EQUALS', values: { string: [mapping('1'), "'unchanged'"] }, operator: 'NONE' };
    const { save } = await openEditor([rule, iterator('Filter observations', 'i', [], [PREFIX], FILTER_ITERATOR)], { kind: 'filter' });
    await assign(rule.name, 'Filter observations');
    expect(children(await save(), 'Filter observations', FILTER_ITERATOR)[RULE][0]).toMatchObject({
        field: mapping('i'), values: { string: [mapping('i'), "'unchanged'"] }
    });
    click('Remove From Iterator');
    expect(JSON.stringify((await save())[RULE][0])).not.toContain('[i]');
});

test('detaching a nested child keeps the outer Iterator index and its sibling order', async () => {
    const outer = PREFIX + '[i]';
    const inner = outer + "['OBX.5']";
    const child = { ...mapper(), mapping: inner + "[j]['OBX.5.1'].toString()" };
    const { save } = await openEditor([iterator('Outer', 'i', [iterator('Inner', 'j', [child], [inner]), { ...mapper(), name: 'Next' }])]);
    selectRow(child.name);
    click('Remove From Iterator');
    const siblings = children(await save(), 'Outer');
    expect(siblings[ITERATOR][0].properties.children).toBe('');
    expect(siblings[MAPPER].map((el: Element) => el.name)).toEqual(['Next', child.name]);
    expect(siblings[MAPPER][1].mapping).toBe(inner + "['OBX.5.1'].toString()");
});

test('cancelling the chooser or losing its source leaves the destination untouched', async () => {
    const { save } = await openEditor([mapper(), iterator('Destination')]);
    selectRow('Observation');
    click(assignTitle);
    await choose(assignTitle, 'Cancel');
    expect(row('Observation').dataset.path).toBe('0');
    click(assignTitle);
    change(dialog(assignTitle).getByLabelText('Iterator'), 'new');
    fireEvent.click(tasks().getByRole('button', { name: 'Delete Step', hidden: true }));
    await choose(assignTitle, 'Use Iterator');
    expect(dialog(assignTitle).getByRole('alert').textContent).toContain('iterator context changed');
    await choose(assignTitle, 'Cancel');
    const elements = await save();
    expect(elements[ITERATOR]).toHaveLength(1);
    expect(children(elements, 'Destination')).toBe('');
});

function tab(name: string) {
    const tab = screen.getByRole('tab', { name });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
}

async function openTree() {
    tab('Message Trees');
    const tree = screen.getByRole('region', { name: 'Inbound message tree (msg)' });
    await within(tree).findByRole('treegrid');
    const treeRow = (label: string) => within(tree).getByText(label).closest('tr')!;
    const toggle = (label: string) => fireEvent.click(treeRow(label).querySelector('.twisty')!);
    const map = async (label?: string, action = 'Map to Variable', prompt = true) => {
        fireEvent.contextMenu(label ? treeRow(label) : tree.querySelector('.mt-root-label')!);
        fireEvent.click(await screen.findByRole('menuitem', { name: action }));
        if (prompt) await choose('Select An Option', 'No');
    };
    return { toggle, map };
}

function field(label: string) {
    return within(document.querySelector<HTMLElement>('.step-editor-fill')!).getByText(label, { selector: 'label' })
        .closest('.field')!.querySelector('input')!;
}

test('mapping a repeated leaf under a qualified parent uses the configured Iterator index', async () => {
    const prefix = "msg.*::['group'].*::['value']";
    const template = '<m xmlns:v="urn:v"><v:group><v:value>one</v:value><v:value>two</v:value></v:group></m>';
    const { save, reload } = await openEditor([iterator('Values', 'i', [], [prefix])], { template });
    selectRow('Values');
    const tree = await openTree();
    tree.toggle('v:group');
    await tree.map('v:value[1]');
    const mapped = children(await save(), 'Values')[MAPPER][0];
    expect(mapped.mapping).toBe(prefix + '[i].toString()');
    await reload();
    selectRow(mapped.name);
    expect(field('Mapping').value).toBe(mapped.mapping);
});

test('a whole-message Mapper inside an Iterator leaves the key for the author', async () => {
    const { save } = await openEditor([iterator('Loop', 'i', [{ ...mapper(), variable: 'msg' }])],
        { template: '<Envelope><id>1</id></Envelope>' });
    selectRow('Loop');
    const tree = await openTree();
    await tree.map();
    const variable = field('Variable');
    expect(variable.value).toBe('');
    change(variable, 'envelope');
    expect(children(await save(), 'Loop')[MAPPER][1]).toMatchObject({ name: 'envelope', variable: 'envelope', mapping: 'msg.toString()' });
});

async function dismissConflict() {
    const warning = await screen.findByRole('dialog', { name: 'Warning' });
    expect(warning.textContent).toContain('Mapper step uses the Iterator index name "mapping"');
    await choose('Warning', 'Close');
}

test('assigning a subtree checks the destination index before moving any steps', async () => {
    const { save } = await openEditor([iterator('Source', 'j', [mapper()]), iterator('Conflict', 'mapping'), iterator('Safe')]);
    await assign('Source', 'Conflict');
    await dismissConflict();
    expect(row('Source').dataset.path).toBe('0');
    expect(row('Observation').dataset.path).toBe('0.0');
    expectClean();

    await assign('Observation', 'Safe');
    const stored = await save();
    expect(children(stored, 'Safe')[MAPPER][0].mapping).toBe(mapping('i'));
    expect(children(stored, 'Conflict')).toBe('');
});

test('response transformer Add and type conversion preserve a conflicting Iterator draft', async () => {
    const js = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    await openEditor([iterator('Loop', 'mapping', [{ type: js, name: 'Existing', script: '' }])], { kind: 'response' });
    click('Add New Step');
    await dismissConflict();
    change(within(row('Existing')).getByRole('combobox'), MAPPER);
    await dismissConflict();
    expect(within(row('Existing')).getByRole<HTMLSelectElement>('combobox').value).toBe(js);
    expect(document.querySelectorAll('tr[data-path]')).toHaveLength(2);
    expectClean();
});

test('validation identifies the affected Mapper in a previously saved conflicting loop', async () => {
    await openEditor([iterator('Loop', 'mapping', [{ ...mapper(), mapping: mapping('mapping') }])]);
    selectRow('Observation');
    for (const task of ['Validate Step', 'Validate Transformer']) {
        click(task);
        const title = /Error validating transformer steps/i;
        const error = await screen.findByRole('dialog', { name: title });
        expect(error.textContent).toContain('step 0-0');
        expect(error.textContent).toContain('Mapper step uses the Iterator index name "mapping"');
        await choose(title, 'Close');
    }
});

test('mapping a field reserves keys from nested XSLT and existing Mappers', async () => {
    const xslt = { type: 'com.mirth.connect.plugins.xsltstep.XsltStep', name: 'Transform', resultVariable: 'msg' };
    const { save } = await openEditor([{ ...mapper(), variable: 'msg_2' }, iterator('Loop', 'i', [xslt])],
        { template: '<Envelope><msg>1</msg></Envelope>' });
    const tree = await openTree();
    await tree.map('msg');
    expect((await save())[MAPPER][1]).toMatchObject({ name: 'msg_3', variable: 'msg_3', mapping: "msg['msg'].toString()" });
});

test('a tree Mapper preserves authored locals in the same transformer function', async () => {
    const js = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    const { save } = await openEditor([
        { type: js, name: 'Remember', script: "var _msg = 'prior';" },
        iterator('Loop'),
        { type: js, name: 'Publish', script: "channelMap.put('after', _msg); // _msg_2" }
    ], { template: '<m><msg>field</msg><OBX>one</OBX><OBX>two</OBX></m>' });
    selectRow('Loop');
    const tree = await openTree();
    await tree.map('msg');
    expect(children(await save(), 'Loop')[MAPPER][0]).toMatchObject({ name: 'msg_2', variable: 'msg_2' });
});

test('a tree Mapper reserves the normalized accumulators in its outer Iterator across map scopes', async () => {
    const existing = { ...mapper(), variable: 'msg', scope: 'CONNECTOR' };
    const nested = iterator('Inner', 'j', [{ ...mapper(), variable: 'm-sg_2', scope: 'RESPONSE' }]);
    const independent = iterator('Other', 'k', [{ ...mapper(), variable: 'msg_3', scope: 'CONNECTOR' }]);
    const { save } = await openEditor([iterator('Loop', 'i', [existing, nested]), independent], { template: '<m><msg>field</msg></m>' });
    selectRow('Loop');
    const tree = await openTree();
    await tree.map('msg');
    expect(children(await save(), 'Loop')[MAPPER].map((step: Element) => [step.variable, step.scope]))
        .toEqual([['msg', 'CONNECTOR'], ['msg_3', 'CHANNEL']]);
});

test('a tree Mapper preserves literal channel-map writes from JavaScript steps', async () => {
    const script = [
        "var note = <note>original</note>; channelMap.put('msg', note.toString());",
        'var url = "https://example.test/"; $c("msg_2", url);',
        "// channelMap.put('msg_3', 'comment');",
        "$c('msg_3'); connectorMap.put('msg_3', 'local');"
    ].join('\n');
    const { save } = await openEditor([{ type: 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep', name: 'Publish', script }],
        { template: '<m><msg>field</msg></m>' });
    const tree = await openTree();
    await tree.map('msg');
    expect((await save())[MAPPER][0]).toMatchObject({ name: 'msg_3', variable: 'msg_3' });
});

test('tree-created Mappers keep separate map keys for identically named leaves', async () => {
    const { save } = await openEditor([], { template: '<m><sending><id>A</id></sending><receiving><id>B</id></receiving></m>' });
    const tree = await openTree();
    for (const branch of ['sending', 'receiving']) {
        tree.toggle(branch);
        await tree.map('id');
        tree.toggle(branch);
    }
    expect((await save())[MAPPER].map((el: Element) => [el.name, el.variable])).toEqual([['sending_id', 'sending_id'], ['receiving_id', 'receiving_id']]);
});

const typeSelect = (path = 0) => document.querySelector<HTMLSelectElement>(`tr[data-path="${path}"] td:last-child select`)!;

for (const kind of ['filter', 'transformer']) {
    const filter = kind === 'filter';
    const iteratorType = filter ? FILTER_ITERATOR : ITERATOR;
    const noun = filter ? 'Rule' : 'Step';
    const title = `Change ${noun} Type`;

    test(`a populated ${kind} Iterator retains its children until deletion is confirmed`, async () => {
        const leaf = filter ? { type: RULE, name: 'Child', operator: 'NONE', field: mapping('i'), condition: 'EXISTS' }
            : { ...mapper(), name: 'Child', mapping: mapping('i') };
        const { save } = await openEditor([iterator('Parent', 'i', [leaf], [PREFIX], iteratorType), { ...leaf, name: 'Sibling' }], { kind });
        change(typeSelect(), leaf.type);
        await choose(title, 'OK');
        expect(typeSelect().value).toBe(iteratorType);
        selectRow('Parent');
        click(`Delete ${noun}`);
        await choose(`Delete ${noun}`, 'Cancel');
        expect(row('Child').dataset.path).toBe('0.0');
        expectClean();
        click(`Delete ${noun}`);
        await choose(`Delete ${noun}`, 'OK');
        const elements = await save();
        expect(elements[iteratorType]).toBeUndefined();
        expect(elements[leaf.type].map((el: Element) => el.name)).toEqual(['Sibling']);
    });

    const emptyName = filter ? 'Accept message if at least one of the iterations returns true for each ...' : 'For each ...';

    async function confirmChange(next: string, original: string) {
        change(typeSelect(), next);
        expect(screen.getByRole('dialog', { name: title }).textContent).toContain('lose all of the current data');
        await choose(title, 'No');
        expect(typeSelect().value).toBe(original);
        expectClean();
        change(typeSelect(), next);
        await choose(title, 'Yes');
    }

    test(`changing a configured empty ${kind} Iterator can be cancelled before any settings are lost`, async () => {
        const next = filter ? RULE : MAPPER;
        const source = { ...iterator('Configured', 'j', [], [PREFIX], iteratorType), enabled: false };
        const { save } = await openEditor([source], { kind });
        await confirmChange(next, iteratorType);
        const saved = await save();
        expect(saved[iteratorType]).toBeUndefined();
        expect(saved[next][0]).toMatchObject({ name: '', enabled: true });
        change(typeSelect(), iteratorType);
        expect(screen.queryByRole('dialog', { name: title })).toBeNull();
        expect(typeSelect().value).toBe(iteratorType);
        expect(row(emptyName).dataset.path).toBe('0');
    });

    test(`converting a configured ${kind} element to an Iterator requires confirmation`, async () => {
        const original = filter
            ? { type: RULE, name: 'First value', field: mapping(), condition: 'EQUALS', values: { string: "'one'" } }
            : mapper();
        const { save } = await openEditor([{ ...original, enabled: false }], { kind });
        await confirmChange(iteratorType, original.type);
        expect((await save())[iteratorType][0]).toMatchObject({
            enabled: true, properties: { target: '', indexVariable: 'i' }, name: emptyName
        });
    });

    test(`converting a Swing JavaScript ${kind} prompts only for the authored script`, async () => {
        const type = filter ? 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule' : 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
        const script = filter ? 'return false;' : "channelMap.put('seen', true);";
        const { save } = await openEditor([
            { type, name: 'Blank', script: null }, { type, name: 'Authored', script }
        ], { kind });
        change(typeSelect(0), iteratorType);
        expect(typeSelect(0).value).toBe(iteratorType);
        expect(screen.queryByRole('dialog')).toBeNull();
        change(typeSelect(1), iteratorType);
        await choose(title, 'No');
        expect(typeSelect(1).value).toBe(type);
        const elements = await save();
        expect(elements[type][0]).toMatchObject({ name: 'Authored', script });
        expect(elements[iteratorType]).toHaveLength(1);
    });
}

test('deleting the last child selects the following visible step', async () => {
    const last = { ...mapper(), name: 'Last child' };
    await openEditor([iterator('Parent', 'i', [last]), { ...mapper(), name: 'Next step' }]);
    selectRow(last.name);
    click('Delete Step');
    expect(row('Next step').classList.contains('selected')).toBe(true);
    expect(isInaccessible(row('Parent'))).toBe(false);
});

test('a moved rule reports its current Swing sequence number in the grid and validation error', async () => {
    const rule = { type: RULE, name: 'Incomplete', condition: 'EXISTS', field: '', operator: 'NONE' };
    await openEditor([rule, iterator('Parent', 'i', [], [PREFIX], FILTER_ITERATOR)], { kind: 'filter' });
    await assign(rule.name, 'Parent');
    expect(row(rule.name).querySelector('td.num')!.textContent).toBe('0-0');
    click('Validate Rule');
    expect((await screen.findByRole('dialog')).textContent).toContain('filter rule 0-0 ("Incomplete")');
});

test('a backtick-quoted field offers the repeating segment and saves the chosen index', async () => {
    const observation = { ...mapper(), mapping: PREFIX + '[1][`value`].toString()' };
    const { save, reload } = await openEditor([observation]);
    click(assignTitle);
    expect(dialog(assignTitle).getByLabelText<HTMLSelectElement>('Iterate On').value).toBe(PREFIX);
    await choose(assignTitle, 'Use Iterator');
    const parent = (await save())[ITERATOR][0];
    expect(parent.properties.children[MAPPER][0].mapping).toBe(PREFIX + '[i][`value`].toString()');
    await reload();
    selectRow(observation.name);
    click('Remove From Iterator');
    expect((await save())[MAPPER][0].mapping).toBe(PREFIX + '[`value`].toString()');
});

function generatedScript() {
    tab('Generated Script');
    const panel = screen.getByRole('tabpanel', { name: 'Generated Script' });
    return panel.querySelector<HTMLTextAreaElement>('textarea.ce-area')!.value;
}

test('a Message Builder preview creates missing output objects and XML segments inside its Iterator', async () => {
    const target = "tmp['observations'][i]['value']";
    await openEditor([iterator('Observations', 'i', [
        { type: BUILDER, name: 'Set value', messageSegment: target, mapping: mapping('i') }
    ])]);
    selectRow('Observations');
    const script = generatedScript();
    expect(script).toContain("createSegment('observations', tmp, i)");
    expect(script).toContain("tmp['observations'] = [];");
    expect(script).toContain("tmp['observations'][i] = {};");
    expect(script).toContain(target + ' = validate(');
});

test('Back checks a JavaScript sibling inside an Iterator with a custom Builder target', async () => {
    const { submitted } = await openEditor([iterator('Custom target', 'i', [
        { type: BUILDER, name: 'Set value', messageSegment: "tmp.rows[i][chooseKey({fallback: 'value'})]", mapping: "'ok'" },
        { type: 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep', name: 'Unfinished', script: 'var unfinished = ;' }
    ])], { validate: script => script.includes('var unfinished = ;') ? 'syntax error' : null });
    click('Back to Channel');
    await screen.findByRole('dialog', { name: 'Error validating transformer steps' });
    expect(submitted).toContainEqual(expect.stringContaining('var unfinished = ;'));
    expect(location.href).toMatch(/transformer\/0$/);
});

test('an opaque Message Builder target reports incomplete Iterator validation and still checks siblings', async () => {
    const target = "tmp.rows[i][chooseKey({fallback: 'value'})]";
    const { submitted } = await openEditor([iterator('Custom target', 'i', [
        { type: BUILDER, name: 'Set value', messageSegment: target, mapping: "'value'" }
    ]), mapper()]);
    selectRow('Custom target');
    const warning = 'Use Swing to preview or validate its Iterator';
    expect(generatedScript()).toContain(warning);
    click('Validate Step');
    expect((await screen.findByRole('dialog', { name: 'Warning' })).textContent).toContain(warning);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toContain(target);
    await choose('Warning', 'Close');
    click('Validate Transformer');
    expect((await screen.findByRole('dialog', { name: 'Warning' })).textContent).toContain(warning);
    expect(submitted).toHaveLength(3);
    expect(submitted[1]).toBe(submitted[0]);
    expect(submitted[2]).toContain("channelMap.put('observations'");
});

test('assigning a filter rule creates a short-circuiting Iterator', async () => {
    const rule = { type: RULE, name: 'Observation rule', operator: 'NONE', field: mapping(), condition: 'EXISTS' };
    const { save, reload } = await openEditor([rule], { kind: 'filter' });
    selectRow(rule.name);
    click(assignTitle);
    await choose(assignTitle, 'Use Iterator');
    const props = (await save())[FILTER_ITERATOR][0].properties;
    expect(props).toMatchObject({ target: PREFIX, intersectIterations: false, breakEarly: true });
    expect(props.children[RULE][0].field).toBe(mapping('i'));
    await reload();
    fireEvent.click(document.querySelector('.element-list-pane tr[data-path="0"] td.num')!);
    expect(generatedScript()).toMatch(/_iterator_flag_0 = true; break;[\s\S]*return _iterator_flag_0;/);
});

test('editing a second Iterator prefix preserves a multiline computed prefix through assignment', async () => {
    const prefix = "msg.*::[(function() {\n  return 'OBX';\n})()]";
    const { save, reload } = await openEditor([iterator('Observations', 'i', [], [prefix]),
        { ...mapper(), mapping: prefix + '[0].value.toString()' }]);
    selectRow('Observations');
    fireEvent.click(screen.getByRole('button', { name: 'New prefix' }));
    change(screen.getByRole('textbox', { name: 'Prefix 2' }), "  tmp['OBX'] ");
    expect((await save())[ITERATOR][0].properties.prefixSubstitutions.string).toEqual([prefix, "  tmp['OBX'] "]);
    await reload();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Prefix 1' }).value).toBe(prefix);
    await assign('Observation', 'Observations');
    expect(children(await save(), 'Observations')[MAPPER][0].mapping).toBe(prefix + '[i].value.toString()');
});

test('an ambiguous prefix returned by 4.6.0 never matches unrelated Mapper fields', async () => {
    const parent = iterator('Observations');
    // The shipped JSON writer represents the String prefix "null" as JSON null.
    parent.properties.prefixSubstitutions = { string: [PREFIX, null] };
    const step = { ...mapper(), defaultValue: "channelMap.get('fallback')" };
    const { save, reload } = await openEditor([parent, step]);
    await assign(step.name, parent.name);
    const assigned = children(await save(), parent.name)[MAPPER][0];
    expect(assigned).toMatchObject({ mapping: mapping('i'), defaultValue: step.defaultValue });
    await reload();
    selectRow(step.name);
    expect(field('Default Value').value).toBe(step.defaultValue);
});

for (const { prefix, xml, branch, field, warning, chooser } of [
    { prefix: "msg.*::['value']", xml: '<m xmlns:v="urn:v" xmlns:w="urn:w"><v:value>one</v:value><w:value>two</w:value></m>',
        branch: '', field: 'w:value', warning: 'To write this namespaced field, enter a namespace-qualified Message Segment in the Message Builder.', chooser: false },
    { prefix: "msg['@code']", xml: '<m code="one"><entry/></m>', branch: '', field: '@code',
        warning: 'Choose an Iterator over the parent element to write its attribute.', chooser: true },
    { prefix: "msg[new QName('urn:v', 'group')]", xml: '<m xmlns:v="urn:v"><v:group><value>one</value></v:group></m>',
        branch: 'v:group', field: 'value', warning: 'The Iterator uses a different selector for this repeating field.', chooser: true },
    { prefix: "msg[new QName('urn:v', 'group')]", xml: '<m xmlns:v="urn:v"><v:group><value>one</value></v:group><v:group><value>two</value></v:group></m>',
        branch: 'v:group[1]', field: 'value', warning: 'The Iterator uses a different selector for this repeating field. Enter its indexed Message Segment manually.', chooser: true }
]) {
    test(`the editor prevents an ineffective write to ${branch}/${field} under ${prefix}`, async () => {
        await openEditor([iterator('Values', 'i', [], [prefix])], { template: xml });
        selectRow('Values');
        const tree = await openTree();
        if (branch) tree.toggle(branch);
        await tree.map(field, 'Map to Message', chooser);
        expect((await screen.findByRole('dialog', { name: 'Warning' })).textContent).toContain(warning);
        await choose('Warning', 'Close');
        expect(document.querySelector('tr[data-path="0.0"]')).toBeNull();
        expectClean();
    });
}

test('assigning a Message Builder preserves a manually qualified writable target', async () => {
    const prefix = "msg.*::['OBX']";
    const target = "msg[new QName('urn:observations', 'OBX')][1][new QName('urn:observations', 'value')]";
    const step = { type: BUILDER, name: 'Write observation', messageSegment: target, mapping: '', defaultValue: '', replacements: '' };
    const parent = iterator('Observations', 'i', [], [prefix]);
    const { save } = await openEditor([step, parent]);
    await assign(step.name, parent.name);
    expect(children(await save(), parent.name)[BUILDER][0].messageSegment).toBe(target);
});
