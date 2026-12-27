// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { click, dialog, visible } from './channel-import.js';
import { connector, field, openPanel } from './connector-panel.js';
import { press, visibleField } from './editor-controls.js';

async function invalid(name: string, patch: object) {
    return openPanel(name, patch, {}, 'Required fields edited');
}

async function validate(action = 'Validate Connector') {
    await click(action);
    return dialog(action === 'Validate Connector' ? 'Validation Errors' : 'Cannot Save Channel');
}

function highlighted() {
    return Array.from(document.querySelectorAll('.cform-invalid[data-fkey]'), el => el.getAttribute('data-fkey')).sort();
}

for (const name of ['File Reader', 'File Writer']) {
    test(`${name}: remote Host error highlights the editable host instead of disabled Directory`, async () => {
        await invalid(name, { host: '', scheme: 'FTP', anonymous: true, username: 'anonymous', password: 'anonymous' });
        expect((await validate()).textContent).toContain('Host');
        const controls = document.querySelectorAll<HTMLInputElement>('input[data-fkey="host"]');
        expect(controls).toHaveLength(2);
        expect(controls[0].disabled).toBe(true);
        expect(controls[0].classList.contains('cform-invalid')).toBe(false);
        expect(controls[1].disabled).toBe(false);
        expect(controls[1].classList.contains('cform-invalid')).toBe(true);
    });
}

for (const name of ['HTTP Listener', 'TCP Listener', 'Web Service Listener', 'DICOM Listener']) {
    test(`${name}: Save and Validate mark every required control on the active form`, async () => {
        const key = 'listenerConnectorProperties.host';
        const { listenerConnectorProperties } = connector(name).properties;
        const { writes } = await invalid(name, { listenerConnectorProperties: { ...listenerConnectorProperties, host: '' } });
        for (const action of ['Validate Connector', 'Save Changes']) {
            const modal = await validate(action);
            expect(highlighted()).toEqual([key]);
            expect(modal.querySelectorAll('li')).toHaveLength(1);
            expect(field(key).hidden).toBe(false);
            expect(field(key).type).not.toBe('hidden');
            expect(writes).toHaveLength(0);
            await click('OK', modal);
            await visibleField(`[data-fkey="${key}"]`);
        }
    });
}

for (const [name, key] of [['Database Writer', 'query'], ['Web Service Sender', 'envelope']]) {
    test(`${name}: a corrected code field loses its error outline after a successful Save`, async () => {
        const { save, writes } = await invalid(name, { [key]: '' });
        await click('OK', await validate());
        expect(field(key).classList.contains('cform-invalid')).toBe(true);
        const area = await visibleField<HTMLTextAreaElement>(`[data-fkey="${key}"] textarea.ce-area`);
        expect(area.readOnly || area.disabled).toBe(false);
        fireEvent.input(area, { target: { value: key === 'envelope' ? '<soap>ok</soap>' : 'return true;' } });
        await save();
        expect(writes).toHaveLength(1);
        await visible('Saved Required fields edited');
        expect(highlighted()).toEqual([]);
    });
}

test('listener compound address can be corrected to All interfaces and revalidated', async () => {
    const { listenerConnectorProperties } = connector('HTTP Listener').properties;
    await invalid('HTTP Listener', { listenerConnectorProperties: { ...listenerConnectorProperties, host: '' } });
    await click('OK', await validate());
    await press(screen.getByRole('radio', { name: 'All interfaces' }));
    expect(field('listenerConnectorProperties.host').value).toBe('0.0.0.0');
    await click('Validate Connector');
    await visible('Connector configuration is valid');
    expect(highlighted()).toEqual([]);
});
