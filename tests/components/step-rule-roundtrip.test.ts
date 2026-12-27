// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, within } from '@testing-library/react';
import { click, fill } from './channel-import.js';
import { editor, select } from './connector-panel.js';
import { press, tab, visibleField } from './editor-controls.js';
import { CASES, channelWithSourceElement } from '../../e2e/step-rule-fixtures.js';

for (const c of CASES.filter(c => !['JavaScript Rule', 'JavaScript Step', 'XSLT Step'].includes(c.label))) {
    test(`${c.label} (${c.kind}) round-trips its element`, async () => {
        const id = `rt-el-${c.label.toLowerCase().replace(/\s+/g, '-')}`;
        const channel = channelWithSourceElement(id, c.kind, c.class, c.element());
        const { api, writes } = await editor(channel);
        await screen.findByRole('tab', { name: 'Summary' });
        const loaded = await api.channels.get(id);
        const source = loaded!.sourceConnector as Record<string, any>;
        const original = source[c.kind].elements[c.class];
        const loadedElement = [original].flat()[0];
        await tab('Source');
        const editLabel = c.kind === 'filter' ? /^Edit Filter/ : /^Edit Transformer/;
        await press(await screen.findByRole('button', { name: editLabel }));
        const row = await visibleField<HTMLElement>('table.dt tbody tr');
        await press(row.querySelector('td.num')!);
        await visibleField('.step-editor-fill .panel');
        const enabled = within(row).getByRole<HTMLInputElement>('checkbox');
        expect(enabled.checked).toBe(true);
        await press(enabled);
        await click('Save Channel');
        expect(writes).toHaveLength(1);
        const sent = writes[0].postDataJSON().channel;
        const target = c.kind === 'filter' ? sent.sourceConnector.filter : sent.sourceConnector.transformer;
        // The tree editor always serializes iterator children as an elements
        // collection, including an empty collection when XML parsed it as null.
        if (c.class === 'com.mirth.connect.model.IteratorStep' || c.class === 'com.mirth.connect.model.IteratorRule') {
            loadedElement.properties.children = '';
        }
        const expected = { [c.class]: [{ ...loadedElement, enabled: false, sequenceNumber: '0' }] };
        expect(target.elements).toEqual(expected);
    });
}

for (const label of ['Mapper Step', 'Rule Builder Rule', 'Destination Set Filter Step', 'Iterator Rule']) {
    test(`${label} keeps its imported name until a naming property changes`, async () => {
        const c = CASES.find(entry => entry.label === label)!;
        const id = 'generated-element-name';
        const channel = channelWithSourceElement(id, c.kind, c.class, c.element());
        const { save } = await editor(channel, `${c.kind}/0`);
        const name = () => document.querySelector<HTMLInputElement>('input.grid-name')!;
        const field = (label: string) => screen.getByText(label, { selector: '.step-editor-fill .field label' }).closest('.field')!;
        await visibleField('input.grid-name');
        expect(name().value).toBe('Original');
        expect(name().disabled || name().readOnly).toBe(true);

        let expected: string;
        if (label === 'Mapper Step') {
            fill(field('Mapping').querySelector('input')!, "'unrelated'");
            expect(name().value).toBe('Original');
            fill(field('Variable').querySelector('input')!, 'updatedPatientId');
            expected = 'updatedPatientId';
        } else if (label === 'Iterator Rule') {
            fill(field('Iterate On (target)').querySelector('input')!, 'msg.rows');
            await select(screen.getByLabelText('Accept Message If'), 'true');
            expected = 'Accept message if all of the iterations return true for each msg.rows';
        } else {
            fill(field('Field').querySelector('input')!, 'msg.code');
            if (label === 'Rule Builder Rule') {
                await select(field('Condition').querySelector('select')!, 'EQUALS');
                expect(name().value).toBe('Accept message if "msg.code" is blank');
                for (const [index, value] of ['ADT', 'ORU'].entries()) {
                    await click('New value');
                    fill(screen.getByLabelText(`Value ${index + 1}`), `'${value}'`);
                }
                expected = "Accept message if \"msg.code\" equals 'ADT' or 'ORU'";
            } else {
                await press(screen.getByRole('radio', { name: 'Not Exist' }));
                expected = 'Filter destination(s) if "msg.code" does not exist';
            }
        }
        expect(name().value).toBe(expected);
        expect((await save()).sourceConnector[c.kind].elements[c.class][0].name).toBe(expected);
    });
}
