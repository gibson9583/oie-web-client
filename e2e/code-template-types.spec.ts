import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import { clone, EDITED, fixtures, type Model, pluginSource, sampleProperties, SOURCE, template, templateEngine } from './template-provider-fixtures.js';

async function install(page: Page, enabled = true, libraries = fixtures()) {
    // Capture the outgoing browser FormData before fetch: WebKit's postData()
    // omits Blob bodies, whereas this observes the exact JSON in all browsers.
    await page.addInitScript(() => {
        const fetchOriginal = window.fetch;
        (window as any).__templateWrites = [];
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const [input, init] = args;
            const url = new URL(input instanceof globalThis.Request ? input.url : String(input), location.href);
            if (url.pathname === '/api/codeTemplateLibraries/_bulkUpdate' && init?.body instanceof FormData) {
                const parts: Record<string, any> = {};
                for (const [name, value] of init.body.entries()) parts[name] = JSON.parse(typeof value === 'string' ? value : await value.text());
                (window as any).__templateWrites.push(parts);
            }
            return fetchOriginal(...args);
        };
    });
    const { state, routes } = templateEngine(libraries, enabled, async () => {
        const payload = await page.evaluate(() => (window as any).__templateWrites.shift());
        expect(payload).toBeTruthy();
        return payload;
    });
    await mockEngine(page, routes);
    if (enabled) await page.route('**/api/webplugins/template-test/web/plugin.js*', route => route.fulfill({
        status: 200, contentType: 'text/javascript', body: pluginSource
    }));
    return state;
}

const typeSelect = (page: Page) => page.locator('.field:has(> label:text-is("Type")) > select');
const nameInput = (page: Page) => page.locator('.field:has(> label:text-is("Name")) > input');
async function open(page: Page, id = 'sample-1') {
    await page.goto('/code-templates?templateId=' + id);
    await expect(page.getByRole('button', { name: 'Export Code Template', exact: true })).toBeVisible();
}
async function save(page: Page) {
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('Code templates saved', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
}

test('custom properties select the provider and Save preserves opaque source and serialized properties', async ({ page }) => {
    const state = await install(page);
    await open(page);
    await expect(typeSelect(page)).toHaveValue('sample-function-test');
    await expect(page.getByLabel('Sample source', { exact: true })).toHaveValue(SOURCE);
    await page.getByLabel('Sample source', { exact: true }).fill(EDITED);
    await page.getByLabel('Sample function name', { exact: true }).fill('new_sample_function');
    await save(page);
    expect(state.writes).toHaveLength(1);
    const saved = state.writes[0].updatedCodeTemplates.list.codeTemplate[0];
    expect(saved.properties).toEqual({ ...sampleProperties(), customSource: EDITED, functionName: 'new_sample_function' });
    expect(saved.properties).not.toHaveProperty('code');
    expect(state.writes[0].libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate).toEqual([
        { '@version': '4.6.0', id: 'sample-1' }, { '@version': '4.6.0', id: 'js-1' }
    ]);
    await expect(page.getByLabel('Sample source', { exact: true })).toHaveValue(EDITED);
    expect(state.jsValidations).toBe(0);
});

test('switching between JavaScript and custom types restores separate unsaved source drafts', async ({ page }) => {
    const state = await install(page);
    await open(page, 'js-1');
    await expect(typeSelect(page).locator('option')).toHaveText(['Function', 'Drag-and-Drop Code Block', 'Compiled Code Block', 'Sample Function']);
    await typeSelect(page).selectOption('sample-function-test');
    await page.getByLabel('Sample source', { exact: true }).fill(EDITED);
    await typeSelect(page).selectOption('COMPILED_CODE');
    await expect(page.getByLabel('Sample source', { exact: true })).toHaveCount(0);
    await expect(page.locator('.ce-monaco .view-lines')).toContainText('function js_helper()');
    await typeSelect(page).selectOption('sample-function-test');
    await expect(page.getByLabel('Sample source', { exact: true })).toHaveValue(EDITED);
    await save(page);
    expect(state.writes[0].updatedCodeTemplates.list.codeTemplate[0].properties).toEqual({ ...sampleProperties(), customSource: EDITED });
});

test('built-in type changes keep the JavaScript editor and its undo history', async ({ page }) => {
    await install(page);
    await open(page, 'js-1');
    await expect(page.locator('.ce-monaco .view-lines')).toContainText('function js_helper()');
    await page.evaluate(() => {
        const editor = (window as any).monaco.editor.getEditors().find((item: any) => item.getDomNode()?.isConnected);
        editor.setPosition({ lineNumber: 1, column: editor.getModel().getLineMaxColumn(1) });
        editor.trigger('keyboard', 'type', { text: ' // edited' });
    });
    await typeSelect(page).selectOption('COMPILED_CODE');
    await expect.poll(() => page.evaluate(() => {
        const editor = (window as any).monaco.editor.getEditors().find((item: any) => item.getDomNode()?.isConnected);
        return editor ? { value: editor.getValue(), canUndo: editor.getModel().canUndo() } : null;
    })).toEqual({ value: 'function js_helper() { return "original"; } // edited', canUndo: true });
});

test('an unavailable provider is read-only and an unrelated library save keeps its complete template', async ({ page }) => {
    const state = await install(page, false), original = clone(state.libraries[0].codeTemplates.codeTemplate[0]);
    await open(page);
    await expect(page.getByText('The template source and properties are preserved.', { exact: true })).toBeVisible();
    await expect(typeSelect(page)).toBeDisabled();
    await expect(nameInput(page)).toHaveAttribute('readonly', '');
    await expect(page.locator('.ce-monaco')).toHaveCount(0);
    await page.getByRole('treegrid').getByText('Shared Functions', { exact: true }).click();
    await page.locator('textarea').fill('Changed library description');
    await save(page);
    expect(state.writes[0].updatedCodeTemplates.list.codeTemplate).toEqual([]);
    expect(state.libraries[0].description).toBe('Changed library description');
    expect(state.libraries[0].codeTemplates.codeTemplate[0]).toEqual(original);
    await page.getByRole('treegrid').getByText('Sample Helper', { exact: true }).click();
    await expect(page.getByText('The template source and properties are preserved.', { exact: true })).toBeVisible();
});

test('schema failures prevent all writes while incomplete custom source remains saveable', async ({ page }) => {
    const state = await install(page);
    await open(page);
    await page.getByLabel('Sample function name', { exact: true }).fill('invalid-name');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Enter a valid function name');
    expect(state.writes).toHaveLength(0);
    await page.getByRole('dialog', { name: 'Error', exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByLabel('Sample function name', { exact: true }).fill('valid_name');
    await page.getByLabel('Sample source', { exact: true }).fill('command incomplete(');
    await save(page);
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].updatedCodeTemplates.list.codeTemplate[0].properties.customSource).toBe('command incomplete(');
    expect(await page.evaluate(() => (window as any).__templateValidationStarted || 0)).toBe(0);
});

test('custom function declarations reach JavaScript suggestions and the Monaco worker without custom source', async ({ page }) => {
    const state = await install(page), channelId = 'sample-completion-channel';
    state.libraries[0].enabledChannelIds = { string: [channelId] };
    const outside = clone(state.libraries[0]);
    outside.id = 'outside-library';
    outside.enabledChannelIds = { string: ['another-channel'] };
    outside.codeTemplates.codeTemplate = [template('outside-sample', 'Outside Sample', {
        ...sampleProperties(), functionName: 'outside_sample'
    })];
    state.libraries.push(outside);
    const wrongContext = template('wrong-context-sample', 'Wrong Context Sample', {
        ...sampleProperties(), functionName: 'wrong_context_sample'
    });
    wrongContext.contextSet.delegate.contextType = ['GLOBAL_DEPLOY'];
    state.libraries[0].codeTemplates.codeTemplate.push(wrongContext);
    const channel = makeChannel(channelId);
    channel.sourceConnector.transformer.elements = {
        'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
            '@version': '4.6.0', name: 'JavaScript caller', sequenceNumber: '0', enabled: true, script: '// Call Sample from JavaScript'
        }
    };
    await page.route(`**/api/channels/${channelId}`, route => route.fulfill({
        status: 200, contentType: 'application/xml', body: fixtureXml('channel', channel)
    }));
    await page.goto(`/channels/${channelId}/transformer/0`);
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    await expect.poll(() => page.evaluate(async () => {
        const scope = await import(String('/core/script-completions.js'));
        return scope.getActiveCompletions().map((completion: { name: string }) => completion.name);
    })).toEqual(['sample_function', 'js_helper']);
    const sources = await page.evaluate(async () => {
        const scope = await import(String('/core/script-completions.js'));
        return scope.getActiveLibs();
    });
    expect(sources).toEqual([
        { id: 'sample-1', code: 'function sample_function(value) {}' },
        { id: 'js-1', code: 'function js_helper() { return "original"; }' }
    ]);
    const workerNames = () => page.evaluate(async () => {
        const monaco = (window as any).monaco;
        const language = monaco.languages.typescript || monaco.typescript;
        const access = await language.getJavaScriptWorker();
        const model = monaco.editor.createModel('sample_fun', 'javascript');
        try {
            const worker = await access(model.uri);
            const completion = await worker.getCompletionsAtPosition(model.uri.toString(), 'sample_fun'.length);
            return (completion?.entries || []).map((entry: { name: string }) => entry.name);
        } finally { model.dispose(); }
    });
    await expect.poll(workerNames, { timeout: 10_000 }).toContain('sample_function');
    const names = await workerNames();
    expect(names).not.toContain('outside_sample');
    expect(names).not.toContain('wrong_context_sample');
    const reference = page.locator('.step-item').filter({ has: page.getByText('Sample Helper', { exact: true }) });
    await expect(reference).toHaveAttribute('draggable', 'true');
    const transferred = await reference.evaluate(element => {
        const dataTransfer = new DataTransfer();
        element.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
        const text = dataTransfer.getData('text/plain');
        element.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
        return text;
    });
    expect(transferred).toBe('sample_function(value)');
});
