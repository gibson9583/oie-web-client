// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { click, decision, fill, visible } from './channel-import.js';
import { press, visibleField } from './editor-controls.js';
import { assertAttributesFirst } from '../../e2e/library-import-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { readParts } from './import-file.js';

async function open() {
    const writes: Record<string, any>[] = [];
    await mountApp('/code-templates', { fixtures: {
        'GET /server/version': '4.5.2',
        'POST /codeTemplateLibraries/_bulkUpdate': async (request: EngineRequest) => {
            writes.push(await readParts(request));
            return { codeTemplateLibrarySaveResult: { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} } };
        },
    } });
    await visible('Demo Library');
    return async () => {
        await waitFor(() => expect(writes).toHaveLength(1));
        expect(Object.keys(writes[0])).toEqual(['libraries', 'updatedCodeTemplates', 'removedLibraryIds', 'removedCodeTemplateIds']);
        assertAttributesFirst(writes[0]);
        return writes[0];
    };
}

test('template import preserves strings and orders attributes (versioned)', async () => {
    const submitted = await open();
    await press(screen.getAllByRole('button', { name: 'Import Code Templates' })[0]);
    const file = new File([`<codeTemplate version="4.6.0"><id>numeric-script</id><name>true</name><revision>0</revision><properties class="com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties" version="4.6.0"><type>FUNCTION</type><code>123</code></properties></codeTemplate>`], 'primitive-looking-template.xml', { type: 'application/xml' });
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
    const parts = await submitted();
    expect(parts.updatedCodeTemplates.list.codeTemplate[0]).toMatchObject({
        name: 'true', revision: 0, properties: { code: '123', '@version': '4.6.0' },
    });
});

test('library-only edits do not resave unchanged code templates', async () => {
    const submitted = await open();
    await press(screen.getByText('Demo Library'));
    fill(await visibleField<HTMLTextAreaElement>('textarea'), 'Changed library description');
    await click('Save Changes');
    expect((await submitted()).updatedCodeTemplates).toEqual({ list: { codeTemplate: [] } });
    await visible('Code templates saved');
});

test('deleting a persisted template is submitted in the same bulk request', async () => {
    const submitted = await open();
    await press(screen.getByText('Trim Whitespace'));
    await click('Delete Code Template');
    await decision('Delete Code Template', 'Delete');
    await click('Save Changes');
    expect((await submitted()).removedCodeTemplateIds).toEqual({ set: { string: ['tpl-1'] } });
    await visible('Code templates saved');
});
