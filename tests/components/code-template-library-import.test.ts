// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import {
    alpha, assertAdditiveWrite, assertAttributesFirst, beta, channelIds, gamma, library, libraryEngine,
    libraryXml, memberIds, members, template, xmlElement, type BulkParts, type Model,
} from '../../e2e/library-import-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { chooseFile, readParts } from './import-file.js';

const legacyLibraryXml = readFileSync(resolve(import.meta.dirname, '../../e2e/fixtures/code-template-library-3.4.2.xml'), 'utf8');
const legacyCode = 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}';

async function expectVisible(text: string) {
    await waitFor(() => expect(isInaccessible(screen.getByText(text))).toBe(false));
}

async function openLibraries(initial: Model[] = [alpha()]) {
    const requests: EngineRequest[] = [];
    const { fixtures, state } = libraryEngine(initial, async (request: EngineRequest) => {
        requests.push(request);
        const parts = await readParts(request) as BulkParts;
        return { override: new URL(request.url()).searchParams.get('override'), parts };
    });
    await mountApp('/code-templates', { fixtures });
    await expectVisible('Alpha Library');
    onTestFinished(() => {
        expect(requests).toHaveLength(state.writes.length);
        for (const [index, request] of requests.entries()) {
            expect(new URL(request.url()).search).toBe('?override=false');
            const form = request.postData() as FormData;
            expect(form).toBeInstanceOf(FormData);
            // Fetch adds the boundary. The browser cases verify the generated header.
            expect(request.headers()['content-type']).toBeUndefined();
            expect([...form.keys()]).toEqual(['libraries', 'updatedCodeTemplates', 'removedLibraryIds', 'removedCodeTemplateIds']);
            for (const field of form.values()) expect((field as Blob).type).toBe('application/json');
            assertAttributesFirst(state.writes[index].parts);
        }
    });
    return state;
}

async function chooseImport(xml: string) {
    await chooseFile('Import Libraries', xml, 'libraries.xml');
    await screen.findByRole('dialog', { name: 'Import Libraries' });
}

async function clickDialog(name: string, button: string) {
    const dialog = await screen.findByRole('dialog', { name });
    const controls = within(dialog);
    fireEvent.click(button === 'Close' ? controls.getAllByRole('button', { name: button }).at(-1)!
        : controls.getByRole('button', { name: button }));
    await waitFor(() => expect(dialog.isConnected).toBe(false));
}

async function startImport(imported: Model[]) {
    await chooseImport(libraryXml(imported));
    await clickDialog('Import Libraries', 'Import');
}

const chooseConflict = (kind: 'Library' | 'Code Template', choice: string) =>
    clickDialog(`Import ${kind} Conflict`, choice);

async function renameImport(kind: 'Library' | 'Code Template', value: string) {
    const name = `Import ${kind} Name`;
    const dialog = await screen.findByRole('dialog', { name });
    const field = within(dialog).getByRole<HTMLInputElement>('textbox');
    expect(field.matches(':disabled, [readonly]')).toBe(false);
    fireEvent.input(field, { target: { value } });
    expect(field.value).toBe(value);
    await clickDialog(name, 'OK');
}

const selectIndividualFile = (imported: Model) =>
    chooseFile('Import Code Templates', xmlElement('codeTemplate', imported), 'template.xml');

async function expectError(message: string | RegExp) {
    const dialog = await screen.findByRole('dialog', { name: 'Error' });
    expect(dialog.textContent).toMatch(message);
}

async function waitForUnlock() {
    await waitFor(() => expect(document.querySelector<HTMLElement>('.content-row')?.inert).toBe(false));
}

test('loading two code template libraries displays each library and template', async () => {
    const state = await openLibraries([alpha(), beta()]);

    await expectVisible('Beta Library');
    await expectVisible('Alpha Function');
    await expectVisible('Beta Function');
    await expectVisible('2 Libraries, 2 Code Templates');
    expect(state.writes).toHaveLength(0);
});

for (const [format, xml, code] of [
    ['3.4.2 list', legacyLibraryXml, legacyCode],
    ['3.3.0 single library', legacyLibraryXml.replace(/<\/?list>/g, '').replaceAll('version="3.4.2"', 'version="3.3.0"'), legacyCode],
    ['empty code', legacyLibraryXml.replace(/<code>[\s\S]*?<\/code>/, '<code/>'), '']
]) {
    test(`legacy ${format} import saves the template code and preserves existing libraries`, async () => {
        const state = await openLibraries();

        await chooseImport(xml);
        await clickDialog('Import Libraries', 'Import');
        await expectVisible('Test Function');
        expect(state.writes).toHaveLength(1);
        const write = state.writes[0];
        expect(write.override).toBe('false');
        expect(write.parts.removedLibraryIds.set.string).toEqual([]);
        expect(write.parts.removedCodeTemplateIds.set.string).toEqual([]);
        expect(write.parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
            id: '10000000-0000-4000-8000-000000000002', name: 'Test Function', revision: 0,
            contextSet: { delegate: { contextType: 'SOURCE_FILTER_TRANSFORMER' } },
            properties: {
                '@class': 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties',
                '@version': '4.6.0', type: 'FUNCTION', code
            }
        })]);
        const saved = write.parts.updatedCodeTemplates.list.codeTemplate[0];
        expect(saved).not.toHaveProperty('type');
        expect(saved).not.toHaveProperty('code');
        expect(memberIds(state.libraries.find(value => value.name === 'Test Library')!))
            .toEqual([saved.id]);
        expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    });
}

test('legacy individual template import uses the same conversion', async () => {
    const state = await openLibraries();

    const doc = new DOMParser().parseFromString(legacyLibraryXml, 'text/xml');
    const xml = new XMLSerializer().serializeToString(doc.querySelector('codeTemplate')!);
    await chooseFile('Import Code Templates', xml, 'test-template.xml');
    await expectVisible('Test Function');
    expect(state.writes).toHaveLength(1);
    const saved = state.writes[0].parts.updatedCodeTemplates.list.codeTemplate;
    expect(saved).toHaveLength(1);
    expect(saved[0].properties.code).toBe(legacyCode);
    expect(memberIds(state.libraries[0])).toEqual(['10000000-0000-4000-8000-000000000002', 'tpl-a']);
});

for (const [kind, xml] of [
    ['3.5.0 format', legacyLibraryXml.replaceAll('version="3.4.2"', 'version="3.5.0"')],
    ['pre-3.3 format', legacyLibraryXml.replaceAll('version="3.4.2"', 'version="3.2.0"')],
    ['unversioned format', legacyLibraryXml.replaceAll(' version="3.4.2"', '')],
    ['missing type', legacyLibraryXml.replace('<type>FUNCTION</type>', '')],
    ['missing code', legacyLibraryXml.replace(/<code>[\s\S]*?<\/code>/, '')]
]) {
    test(`legacy conversion leaves ${kind} entries filtered`, async () => {
        const state = await openLibraries();

        await chooseImport(xml);
        await clickDialog('Import Libraries', 'Import');
        await expectVisible('Test Library');
        expect(state.writes).toHaveLength(1);
        expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate).toEqual([]);
        expect(memberIds(state.libraries.find(value => value.name === 'Test Library')!)).toEqual([]);
        expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    });
}

for (const existingCount of [1, 2]) {
    test(`import adds a library alongside ${existingCount} existing libraries and preserves their templates`, async () => {
        const initial = existingCount === 1 ? [alpha()] : [alpha(), gamma()];
        const state = await openLibraries(initial);

        await startImport([beta()]);
        await expectVisible('Beta Function');
        await expectVisible('Alpha Function');
        if (existingCount === 2) await expectVisible('Gamma Function');
        expect(state.writes).toHaveLength(1);
        assertAdditiveWrite(state.writes[0]);
        expect(state.libraries.map(value => value.id).sort()).toEqual(initial.concat(beta()).map(value => value.id).sort());
        for (const original of initial) {
            expect(state.libraries.find(value => value.id === original.id)).toEqual(original);
        }
        expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual(['tpl-b']);
    });
}

test('importing multiple libraries into an existing collection keeps every library', async () => {
    const state = await openLibraries();

    await startImport([beta(), gamma()]);
    await expectVisible('3 Libraries, 3 Code Templates');
    expect(state.libraries.map(value => value.id).sort()).toEqual(['lib-a', 'lib-b', 'lib-c']);
    assertAdditiveWrite(state.writes[0]);
});

test('overwriting a library merges members and channel associations with enabled taking precedence', async () => {
    const existing = alpha();
    existing.enabledChannelIds = { string: ['existing-enabled', 'existing-wins'] };
    existing.disabledChannelIds = { string: ['existing-disabled', 'import-wins'] };
    const imported = library('lib-a', 'Alpha Library', [template('tpl-new', 'New Function')]);
    imported.description = 'Imported description';
    imported.includeNewChannels = true;
    imported.enabledChannelIds = { string: ['import-enabled', 'import-wins'] };
    imported.disabledChannelIds = { string: ['import-disabled', 'existing-wins'] };
    const state = await openLibraries([existing, beta()]);

    await startImport([imported]);
    await chooseConflict('Library', 'Overwrite');
    await expectVisible('New Function');
    await expectVisible('Alpha Function');
    await expectVisible('Beta Function');
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    const merged = state.libraries.find(value => value.id === 'lib-a')!;
    expect(memberIds(merged)).toEqual(['tpl-a', 'tpl-new']);
    expect(channelIds(merged.enabledChannelIds)).toEqual(['existing-enabled', 'existing-wins', 'import-enabled', 'import-wins']);
    expect(channelIds(merged.disabledChannelIds)).toEqual(['existing-disabled', 'import-disabled']);
    expect(merged.includeNewChannels).toBe(true);
    expect(merged.description).toBe('Imported description');
    expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual(['tpl-new']);
});

test('cancelling a library conflict sends no update and preserves the collection', async () => {
    const state = await openLibraries([alpha(), beta()]);

    await startImport([alpha()]);
    await chooseConflict('Library', 'Cancel');
    await waitForUnlock();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.writes).toHaveLength(0);
    expect(state.libraries).toEqual([alpha(), beta()]);
});

test('same library name with a different ID requires a new name and keeps the existing library', async () => {
    const imported = beta();
    imported.name = 'ALPHA LIBRARY';
    const state = await openLibraries();

    await startImport([imported]);
    await screen.findByRole('dialog', { name: 'Import Library Name' });
    expect(state.writes).toHaveLength(0);
    await renameImport('Library', 'Imported Alpha Library');
    await expectVisible('Imported Alpha Library');
    await expectVisible('Alpha Function');
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    expect(state.libraries.find(value => value.id === 'lib-b')?.name).toBe('Imported Alpha Library');
});

test('same-owner template replacement requires explicit overwrite and keeps unrelated members', async () => {
    const existing = alpha();
    members(existing).push(template('tpl-keep', 'Preserved Function'));
    const imported = library('lib-a', 'Alpha Library', [template('tpl-a', 'Alpha Function', 'return "replacement";')]);
    const state = await openLibraries([existing, beta()]);

    await startImport([imported]);
    await chooseConflict('Library', 'Overwrite');
    await screen.findByRole('dialog', { name: 'Import Code Template Conflict' });
    expect(state.writes).toHaveLength(0);
    await chooseConflict('Code Template', 'Overwrite');
    await expectVisible('Imported libraries.xml');
    assertAdditiveWrite(state.writes[0]);
    const merged = state.libraries.find(value => value.id === 'lib-a')!;
    expect(memberIds(merged)).toEqual(['tpl-a', 'tpl-keep']);
    expect(members(merged).find(value => value.id === 'tpl-a')?.properties.code).toBe('return "replacement";');
    expect(state.libraries.find(value => value.id === 'lib-b')).toEqual(beta());
});

test('a template ID owned by another library is copied without changing or moving the original', async () => {
    const imported = library('lib-b', 'Beta Library', [template('tpl-a', 'Imported Alpha Function', 'return "copied";')]);
    const state = await openLibraries();

    await startImport([imported]);
    await expectVisible('Imported Alpha Function');
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    const copy = members(state.libraries.find(value => value.id === 'lib-b')!)[0];
    expect(copy.id).not.toBe('tpl-a');
    expect(copy.id).toBeTruthy();
    expect(copy.properties.code).toBe('return "copied";');
    expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual([copy.id]);
});

test('import reads current libraries after confirmation and preserves a library added since page load', async () => {
    const state = await openLibraries();

    await chooseImport(libraryXml([beta()]));
    // Another administrator adds a library after this page loaded and while
    // the import confirmation is open.
    state.libraries.push(gamma());
    const previousReads = state.reads;
    await clickDialog('Import Libraries', 'Import');
    await expectVisible('Beta Function');
    await expectVisible('Gamma Function');
    expect(state.reads).toBeGreaterThan(previousReads);
    expect(state.writes[0].parts.libraries.list.codeTemplateLibrary.map(value => value.id).sort())
        .toEqual(['lib-a', 'lib-b', 'lib-c']);
    assertAdditiveWrite(state.writes[0]);
});

test('failure to fetch current libraries aborts import before any update', async () => {
    const state = await openLibraries();

    state.failReads = true;
    await startImport([beta()]);
    await expectError('Import failed: HTTP 503. Library read unavailable');
    expect(state.writes).toHaveLength(0);
    expect(state.libraries).toEqual([alpha()]);
});

test('a concurrent change refuses import without an override retry', async () => {
    const state = await openLibraries();
    state.result = { overrideNeeded: true };

    await startImport([beta()]);
    await expectError(/changed during import/i);
    await clickDialog('Error', 'Close');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries).toEqual([alpha()]);
});

test('repeated explicit overwrite preserves the same library and member IDs without duplicates', async () => {
    const state = await openLibraries();

    await startImport([beta()]);
    await expectVisible('Beta Function');
    await waitForUnlock();
    await startImport([beta()]);
    await chooseConflict('Library', 'Overwrite');
    await chooseConflict('Code Template', 'Overwrite');
    await waitForUnlock();
    expect(state.writes).toHaveLength(2);
    await expectVisible('2 Libraries, 2 Code Templates');
    state.writes.forEach(assertAdditiveWrite);
    expect(state.libraries.map(value => value.id).sort()).toEqual(['lib-a', 'lib-b']);
    expect(memberIds(state.libraries.find(value => value.id === 'lib-b')!)).toEqual(['tpl-b']);
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
});

test('cancelling the import confirmation leaves the server unchanged', async () => {
    const state = await openLibraries();

    await chooseImport(libraryXml([beta()]));
    await clickDialog('Import Libraries', 'Cancel');
    await waitForUnlock();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(state.writes).toHaveLength(0);
    expect(state.libraries).toEqual([alpha()]);
});

test('a failed library update is reported and does not claim import success', async () => {
    const state = await openLibraries();
    state.result = { overrideNeeded: false, librariesSuccess: false, librariesCause: { detailMessage: 'Library write rejected' } };

    await startImport([beta()]);
    await expectError('Library write rejected');
    await clickDialog('Error', 'Close');
    expect(screen.queryByText('Imported libraries.xml')).toBeNull();
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries).toEqual([alpha()]);
});

test('a partial template failure is reported and the saved library collection is refreshed', async () => {
    const state = await openLibraries();
    state.result = {
        overrideNeeded: false, librariesSuccess: true,
        codeTemplateResults: { 'tpl-b': { success: false, cause: { detailMessage: 'Template write rejected' } } }
    };

    await startImport([beta()]);
    await expectError('Template write rejected');
    await clickDialog('Error', 'Close');
    await expectVisible('Beta Library');
    await expectVisible('Alpha Function');
    expect(screen.queryByText('Imported libraries.xml')).toBeNull();
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    expect(memberIds(state.libraries.find(value => value.id === 'lib-b')!)).toEqual([]);
    await expectVisible('2 Libraries, 1 Code Template');
});

test('keeping an existing template still imports library metadata and new members', async () => {
    const imported = library('lib-a', 'Alpha Library', [
        template('tpl-a', 'Alpha Function', 'return "must not replace existing code";'),
        template('tpl-new', 'New Function')
    ]);
    imported.description = 'Updated library metadata';
    const state = await openLibraries();

    await startImport([imported]);
    await chooseConflict('Library', 'Overwrite');
    await chooseConflict('Code Template', 'Keep Existing');
    await expectVisible('New Function');
    assertAdditiveWrite(state.writes[0]);
    const merged = state.libraries[0];
    expect(merged.description).toBe('Updated library metadata');
    expect(memberIds(merged)).toEqual(['tpl-a', 'tpl-new']);
    expect(members(merged).find(value => value.id === 'tpl-a')).toEqual(members(alpha())[0]);
    expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual(['tpl-new']);
});

test('importing a library as a copy gives its templates new IDs and preserves original ownership', async () => {
    const state = await openLibraries();

    await startImport([alpha()]);
    await chooseConflict('Library', 'Import as Copy');
    await renameImport('Library', 'Alpha Library Copy');
    await expectVisible('Alpha Library Copy');
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    const copied = state.libraries.find(value => value.name === 'Alpha Library Copy')!;
    expect(copied.id).not.toBe('lib-a');
    expect(memberIds(copied)).toHaveLength(1);
    expect(memberIds(copied)[0]).not.toBe('tpl-a');
    expect(members(copied)[0].properties).toEqual(members(alpha())[0].properties);
});

test('importing a matching template as a copy keeps both versions in the target library', async () => {
    const imported = library('lib-a', 'Alpha Library', [template('tpl-a', 'Alpha Function', 'return "copied version";')]);
    const state = await openLibraries();

    await startImport([imported]);
    await chooseConflict('Library', 'Overwrite');
    await chooseConflict('Code Template', 'Import as Copy');
    await renameImport('Code Template', 'Alpha Function Copy');
    await expectVisible('Alpha Function Copy');
    assertAdditiveWrite(state.writes[0]);
    const saved = members(state.libraries[0]);
    expect(saved).toHaveLength(2);
    expect(saved.find(value => value.id === 'tpl-a')).toEqual(members(alpha())[0]);
    const copied = saved.find(value => value.id !== 'tpl-a')!;
    expect(copied.name).toBe('Alpha Function Copy');
    expect(copied.properties.code).toBe('return "copied version";');
});

test('skipping a conflicting library still imports other selected libraries', async () => {
    const imported = alpha();
    imported.description = 'Must not overwrite skipped library';
    const state = await openLibraries();

    await startImport([imported, beta()]);
    await chooseConflict('Library', 'Skip Library');
    await expectVisible('Beta Function');
    assertAdditiveWrite(state.writes[0]);
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual(['tpl-b']);
});

for (const choice of ['Overwrite', 'Import as Copy', 'Keep Existing', 'Cancel'] as const) {
    test(`individual template conflict requires the explicit ${choice} decision`, async () => {
        const state = await openLibraries();

        await selectIndividualFile(template('tpl-a', 'Alpha Function', 'return "imported";'));
        await screen.findByRole('dialog', { name: 'Import Code Template Conflict' });
        expect(state.writes).toHaveLength(0);
        await chooseConflict('Code Template', choice);
        if (choice === 'Cancel' || choice === 'Keep Existing') {
            await waitForUnlock();
            expect(state.writes).toHaveLength(0);
        } else {
            if (choice === 'Import as Copy') {
                await renameImport('Code Template', 'Alpha Function Copy');
            }
            await waitForUnlock();
            expect(state.writes).toHaveLength(1);
            assertAdditiveWrite(state.writes[0]);
            const saved = state.writes[0].parts.updatedCodeTemplates.list.codeTemplate[0];
            expect(saved.properties.code).toBe('return "imported";');
            if (choice === 'Overwrite') expect(saved).toMatchObject({ id: 'tpl-a', revision: 3 });
            else { expect(saved.id).not.toBe('tpl-a'); expect(saved.revision).toBe(0); }
        }
    });
}

test('individual cross-library import generates a new ID and preserves the original', async () => {
    const state = await openLibraries([alpha(), beta()]);

    fireEvent.click(screen.getByText('Beta Library'));
    await selectIndividualFile(template('tpl-a', 'Alpha Function'));
    await waitForUnlock();
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    const saved = state.writes[0].parts.updatedCodeTemplates.list.codeTemplate[0];
    expect(saved.id).not.toBe('tpl-a');
    expect(memberIds(state.libraries.find(value => value.id === 'lib-a')!)).toEqual(['tpl-a']);
    expect(memberIds(state.libraries.find(value => value.id === 'lib-b')!)).toEqual([saved.id, 'tpl-b'].sort());
});

test('individual import re-reads server libraries and never force-overwrites a later conflict', async () => {
    const state = await openLibraries();

    state.libraries.push(beta());
    state.result = { overrideNeeded: true };
    await selectIndividualFile(template('tpl-new', 'New Function'));
    await expectError('changed during import');
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
    expect(state.writes[0].parts.libraries.list.codeTemplateLibrary.map(value => value.id).sort()).toEqual(['lib-a','lib-b']);
    expect(screen.queryByRole('dialog', { name: 'Code Templates Modified' })).toBeNull();
});
