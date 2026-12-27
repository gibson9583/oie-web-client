import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import {
    alpha, assertAdditiveWrite, assertAttributesFirst, beta, library, libraryEngine, libraryXml, memberIds,
    members, template, xmlElement, type BulkParts, type Model, type Write,
} from './library-import-fixtures.js';

async function parseBulk(page: Page, request: Request): Promise<Write> {
    // WebKit does not expose Blob contents in Playwright's postData(). Read
    // the exact JSON strings observed in this request's original FormData.
    const captured = await page.evaluate(key => {
        const pending = (window as any).__libraryImportForms as Record<string, [string, string][][]>;
        return pending[key]?.shift() ?? null;
    }, `${request.method()} ${request.url()}`);
    expect(captured, 'the outgoing bulk FormData was captured before fetch').not.toBeNull();
    expect(request.headers()['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/);
    const parts: Record<string, any> = {};
    for (const [name, json] of captured!) {
        expect(parts[name], `duplicate multipart field ${name}`).toBeUndefined();
        parts[name] = JSON.parse(json);
        assertAttributesFirst(parts[name]);
    }
    expect(Object.keys(parts)).toEqual(['libraries', 'updatedCodeTemplates', 'removedLibraryIds', 'removedCodeTemplateIds']);
    return { override: new URL(request.url()).searchParams.get('override'), parts: parts as BulkParts };
}

async function installEngine(page: Page, initial: Model[]) {
    await page.addInitScript(() => {
        const send = window.fetch;
        const pending: Record<string, [string, string][][]> = {};
        (window as any).__libraryImportForms = pending;
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const [input, init] = args;
            const url = new URL(input instanceof globalThis.Request ? input.url : String(input), location.href);
            const method = (init?.method || (input instanceof globalThis.Request ? input.method : 'GET')).toUpperCase();
            if (method === 'POST' && url.pathname === '/api/codeTemplateLibraries/_bulkUpdate'
                && init?.body instanceof FormData) {
                const fields = await Promise.all(Array.from(init.body.entries()).map(async ([name, value]): Promise<[string, string]> =>
                    [name, typeof value === 'string' ? value : await value.text()]));
                const key = `${method} ${url.href}`;
                (pending[key] ||= []).push(fields);
            }
            return send(...args);
        };
    });
    const { state, fixtures } = libraryEngine(initial, (request: Request) => parseBulk(page, request));
    await mockEngine(page, fixtures);
    return state;
}

async function openLibraries(page: Page): Promise<void> {
    await page.goto('/code-templates');
    await expect(page.getByText('Alpha Library', { exact: true })).toBeVisible();
}

async function selectImportFile(page: Page, content: string, name = 'libraries.xml'): Promise<void> {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Libraries', exact: true }).click();
    await (await chooser).setFiles({ name, mimeType: 'application/xml', buffer: Buffer.from(content) });
}

async function chooseImport(page: Page, content: string, name = 'libraries.xml'): Promise<void> {
    await selectImportFile(page, content, name);
    await expect(page.getByRole('dialog', { name: 'Import Libraries', exact: true })).toBeVisible();
}

async function confirmImport(page: Page): Promise<void> {
    await page.getByRole('dialog', { name: 'Import Libraries', exact: true })
        .getByRole('button', { name: 'Import', exact: true }).click();
}

async function startImport(page: Page, imported: Model[]): Promise<void> {
    await chooseImport(page, libraryXml(imported));
    await confirmImport(page);
}

async function chooseConflict(page: Page, kind: 'Library' | 'Code Template',
    choice: 'Cancel' | 'Import as Copy' | 'Overwrite' | 'Keep Existing' | 'Skip Library') {
    await page.getByRole('dialog', { name: `Import ${kind} Conflict`, exact: true })
        .getByRole('button', { name: choice, exact: true }).click();
}

async function closeError(page: Page): Promise<void> {
    await page.getByRole('dialog', { name: 'Error', exact: true })
        .getByRole('button', { name: 'Close', exact: true }).last().click();
}

async function adoptReplacementSession(page: Page): Promise<void> {
    await page.evaluate(async () => {
        document.cookie = 'oie-login=replacement-library-import-session; path=/';
        const engine = await import(String('/core/engine-fetch.js'));
        engine.adoptEngineContext();
    });
}

test('malformed library XML fails before any update', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    await selectImportFile(page, '<list><codeTemplateLibrary></list>');
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(0);
    expect(state.libraries).toEqual([alpha()]);
});

test('retrying a partially saved library copy reuses its generated library and template IDs', async ({ page }) => {
    const imported = library('lib-a', 'Alpha Library', [template('tpl-a', 'Alpha Function', 'return "copied after retry";')]);
    const state = await installEngine(page, [alpha()]);
    state.result = (write: Write) => ({
        overrideNeeded: false, librariesSuccess: true,
        codeTemplateResults: Object.fromEntries(write.parts.updatedCodeTemplates.list.codeTemplate.map(value =>
            [value.id, { success: false, cause: { detailMessage: 'Copied template write rejected' } }]))
    });
    await openLibraries(page);
    await startImport(page, [imported]);
    await chooseConflict(page, 'Library', 'Import as Copy');
    const nameDialog = page.getByRole('dialog', { name: 'Import Library Name', exact: true });
    await nameDialog.getByRole('textbox').fill('Alpha Library Copy');
    await nameDialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Copied template write rejected');
    await closeError(page);
    await expect(page.getByText('Alpha Library Copy', { exact: true })).toBeVisible();
    await expect(page.getByText('2 Libraries, 1 Code Template', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(1);
    const copiedLibrary = state.writes[0].parts.libraries.list.codeTemplateLibrary.find(value => value.id !== 'lib-a')!;
    const copiedTemplate = state.writes[0].parts.updatedCodeTemplates.list.codeTemplate[0];
    expect(copiedLibrary.id).not.toBe('lib-a');
    expect(copiedTemplate.id).not.toBe('tpl-a');
    expect(memberIds(copiedLibrary)).toEqual([copiedTemplate.id]);
    expect(memberIds(state.libraries.find(value => value.id === copiedLibrary.id)!)).toEqual([]);

    state.result = undefined;
    await startImport(page, [imported]);
    await chooseConflict(page, 'Library', 'Import as Copy');
    // The generated library survived the first request. Reusing its ID must
    // require a new decision before changing that now-persisted library.
    const persistedConflict = page.getByRole('dialog', { name: 'Import Library Conflict', exact: true });
    await expect(persistedConflict).toContainText('Alpha Library Copy');
    expect(state.writes).toHaveLength(1);
    await chooseConflict(page, 'Library', 'Overwrite');
    await nameDialog.getByRole('textbox').fill('Alpha Library Copy');
    await nameDialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByText('2 Libraries, 2 Code Templates', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(2);
    state.writes.forEach(assertAdditiveWrite);
    expect(state.libraries.map(value => value.id).sort()).toEqual(['lib-a', copiedLibrary.id].sort());
    expect(state.libraries.find(value => value.id === 'lib-a')).toEqual(alpha());
    expect(memberIds(state.libraries.find(value => value.id === copiedLibrary.id)!)).toEqual([copiedTemplate.id]);
    expect(state.writes[1].parts.updatedCodeTemplates.list.codeTemplate.map(value => value.id)).toEqual([copiedTemplate.id]);
    expect(members(state.libraries.find(value => value.id === copiedLibrary.id)!)[0].properties.code)
        .toBe('return "copied after retry";');
});

test('an import holds the editor lock and prevents a duplicate picker or write', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    let pickerCount = 0;
    page.on('filechooser', () => { pickerCount++; });
    await chooseImport(page, libraryXml([beta()]));
    await expect(page.locator('.content-row')).toHaveAttribute('inert', '');
    await page.getByRole('button', { name: 'Import Libraries', exact: true, includeHidden: true })
        .evaluate(button => (button as HTMLButtonElement).click());
    await expect(page.getByRole('dialog', { name: 'Import Libraries', exact: true })).toHaveCount(1);
    await confirmImport(page);
    await expect(page.getByText('Beta Function', { exact: true })).toBeVisible();
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    expect(pickerCount).toBe(1);
    expect(state.writes).toHaveLength(1);
    assertAdditiveWrite(state.writes[0]);
});

test('cancelling an import with unsaved edits leaves the draft intact and opens no picker', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    await page.getByText('Alpha Library', { exact: true }).click();
    await page.locator('textarea').fill('Unsaved library description');
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    let pickerCount = 0;
    page.on('filechooser', () => { pickerCount++; });
    await page.getByRole('button', { name: 'Import Libraries', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('textarea')).toHaveValue('Unsaved library description');
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(0);
    expect(pickerCount).toBe(0);
});

test('a failed draft save prevents the import picker and preserves unsaved edits', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    state.result = { overrideNeeded: false, librariesSuccess: false, librariesCause: { detailMessage: 'Draft save rejected' } };
    await openLibraries(page);
    await page.getByText('Alpha Library', { exact: true }).click();
    await page.locator('textarea').fill('Unsaved library description');
    let pickerCount = 0;
    page.on('filechooser', () => { pickerCount++; });
    await page.getByRole('button', { name: 'Import Libraries', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: 'Save and Import', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Draft save rejected');
    await closeError(page);
    await expect(page.locator('textarea')).toHaveValue('Unsaved library description');
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(1);
    expect(pickerCount).toBe(0);
    expect(state.libraries).toEqual([alpha()]);
});

test('saving a draft before import preserves the saved changes in the merged collection', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    await page.getByText('Alpha Library', { exact: true }).click();
    await page.locator('textarea').fill('Saved before adding another library');
    await page.getByRole('button', { name: 'Import Libraries', exact: true }).click();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: 'Save and Import', exact: true }).click();
    const file = await chooser;
    expect(state.writes).toHaveLength(1);
    expect(state.libraries[0].description).toBe('Saved before adding another library');
    await file.setFiles({ name: 'libraries.xml', mimeType: 'application/xml', buffer: Buffer.from(libraryXml([beta()])) });
    await confirmImport(page);
    await expect(page.getByText('Beta Function', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(2);
    state.writes.forEach(assertAdditiveWrite);
    expect(state.libraries.find(value => value.id === 'lib-a')?.description).toBe('Saved before adding another library');
    expect(memberIds(state.libraries.find(value => value.id === 'lib-a')!)).toEqual(['tpl-a']);
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
});

test('changing the session during import confirmation prevents every import write', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    await chooseImport(page, libraryXml([beta()]));
    const previousReads = state.reads;
    await adoptReplacementSession(page);
    await confirmImport(page);
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.reads).toBe(previousReads);
    expect(state.writes).toHaveLength(0);
});

test('changing the session during a prerequisite save conflict prevents overwrite retry and import', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    state.result = { overrideNeeded: true };
    await openLibraries(page);
    await page.getByText('Alpha Library', { exact: true }).click();
    await page.locator('textarea').fill('Unsaved description before session change');
    let pickerCount = 0;
    page.on('filechooser', () => { pickerCount++; });
    await page.getByRole('button', { name: 'Import Libraries', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true })
        .getByRole('button', { name: 'Save and Import', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Code Templates Modified', exact: true });
    await expect(conflict).toBeVisible();
    expect(state.writes).toHaveLength(1);
    await adoptReplacementSession(page);
    await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].override).toBe('false');
    expect(pickerCount).toBe(0);
    expect(state.libraries).toEqual([alpha()]);
});

test('individual import saves dirty library edits before opening the file picker', async ({ page }) => {
    const state = await installEngine(page, [alpha()]);
    await openLibraries(page);
    await page.getByText('Alpha Library', { exact: true }).click();
    await page.locator('textarea').fill('Saved before importing');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Code Templates', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true }).getByRole('button', { name: 'Save and Import', exact: true }).click();
    await (await chooser).setFiles({ name: 'template.xml', mimeType: 'application/xml', buffer: Buffer.from(xmlElement('codeTemplate', template('tpl-new', 'New Function'))) });
    await expect.poll(() => state.writes.length).toBe(2);
    expect(state.writes[0].parts.libraries.list.codeTemplateLibrary[0].description).toBe('Saved before importing');
    expect(state.writes[0].parts.updatedCodeTemplates.list.codeTemplate).toEqual([]);
    expect(state.writes[1].parts.updatedCodeTemplates.list.codeTemplate[0].id).toBe('tpl-new');
});
