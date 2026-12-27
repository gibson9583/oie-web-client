import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { DEFAULT_FIXTURES } from './fixtures.js';
import { DEFAULT_SCRIPTS_XML, xmlScripts } from './global-scripts-fixtures.js';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function chooseScripts(page: Page, xml: string) {
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Scripts', exact: true }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({ name: 'scripts.xml', mimeType: 'application/xml', buffer: Buffer.from(xml) });
}

async function closeError(page: Page) {
    await page.getByRole('dialog', { name: 'Error', exact: true })
        .getByRole('button', { name: 'Close', exact: true }).last().click();
}

const preventsClose = (page: Page) => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
});

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

test('Global Scripts rejects an invalid Deploy body before save and preserves it for correction', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    const validated: string[] = [];
    let writes = 0;
    await mockEngine(page, {
        'POST /javascript/_validate': (request: any) => {
            const body = request.postData();
            validated.push(body);
            return { error: body === 'function {' ? 'Error on line 1: invalid syntax.' : null };
        },
        'PUT /server/globalScripts': () => { writes++; return ''; },
    });
    await page.goto('/global-scripts');
    await page.getByRole('tab', { name: 'Deploy', exact: true }).click();
    const editor = page.locator('textarea.ce-area').first();
    await editor.fill('function {');
    await page.getByRole('button', { name: 'Save Scripts', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Deploy');
    expect(writes).toBe(0);
    expect(validated).toHaveLength(4);
    await closeError(page);
    await expect(editor).toHaveValue('function {');
    expect(await preventsClose(page)).toBe(true);
    await editor.fill('return <message/>;');
    await page.getByRole('button', { name: 'Save Scripts', exact: true }).click();
    await expect.poll(() => writes).toBe(1);
    expect(validated).toHaveLength(8);
    expect(validated.slice(4)).toContain('return <message/>;');
    await expect.poll(() => preventsClose(page)).toBe(false);
});

test('Global Scripts locks the submitted draft during validation and ignores completion after logout', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let validations = 0;
    let writes = 0;
    let expired = false;
    await mockEngine(page, {
        'GET /users/current': () => expired ? { __status: 401 } : { user: { id: 1, username: 'admin' } },
        'PUT /server/globalScripts': () => { writes++; return ''; },
    });
    await page.route('**/api/javascript/_validate', async route => {
        validations++;
        await gate;
        await route.fulfill({ json: { error: null } });
    });
    try {
        await page.goto('/global-scripts');
        const editor = page.locator('textarea.ce-area').first();
        await editor.fill('// submitted\nreturn;');
        await page.getByRole('button', { name: 'Save Scripts', exact: true }).click();
        await expect.poll(() => validations).toBeGreaterThan(0);
        await expect(page.locator('.content-row')).toHaveAttribute('inert');
        await editor.evaluate(input => (input as HTMLElement).focus());
        await page.keyboard.type('UNSENT');
        await expect(editor).toHaveValue('// submitted\nreturn;');
        await page.getByRole('button', { name: 'Save Scripts', exact: true, includeHidden: true })
            .evaluate(button => (button as HTMLButtonElement).click());
        expired = true;
        await page.evaluate(async () => {
            const api = await import(String('/core/api.js'));
            await api.get('/users/current').catch(() => {});
        });
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        const pending = validations;
        release();
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
        expect(validations).toBe(pending);
        expect(writes).toBe(0);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page).toHaveURL(/\/$/);
    } finally { release(); }
});

test('F04: failed or malformed loads keep editors unavailable until a successful retry', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    let reads = 0;
    let writes = 0;
    await mockEngine(page, {
        'GET /server/globalScripts': () => ++reads === 1
            ? { __status: 503, body: { message: 'scripts unavailable' } }
            : reads === 2 ? { unexpected: 'invalid map' } : DEFAULT_FIXTURES['GET /server/globalScripts'],
        'PUT /server/globalScripts': () => { writes++; return ''; },
    });
    await page.goto('/global-scripts');
    await closeError(page);
    await expect(page.locator('textarea.ce-area')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save Scripts' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await closeError(page);
    await expect(page.locator('textarea.ce-area')).toHaveCount(0);
    expect(writes).toBe(0);
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.locator('textarea.ce-area').first()).toHaveValue('return;');
    await page.locator('textarea.ce-area').first().fill('// loaded and edited\nreturn;');
    await page.getByRole('button', { name: 'Save Scripts', exact: true }).click();
    await expect.poll(() => writes).toBe(1);
});

test('Global Scripts accepts CDATA and rejects incomplete, duplicate and nested XML loads', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    const malformed = [
        '<map><entry>',
        xmlScripts({ Deploy: 'return;' }),
        DEFAULT_SCRIPTS_XML.replace('</map>', '<entry><string>Deploy</string><string>duplicate</string></entry></map>'),
        DEFAULT_SCRIPTS_XML.replace('<string>return;</string>', '<string><script>return;</script></string>'),
        DEFAULT_SCRIPTS_XML.replace('<map>', '<map><![CDATA[unexpected text]]>'),
        DEFAULT_SCRIPTS_XML.replace('<string>return;</string>', '<string reference="../string"/>'),
    ];
    let reads = 0;
    await mockEngine(page, {
        'GET /server/globalScripts': () => malformed[reads++] ?? DEFAULT_SCRIPTS_XML.replace('<string>return;</string>', '<string><![CDATA[if (a < b) return "&";]]></string>'),
    });
    await page.goto('/global-scripts');
    for (const _ of malformed) {
        await closeError(page);
        await expect(page.locator('textarea.ce-area')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Save Scripts', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Import Scripts', exact: true })).toBeDisabled();
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
    }
    await expect(page.locator('textarea.ce-area').first()).toHaveValue('if (a < b) return "&";');
});

test('Global Scripts import stages Swing drafts and preserves later edits until an explicit save', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    let reads = 0;
    let submitted: any;
    await mockEngine(page, {
        'GET /server/globalScripts': () => { reads++; return DEFAULT_SCRIPTS_XML; },
        'PUT /server/globalScripts': (request: any) => { submitted = request.postDataJSON(); return ''; },
    });
    await page.goto('/global-scripts');
    const deploy = page.locator('textarea.ce-area').first();
    await expect(deploy).toHaveValue('return;');
    await page.getByRole('tab', { name: 'Preprocessor', exact: true }).click();
    await page.locator('textarea.ce-area').nth(2).fill('// keep this unsupplied draft\nreturn message;');
    await chooseScripts(page, xmlScripts({ Deploy: '', Shutdown: '// com.webreach.mirth\nreturn;' }));
    const confirm = page.getByRole('dialog', { name: 'Import Scripts', exact: true });
    await expect(confirm).toContainText('Save Scripts applies the changes to the server');
    await confirm.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    await page.getByRole('tab', { name: 'Deploy', exact: true }).click();
    await expect(deploy).toHaveValue('');
    await page.getByRole('tab', { name: 'Undeploy', exact: true }).click();
    await expect(page.locator('textarea.ce-area').nth(1)).toHaveValue('// com.mirth.connect\nreturn;');
    await page.getByRole('tab', { name: 'Preprocessor', exact: true }).click();
    await expect(page.locator('textarea.ce-area').nth(2)).toHaveValue('// keep this unsupplied draft\nreturn message;');
    expect(submitted).toBeUndefined();
    expect(reads).toBe(1);
    expect(await preventsClose(page)).toBe(true);
    await page.getByRole('tab', { name: 'Deploy', exact: true }).click();
    await deploy.fill('// later edit\nreturn;');
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(deploy).toHaveValue('// later edit\nreturn;');
    expect(submitted).toBeUndefined();
    await page.getByRole('button', { name: 'Save Scripts', exact: true }).click();
    await expect.poll(() => submitted).toEqual({ map: { entry: [
        { string: ['Deploy', '// later edit\nreturn;'] },
        { string: ['Undeploy', '// com.mirth.connect\nreturn;'] },
        { string: ['Preprocessor', '// keep this unsupplied draft\nreturn message;'] },
        { string: ['Postprocessor', 'return;'] },
    ] } });
    expect(reads).toBe(1);
    expect(await preventsClose(page)).toBe(false);
});

test('Global Scripts cancelled and invalid imports retain the current draft', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    await page.goto('/global-scripts');
    const editor = page.locator('textarea.ce-area').first();
    await expect(editor).toHaveValue('return;');
    await editor.fill('// keep draft\nreturn;');
    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Scripts', exact: true }).click();
    await (await chooserPromise).element().dispatchEvent('cancel');
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    await chooseScripts(page, xmlScripts({ Deploy: '123' }));
    await page.getByRole('dialog', { name: 'Import Scripts', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toHaveValue('// keep draft\nreturn;');
    for (const xml of ['<map><entry>', xmlScripts({ Unknown: 'return;' }), '<map><entry><string>Deploy</string><null/></entry></map>']) {
        await chooseScripts(page, xml);
        await closeError(page);
        await expect(editor).toHaveValue('// keep draft\nreturn;');
        await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    }
    expect(await preventsClose(page)).toBe(true);
});

test('Global Scripts import locks edits, repeated actions and navigation while the file is read', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    await page.addInitScript(() => {
        const readAsText = FileReader.prototype.readAsText;
        FileReader.prototype.readAsText = function (...args) {
            (window as any).finishScriptRead = () => readAsText.apply(this, args);
        };
    });
    await page.goto('/global-scripts');
    const editor = page.locator('textarea.ce-area').first();
    await expect(editor).toHaveValue('return;');
    await editor.fill('// original draft\nreturn;');
    let choosers = 0;
    page.on('filechooser', () => choosers++);
    await chooseScripts(page, xmlScripts({ Deploy: '123' }));
    await expect(page.locator('.content-row')).toHaveAttribute('inert');
    await editor.evaluate(input => (input as HTMLElement).focus());
    await page.keyboard.type('UNSENT');
    await expect(editor).toHaveValue('// original draft\nreturn;');
    await page.getByRole('button', { name: 'Import Scripts', exact: true, includeHidden: true })
        .evaluate(button => (button as HTMLButtonElement).click());
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(page).toHaveURL(/\/global-scripts$/);
    expect(choosers).toBe(1);
    await page.evaluate(() => (window as any).finishScriptRead());
    await page.getByRole('dialog', { name: 'Import Scripts', exact: true }).getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
    await expect(editor).toHaveValue('123');
    await editor.fill('// later edit\nreturn;');
    await expect(editor).toHaveValue('// later edit\nreturn;');
    expect(await preventsClose(page)).toBe(true);
});

for (const fail of [false, true]) {
    test(`Global Scripts exports staged imports only after saving ${fail ? 'fails then retries' : 'succeeds'}`, async ({ page }) => {
        await page.route('**/vendor/monaco/**', route => route.abort());
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        let reads = 0;
        let writes = 0;
        let downloads = 0;
        let stored = DEFAULT_SCRIPTS_XML;
        page.on('download', () => downloads++);
        await mockEngine(page, {
            'GET /server/globalScripts': () => { reads++; return stored; },
            'PUT /server/globalScripts': (request: any) => {
                writes++;
                if (fail && writes === 1) return { __status: 503, body: { error: 'save unavailable' } };
                stored = xmlScripts(Object.fromEntries(request.postDataJSON().map.entry.map((entry: any) => entry.string)));
                return '';
            },
        });
        await page.goto('/global-scripts');
        await expect(page.locator('textarea.ce-area').first()).toHaveValue('return;');
        await chooseScripts(page, xmlScripts({ Deploy: '123' }));
        await page.getByRole('dialog', { name: 'Import Scripts', exact: true }).getByRole('button', { name: 'Import', exact: true }).click();
        await page.getByRole('button', { name: 'Export Scripts', exact: true }).click();
        await page.getByRole('dialog', { name: 'Export Scripts', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
        expect(writes).toBe(0);
        expect(reads).toBe(1);
        expect(downloads).toBe(0);
        expect(await preventsClose(page)).toBe(true);
        if (fail) {
            await page.getByRole('button', { name: 'Export Scripts', exact: true }).click();
            await page.getByRole('dialog', { name: 'Export Scripts', exact: true }).getByRole('button', { name: 'Save and Export', exact: true }).click();
            await closeError(page);
            await expect(page.locator('.content-row')).not.toHaveAttribute('inert');
            expect(writes).toBe(1);
            expect(reads).toBe(1);
            expect(downloads).toBe(0);
            expect(await preventsClose(page)).toBe(true);
        }
        await page.getByRole('button', { name: 'Export Scripts', exact: true }).click();
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('dialog', { name: 'Export Scripts', exact: true }).getByRole('button', { name: 'Save and Export', exact: true }).click();
        const download = await downloadPromise;
        expect(await readFile((await download.path())!, 'utf8')).toBe(stored);
        expect(stored).toContain('<string>123</string>');
        expect(writes).toBe(fail ? 2 : 1);
        expect(reads).toBe(2);
        expect(downloads).toBe(1);
        expect(await preventsClose(page)).toBe(false);
    });
}

// Global Scripts exercises the React <CodeEditor> island + keep-mounted <Tabs>.
test('Global Scripts shows the four script tabs, editor, and task pane', async ({ page }) => {
    await page.goto('/global-scripts');
    await expect(page).toHaveURL(/\/global-scripts/);

    // One tab per script (the shared <Tabs> component, so role=tab).
    for (const t of ['Deploy', 'Undeploy', 'Preprocessor', 'Postprocessor']) {
        await expect(page.getByRole('tab', { name: t, exact: true })).toBeVisible();
    }

    // The CodeEditor island mounts AND fills the view — a broken flex/height
    // chain collapses it to ~0, which toBeVisible() alone would not catch.
    await expect(page.locator('.ce').first()).toBeVisible();
    const box = await page.locator('.ce').first().boundingBox();
    expect(box!.height).toBeGreaterThan(200);

    // Portaled task pane: Validate/Import/Export always present; Save is gated on
    // an edit, so it's absent initially.
    await expect(page.getByRole('button', { name: 'Validate Script' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import Scripts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export Scripts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Scripts' })).toHaveCount(0);
});
