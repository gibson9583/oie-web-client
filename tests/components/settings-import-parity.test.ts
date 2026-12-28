// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { visibleField } from './editor-controls.js';
import { action, bundled, choose, dialog, show, visible } from './admin-actions.js';

const propertyClass = 'com.mirth.connect.util.ConfigurationProperty';
const fixtures = {
    'GET /server/configurationMap': { map: { entry: [
        { string: 'kept', [propertyClass]: { value: 'old', comment: 'old comment' } },
        { string: 'omitted', [propertyClass]: { value: 'remove me', comment: '' } }
    ] } }
};
const omitted = 'input[value="omitted"]';

async function setup() {
    const writes: EngineRequest[] = [];
    let expired = false;
    const { expire } = await mountApp('/settings?tab=Configuration%20Map', {
        plugins: bundled, fixtures: {
            ...fixtures,
            'PUT /server/configurationMap': (request: EngineRequest) => { writes.push(request); return ''; },
        },
        intercept(path) {
            if (expired && path === '/api/server/version') return new Response('expired', { status: 401 });
        },
    });
    await visibleField(omitted);
    return { writes, expire: () => { expired = true; return expire('/server/version'); } };
}

async function importMap(content: string) {
    await action('Import Map');
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([content], 'configuration.properties', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [file] } });
}

for (const content of ['', '# only a comment\n']) {
    test(`empty configuration import clears the draft (${content ? 'comments' : 'empty file'})`, async () => {
        const { writes } = await setup();
        await importMap(content);
        await choose('Import Configuration Map', 'Import');
        await show('No configuration map entries');
        expect(writes).toHaveLength(0);
        await action('Save');
        expect(writes).toHaveLength(1);
        expect(writes[0].postDataJSON().map.entry).toEqual([]);
    });
}

test('cancel and malformed Unicode leave the existing configuration draft intact', async () => {
    await setup();
    await importMap('kept=replacement');
    await choose('Import Configuration Map', 'Cancel');
    await visibleField(omitted);
    await importMap('kept=\\uXXXX');
    expect((await dialog('Error')).textContent).toContain('Invalid Unicode escape');
    await choose('Error', 'Close');
    await visibleField(omitted);
    await visibleField('input[value="old comment"]');
});

test('cancelling an included file leaves the entire configuration draft unchanged', async () => {
    await setup();
    await importMap('first=root\ninclude=child.properties');
    await choose('Import Included Properties', 'Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    await visibleField(omitted);
    expect(document.querySelector('input[value="first"]')).toBeNull();
});

test('session expiry during include selection cancels the import without a stale draft or dialog', async () => {
    const { expire } = await setup();
    await importMap('include=child.properties');
    visible(await dialog('Import Included Properties'));
    await expire();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Imported/, { selector: '.toast-msg' })).toBeNull();
});

test('imported escaped key whitespace survives save and a populated empty key blocks save', async () => {
    const { writes } = await setup();
    await importMap('\\u0020leading\\u0020=value');
    await choose('Import Configuration Map', 'Import');
    await action('Save');
    expect(writes).toHaveLength(1);
    expect(writes[0].postDataJSON().map.entry[0].string).toBe(' leading ');
    let exported = '';
    vi.stubGlobal('showSaveFilePicker', async () => ({ createWritable: async () => ({
        write: (content: Blob) => new Promise<void>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => { exported = String(reader.result); resolve(); };
            reader.onerror = () => reject(reader.error);
            reader.readAsText(content);
        }),
        close: async () => {},
    }) }));
    await action('Export Map');
    await waitFor(() => expect(exported).toBe('\\u0020leading\\u0020=value\n'));
    await importMap('=nonempty');
    await choose('Import Configuration Map', 'Import');
    await action('Save');
    await show('Blank keys are not allowed.');
    expect(writes).toHaveLength(1);
});
