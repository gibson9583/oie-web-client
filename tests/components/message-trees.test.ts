// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { MAPPER, treeFixture } from '../../e2e/message-trees-fixtures.js';
import { mountApp } from './app.jsx';
import { click } from './channel-import.js';
import { mapVariable, plugins, press, tab } from './editor-controls.js';

// The 4.6.0 ER7 serializer's output with useStrictParser for a PDQ query ending
// in RCP|I: fields keep their segment names, components take data-type names.
const STRICT_QUERY_ER7 = "MSH|^~\\&|PDQ|HOSP|MPI|HOSP|202610251200||QBP^Q22^QBP_Q21|QRY001|P|2.5.1\nQPD|IHE PDQ Query|QRY001|@PID.5.1^DOE\nRCP|I";
const STRICT_QUERY_XML = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><QBP_Q21 xmlns=\"urn:hl7-org:v2xml\">\n    <MSH>\n        <MSH.1>|</MSH.1>\n        <MSH.2>^~\\&amp;</MSH.2>\n        <MSH.3>\n            <HD.1>PDQ</HD.1>\n        </MSH.3>\n        <MSH.4>\n            <HD.1>HOSP</HD.1>\n        </MSH.4>\n        <MSH.5>\n            <HD.1>MPI</HD.1>\n        </MSH.5>\n        <MSH.6>\n            <HD.1>HOSP</HD.1>\n        </MSH.6>\n        <MSH.7>\n            <TS.1>202610251200</TS.1>\n        </MSH.7>\n        <MSH.9>\n            <MSG.1>QBP</MSG.1>\n            <MSG.2>Q22</MSG.2>\n            <MSG.3>QBP_Q21</MSG.3>\n        </MSH.9>\n        <MSH.10>QRY001</MSH.10>\n        <MSH.11>\n            <PT.1>P</PT.1>\n        </MSH.11>\n        <MSH.12>\n            <VID.1>2.5.1</VID.1>\n        </MSH.12>\n    </MSH>\n    <QPD>\n        <QPD.1>\n            <CE.1>IHE PDQ Query</CE.1>\n        </QPD.1>\n        <QPD.2>QRY001</QPD.2>\n        <QPD.3>\n            <UNKNOWN.1>@PID.5.1</UNKNOWN.1>\n            <UNKNOWN.2>DOE</UNKNOWN.2>\n        </QPD.3>\n    </QPD>\n    <RCP>\n        <RCP.1>I</RCP.1>\n    </RCP>\n</QBP_Q21>\n";

const tree = () => screen.getByRole('region', { name: 'Inbound message tree (msg)' });
const findRow = (name: string) => within(tree()).queryByText(name)?.closest('tr') ?? null;
const row = (name: string) => within(tree()).getByText(name).closest('tr')!;
function expand(name: string) {
    const parent = row(name);
    expect(isInaccessible(parent)).toBe(false);
    fireEvent.click(parent.querySelector('.twisty')!);
}

async function openTrees(options?: Parameters<typeof treeFixture>[0]) {
    const { fixtures, route, writes } = treeFixture(options);
    await mountApp(route, { fixtures, plugins: plugins('connector-vm', 'transformer-steps', 'datatype-hl7v2', 'datatype-xml', 'datatype-dicom') });
    await tab('Message Trees');
    await waitFor(() => expect(tree().querySelector('tbody tr')).toBeTruthy());
    return writes;
}

function filter(value: string) {
    const field = screen.getByRole('textbox', { name: 'Filter fields' });
    fireEvent.input(field, { target: { value } });
}

async function stepField(label: string) {
    const field = await screen.findByText(label, { selector: '.step-editor-fill .field label' });
    return field.closest('.field')!.querySelector('input')!;
}

test('message tree table shows segments, joined values, folded fields and filters', async () => {
    await openTrees();
    expect(tree().querySelector('.mt-root-label')!.textContent).toBe('ADT-A01 (2.5.1) (Admit/Visit Notification)');
    expect(row('PID').textContent).toContain('7 of 13 fields');
    expect(isInaccessible(row('OBX[1]'))).toBe(false);
    // Segments start collapsed, like the Swing tree.
    expect(findRow('PID.1')).toBeNull();

    expand('PID');
    expect(row('PID.5').textContent).toContain('Patient Name');
    expect(row('PID.5').textContent).toContain('DOE^JANE^Q');
    // A lone `.1` component folds into its field: one row, the component's value.
    expect(row('PID.8').textContent).toContain('F');
    expect(row('PID.8').querySelector('.twisty')!.textContent).toBe('');
    expect(row('PID.2').className).toMatch(/mt-empty/);

    await click('Hide empty fields');
    expect(findRow('PID.2')).toBeNull();
    expect(isInaccessible(row('PID.1'))).toBe(false);
    await click('Hide empty fields');
    expect(isInaccessible(row('PID.2'))).toBe(false);

    // A filter expands to every match.
    filter('family');
    expect(row('PID.5.1').textContent).toContain('DOE');
    expect(findRow('MSH')).toBeNull();
    expect(findRow('PID.1')).toBeNull();
    filter('');
    expect(findRow('PID.5.1')).toBeNull();
    expect(isInaccessible(row('MSH'))).toBe(false);

    await click('Expand all', tree());
    expect(isInaccessible(row('PID.5.1'))).toBe(false);
    expect(row('MSH.9.2').textContent).toContain('A01');
    await click('Collapse all', tree());
    expect(findRow('PID.1')).toBeNull();
});

test('strict HL7 component names get no joined value', async () => {
    // The strict (HAPI) parser names fields PID.n but components by data type.
    await openTrees({ serialize: () => '<ADT_A01><PID><PID.1>1</PID.1><PID.5><XPN.1><FN.1>DOE</FN.1></XPN.1><XPN.2>JANE</XPN.2></PID.5></PID></ADT_A01>' });
    expect(row('PID').textContent).toContain('2 fields');
    expand('PID');
    expect(row('PID.5').textContent).toContain('Patient Name');
    expect(row('PID.5').textContent).not.toContain('DOE');
    expand('PID.5');
    expand('XPN.1');
    expect(row('FN.1').textContent).toContain('DOE');
});

test('a folded field keeps its own name for Map to Variable', async () => {
    await openTrees();
    expand('PID');
    await mapVariable(row('PID.8'));
    // Swing uses the displayed field's ancestry for the channel-map key.
    expect((await stepField('Variable')).value).toBe('patientIdentification_administrativeSex');
    expect((await stepField('Mapping')).value).toBe("msg['PID']['PID.8']['PID.8.1'].toString()");
});

test('XML text stays visible beside attributes and through Hide empty fields', async () => {
    // The XML serializer returns this document unchanged.
    const xml = '<record><name kind="legal">DOE^JANE</name><value code="">nonempty text</value><plain>visible plain</plain></record>';
    await openTrees({ dataType: 'XML', template: xml, serialize: () => xml });
    expect(row('name').textContent).toContain('DOE^JANE');
    expect(row('name').querySelector('.mt-joined')).toBeNull();
    expect(row('value').textContent).toContain('nonempty text');
    expand('name');
    expect(row('@kind').textContent).toContain('legal');
    expand('value');
    expect(isInaccessible(row('@code'))).toBe(false);

    await click('Hide empty fields');
    expect(row('value').textContent).toContain('nonempty text');
    expect(findRow('@code')).toBeNull();
    expect(isInaccessible(row('@kind'))).toBe(false);

    filter('doe^jane');
    expect(isInaccessible(row('name'))).toBe(false);
    expect(findRow('plain')).toBeNull();
});

test('DICOM tags keep their values beside their metadata attributes', async () => {
    // The DICOM serializer's output for a generated file; the template holds this XML.
    const dicom = '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<dicom>\n'
        + '    <tag00100010 len="8" tag="00100010" vr="PN">DOE^JANE</tag00100010>\n'
        + '    <tag00100020 len="6" tag="00100020" vr="LO">PR135</tag00100020>\n</dicom>\n';
    await openTrees({ dataType: 'DICOM', template: dicom });
    expect(row('tag00100010').textContent).toContain('DOE^JANE');
    expect(row('tag00100020').textContent).toContain('PR135');
    expand('tag00100010');
    expect(row('@vr').textContent).toContain('PN');
});

test('the Name column can be hidden from the header menu', async () => {
    await openTrees();
    fireEvent.contextMenu(within(tree()).getByRole('columnheader', { name: 'Name' }));
    const name = await screen.findByRole('menuitem', { name: /Name/ });
    // Field and Sample value (it holds the row actions) are pinned.
    expect(screen.queryByRole('menuitem', { name: /Field|Sample value/ })).toBeNull();
    await press(name);
    expect(within(tree()).queryByRole('columnheader', { name: 'Name' })).toBeNull();
    expect(row('PID').textContent).toContain('7 of 13 fields');
});

test('a strict-parser segment with one field keeps its own row and accessor', async () => {
    const writes = await openTrees({ template: STRICT_QUERY_ER7, serialize: () => STRICT_QUERY_XML });
    expect(row('RCP').querySelector('.mt-text')!.textContent).toBe('1 field');
    expand('RCP');
    expect(row('RCP.1').textContent).toContain('I');
    // A data-type component (HD.1) stays under its field.
    expand('MSH');
    expand('MSH.3');
    expect(row('HD.1').textContent).toContain('PDQ');

    await mapVariable(row('RCP'));
    expect((await stepField('Mapping')).value).toBe("msg['RCP'].toString()");
    await click('Save Channel');
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].sourceConnector.transformer.elements[MAPPER][0].mapping).toBe("msg['RCP'].toString()");
});

test('XML tree uses Swing accessors and indexes each wildcard in document order', async () => {
    const xml = '<message xmlns:a="urn:a" xmlns:b="urn:b" xmlns:same="urn:a">'
        + '<a:id>A1</a:id><b:id>B</b:id><same:id>A2</same:id>'
        + '<group xmlns="urn:group" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="numeric" b:type="other-attribute">'
        + '<type>other</type><plain xmlns="">empty namespace</plain></group></message>';
    await openTrees({ dataType: 'XML', template: xml, serialize: () => xml });
    expand('group');
    const expected = [
        ['a:id[0]', "msg.*::['id'][0].toString()"],
        ['b:id', "msg.*::['id'][1].toString()"],
        ['same:id[1]', "msg.*::['id'][2].toString()"],
        ['@xmlns', "msg.*::['group'].namespace('').toString()"],
        ['@xmlns:xsi', "msg.*::['group'].namespace('xsi').toString()"],
        ['@b:type', "msg.*::['group'].@*::['type'][0].toString()"],
        ['@xsi:type', "msg.*::['group'].@*::['type'][1].toString()"],
        ['type', "msg.*::['group'].*::['type'].toString()"],
        ['plain', "msg.*::['group'].*::['plain'].toString()"]
    ];
    for (const [field, accessor] of expected) {
        await press(row(field));
        expect(tree().querySelector('.mt-foot code')!.textContent).toBe(accessor);
    }
});

test('Map to Variable gives colliding tree names distinct saved channel keys', async () => {
    const xml = '<message><patient-id>first</patient-id><patientId>second</patientId><測定>third</測定></message>';
    const writes = await openTrees({ dataType: 'XML', template: xml, serialize: () => xml });
    for (const field of ['patient-id', 'patientId', '測定']) {
        await mapVariable(row(field));
    }
    await click('Save Channel');
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].sourceConnector.transformer.elements[MAPPER]).toMatchObject([
        { name: 'patientid', variable: 'patientid', mapping: "msg['patient-id'].toString()" },
        { name: 'patientid_2', variable: 'patientid_2', mapping: "msg['patientId'].toString()" },
        { name: '測定', variable: '測定', mapping: "msg['測定'].toString()" }
    ]);
});
