// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { button, choose, dialog, gate, show } from './admin-actions.js';

const alert = (name: string, id = 'foreign-id') => `<alertModel version="4.6.0"><id>${id}</id><name>${name}</name><enabled>true</enabled></alertModel>`;
async function setup(fixtures = {}) {
    const writes: string[] = [];
    const app = await mountApp('/alerts', { fixtures: {
        'POST /alerts': (request: EngineRequest) => { writes.push(String(request.postData())); return ''; },
        ...fixtures,
    } });
    return { writes, expire: app.expire };
}

async function importAlert(content: string, format = 'xml') {
    await press((await screen.findAllByRole('button', { name: 'Import Alert' }))[0]);
    const picker = await waitFor(() => {
        const field = document.querySelector<HTMLInputElement>('input[type=file]');
        expect(field).toBeTruthy();
        return field!;
    });
    expect(picker.matches(':disabled')).toBe(false);
    fireEvent.change(picker, { target: { files: [new File([content], `alerts.${format}`, { type: `application/${format}` })] } });
}

for (const [format, name] of [['xml', ''], ['xml', 'Invalid!'], ['json', ''], ['json', 'Invalid!']]) {
    test(`invalid unique alert name warns before explicit Swing overwrite (${format}, ${name || 'empty'})`, async () => {
        const { writes } = await setup();
        await show('Error Alert');
        await importAlert(format === 'xml' ? alert(name) : JSON.stringify({ alertModel: { '@version': '4.6.0', id: 'foreign-id', name } }), format);
        expect((await dialog('Import Alert')).textContent).toContain(name ? 'special characters' : 'cannot be empty');
        expect(writes).toHaveLength(0);
        await choose('Import Alert', 'Overwrite');
        expect((await show(/Imported 1 alert/)).matches('.toast-msg')).toBe(true);
        expect(writes).toHaveLength(1);
        expect(writes[0]).toContain('foreign-id');
    });
}

for (const cancel of ['Cancel', 'Close']) {
    test(`alert conflict ${cancel.toLowerCase()} stops the batch and reports completed imports`, async () => {
        const { writes } = await setup();
        await show('Error Alert');
        await importAlert(`<list>${alert('First', 'one')}${alert('Invalid!', 'two')}${alert('Last', 'three')}</list>`);
        const prompt = await dialog('Import Alert');
        expect(writes).toHaveLength(1);
        await choose('Import Alert', cancel);
        expect(prompt.isConnected).toBe(false);
        await show(/Imported 1 alert/);
        expect(writes).toHaveLength(1);
    });
}

test('alert import list failure prevents mutation', async () => {
    let reads = 0;
    const { writes } = await setup({ 'GET /alerts': () => ++reads === 1 ? { list: '' }
        : { __status: 503, body: { message: 'alerts unavailable' } } });
    await show('No Alerts Configured');
    await importAlert(alert('Valid'));
    expect((await dialog('Error')).textContent).toContain('Import failed:');
    expect(writes).toHaveLength(0);
});

test('alert import discards a name decision after session expiry', async () => {
    const { writes, expire } = await setup();
    await show('Error Alert');
    await importAlert(alert('Invalid!'));
    await dialog('Import Alert');
    await expire();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(writes).toHaveLength(0);
});

test('session expiry during the first alert write prevents subsequent writes and stale success', async () => {
    const held = gate();
    let writes = 0, replied = false;
    const { expire } = await setup({ 'POST /alerts': async () => {
        writes++; await held.promise; replied = true; return '';
    } });
    try {
        await show('Error Alert');
        await importAlert(`<list>${alert('First', 'one')}${alert('Last', 'two')}</list>`);
        await waitFor(() => expect(writes).toBe(1));
        await expire();
        await held.finish();
        expect(replied).toBe(true);
        await button('Sign in');
        expect(screen.queryByText(/Imported/, { selector: '.toast-msg' })).toBeNull();
        expect(writes).toBe(1);
    } finally { held.release(); }
});
