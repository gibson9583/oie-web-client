// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { click, fill } from './channel-import.js';
import { editor } from './connector-panel.js';
import { press, tab, visibleField } from './editor-controls.js';
import { fixture } from '../../e2e/destination-mappings-fixtures.js';

async function script(value: string) {
    const area = await visibleField<HTMLTextAreaElement>('.step-editor-fill textarea.ce-area');
    expect(area.disabled || area.readOnly).toBe(false);
    fireEvent.input(area, { target: { value } });
}

async function wizardStep(name: string) {
    await press(await screen.findByText(name, { selector: '.wiz-step, .wiz-step *' }));
}

async function verifyMappings(surface: string, key: string, old: string, checkTitle = false) {
    const rail = surface === 'wizard'
        ? (await screen.findByText('Destination Mappings', { selector: '.panel-header, .panel-header *' })).closest<HTMLElement>('.panel')!
        : await visibleField<HTMLElement>('.dest-mappings');
    const mappings = (label: string) => Array.from(rail.querySelectorAll<HTMLElement>('[draggable="true"][title]'))
        .filter(item => item.textContent === label);
    expect(mappings(key)).toHaveLength(1);
    if (checkTitle) expect(mappings(key)[0].title).toBe(`$('${key}')`);
    expect(mappings(old)).toHaveLength(0);
    const code = await visibleField('[data-fkey="script"] .ce textarea.ce-area');
    await click('Open code view', code.closest<HTMLElement>('.ce')!);
    const overlay = await visibleField<HTMLElement>('.ce-popout-overlay');
    expect(within(overlay).getAllByText(key, { selector: '.ce-popout-var' })).toHaveLength(1);
    await click('Back', overlay);
}

for (const surface of ['classic', 'wizard']) {
    test(`${surface}: unsaved source and destination filter and transformer changes refresh mappings`, async () => {
        const wizard = surface === 'wizard';
        const { writes } = await editor(fixture('js'), wizard ? 'guided' : 'edit');
        const destinations = () => wizard ? wizardStep('Destinations') : tab('Destinations');
        const edit = async (kind: string) => {
            if (wizard) await tab((await screen.findByRole('tab', { name: new RegExp(`^${kind}(?: \\(\\d+\\))?$`) })).textContent!);
            else await press(await screen.findByRole('button', { name: new RegExp(`^Edit ${kind}`) }));
            await press(await visibleField('table.dt tbody tr td.num'));
        };
        await destinations();
        for (const kind of ['Filter', 'Transformer']) {
            if (wizard) await wizardStep('Source');
            else await tab('Source');
            await edit(kind);
            if (kind === 'Filter') {
                await script("$c('updatedRule', 1); return true;");
            } else {
                const label = await screen.findByText('Variable', { selector: '.step-editor-fill .field label' });
                fill(label.closest('.field')!.querySelector('input')!, 'updatedStep');
            }
            if (!wizard) {
                await click('Back to Channel');
                await screen.findByRole('tab', { name: 'Source', selected: true });
            }
            await destinations();
            const selector = wizard ? '.step-list > .step-item' : '.dest-grid tbody tr td.num';
            await visibleField(selector);
            await press(document.querySelectorAll<HTMLElement>(selector)[1]);
            await verifyMappings(surface, kind === 'Filter' ? 'updatedRule' : 'updatedStep', kind === 'Filter' ? 'sourceRule' : 'nowstr');
        }
        for (const kind of ['Filter', 'Transformer']) {
            await edit(kind);
            const key = kind === 'Filter' ? 'updatedDestinationRule' : 'updatedDestinationStep';
            await script(`$co('${key}', 1);${kind === 'Filter' ? ' return true;' : ''}`);
            if (wizard) await tab('Settings');
            else {
                await click('Back to Channel');
                await screen.findByRole('tab', { name: 'Destinations', selected: true });
                expect((await visibleField('.dest-grid tr.selected td.num')).textContent).toBe('9');
            }
            await verifyMappings(surface, key, kind === 'Filter' ? 'selectedRule' : 'selectedLocal', true);
        }
        expect(writes).toHaveLength(0);
    });
}
