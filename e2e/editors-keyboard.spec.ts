import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { command, tabTo } from './keyboard-helpers.js';
import { channelWithSourceElement } from './step-rule-fixtures.js';
import { iteratorFixture } from './iterator-fixtures.js';

async function start(page: Page, overrides = {}) {
    await mockEngine(page, {
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['c-started', 'Demo Started'] }] } },
        ...overrides,
    });
    await page.goto('/');
    await expect(page.getByText('Demo Started', { exact: true }).first()).toBeVisible();
}

// Monaco's native EditContext is a zero-sized input surface behind a
// visible editor. Check the rendered editor, then its actual focused input.
async function tabToEditor(page: Page, editor: Locator) {
    await expect(editor).toBeVisible();
    const input = editor.locator('[role="textbox"][tabindex="0"]');
    for (let i = 0; i < 10; i++) {
        if (await input.evaluate(node => node === document.activeElement)) break;
        await page.keyboard.press('Tab');
    }
    await expect(input).toBeFocused();
    return input;
}

async function tabMode(page: Page) {
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'));
    await page.keyboard.press(mac ? 'Control+Shift+m' : 'Control+m');
}

async function channel(page: Page, destination: 'edit' | 'messages') {
    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk-field input')).toBeFocused();
    await page.keyboard.type('#Demo Started');
    const selected = page.locator('.cmdk-opt[aria-selected="true"]');
    await expect(selected.locator('.cmdk-label')).toHaveText('Demo Started');
    if (destination === 'messages') await page.keyboard.press('ArrowDown');
    await expect(selected.locator('.cmdk-hint')).toHaveText(destination);
    await page.keyboard.press('Enter');
    await expect(page.locator('.cmdk')).toHaveCount(0);
}

async function menuItem(page: Page, item: Locator) {
    await expect(item).toBeVisible();
    await expect(item).toBeEnabled();
    // Radix portals each submenu separately and defers roving focus after a keypress.
    const menu = page.getByRole('menu').filter({ has: item });
    const items = menu.getByRole('menuitem', { disabled: false });
    const count = await items.count();
    for (let i = 0; i < count; i++) {
        await page.keyboard.press(i === 0 ? 'Home' : 'ArrowDown');
        await expect(items.nth(i)).toBeFocused();
        if (await item.evaluate(node => node === document.activeElement)) break;
    }
    await expect(item).toBeFocused();
}

for (const fallback of [false, true]) {
    test(`Global Scripts ${fallback ? 'textarea' : 'Monaco'} preserves indentation and exits by keyboard`, async ({ page }) => {
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        await start(page);
        await command(page, '/Global Scripts');
        const region = page.locator('[data-region="detail"]');
        const surface = region.locator(fallback ? '.ce-area:visible' : '.monaco-editor:visible').first();
        await expect(surface).toBeVisible({ timeout: 15000 });
        await command(page, 'Focus details');
        if (fallback) await tabTo(page, surface);
        const editor = fallback ? surface : await tabToEditor(page, surface);
        await page.keyboard.press('Tab');
        await expect(editor).toBeFocused();
        await expect(page.getByRole('button', { name: 'Save Scripts', exact: true })).toBeVisible();
        if (!fallback) {
            await page.keyboard.press('Control+Space');
            await expect(page.locator('.suggest-widget.visible')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.locator('.suggest-widget.visible')).toHaveCount(0);
            await expect(editor).toBeFocused();
            await page.keyboard.press('Control+k');
            await expect(page.locator('.cmdk')).toHaveCount(0);
            await page.keyboard.press('Escape');
        }
        await tabMode(page);
        await page.keyboard.press('Shift+Tab');
        await expect(editor).not.toBeFocused();
        await expect(region.locator(':focus')).toHaveCount(1);
    });
}

const scriptType = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';

async function insertXmlReference(page: Page) {
    await tabMode(page);
    await tabTo(page, page.getByRole('textbox', { name: 'Filter references' }));
    await page.keyboard.type('Convert XML to JSON');
    const ref = page.getByRole('group', { name: 'References', exact: true }).getByRole('button', { name: /Convert XML to JSON/ });
    await tabTo(page, ref);
    await page.keyboard.press('Enter');
}

for (const fallback of [false, true]) {
    test(`transformer reference replaces selected text in ${fallback ? 'textarea' : 'Monaco'} and saves the script`, async ({ page }) => {
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        const script = '// Two';
        const channel = channelWithSourceElement('c-started', 'transformer', scriptType, {
            '@version': '4.6.0', name: 'Two', sequenceNumber: '0', enabled: true, script,
        });
        const saved: string[] = [];
        await mockEngine(page, {
            'GET /channels/c-started': { channel },
            'PUT /channels/c-started': (request: Request) => {
                saved.push(request.postDataJSON().channel.sourceConnector.transformer.elements[scriptType][0].script);
                return true;
            },
        });
        await page.goto('/channels/c-started/transformer/0');
        const surface = page.locator(fallback ? '.step-editor-fill .ce-area' : '.step-editor-fill .monaco-editor:visible');
        await expect(surface).toBeVisible();
        await command(page, 'Focus results');
        await expect(page.locator('tr[data-path="0"]')).toBeFocused();
        if (fallback) await tabTo(page, surface);
        const input = fallback ? surface : await tabToEditor(page, surface);
        const state = () => surface.evaluate(node => {
            if (node instanceof HTMLTextAreaElement) return [node.value, node.selectionStart, node.selectionEnd];
            const monaco = (window as any).monaco as typeof import('monaco-editor');
            const editor = monaco.editor.getEditors().find(ed => ed.getDomNode() === node)!;
            const model = editor.getModel()!;
            const range = editor.getSelection()!;
            return [editor.getValue(), model.getOffsetAt(range.getStartPosition()), model.getOffsetAt(range.getEndPosition())];
        });
        // Monaco takes its shortcuts from the emulated platform. Native textareas use the host OS.
        const modifier = fallback ? 'ControlOrMeta'
            : await page.evaluate(() => navigator.userAgent.includes('Macintosh') ? 'Meta' : 'Control');
        await page.keyboard.press(modifier + '+a');
        await expect.poll(state).toEqual([script, 0, script.length]);
        await insertXmlReference(page);
        await expect(input).toBeFocused();
        const token = 'XmlUtil.toJson(xmlString)';
        await expect.poll(state).toEqual([token, token.length, token.length]);
        if (!fallback) {
            await page.keyboard.press(modifier + '+z');
            await expect.poll(state).toEqual([script, 0, script.length]);
            await page.keyboard.press(modifier + '+Shift+z');
            await expect.poll(state).toEqual([token, token.length, token.length]);
        }
        await page.keyboard.press('Control+s');
        await expect.poll(() => saved).toEqual([token]);
    });
}

for (const kind of ['transformer', 'filter']) {
    test(`JavaScript ${kind} keyboard reference follows an edit from the row name into the script`, async ({ page }) => {
        const rule = kind === 'filter';
        const type = rule ? 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule' : scriptType;
        const { fixtures, path, writes, saved } = iteratorFixture([{
            type, name: 'Original', script: '// Test', ...(rule ? { operator: 'NONE' } : {})
        }], kind);
        await mockEngine(page, fixtures);
        await page.goto(path);
        const surface = page.locator('.step-editor-fill .monaco-editor:visible');
        await expect(surface).toBeVisible();
        await command(page, 'Focus results');
        await expect(page.locator('tr[data-path="0"]')).toBeFocused();
        await page.keyboard.press('F2');
        const label = rule ? 'Rule 0 name' : 'Step 0 name';
        await tabTo(page, page.getByRole('textbox', { name: label, exact: true }));
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('out');
        const input = await tabToEditor(page, surface);
        await expect(page.getByText('Insert into ' + label, { exact: true })).toBeVisible();
        if (rule) await page.keyboard.type('return ');
        else await page.keyboard.press('Tab');
        await expect(page.getByText('Insert into code editor', { exact: true })).toBeVisible();
        await insertXmlReference(page);
        await expect(input).toBeFocused();
        await page.keyboard.press('Control+s');
        await expect.poll(writes).toBe(1);
        expect(saved()[type][0]).toMatchObject({
            name: 'out', script: (rule ? 'return ' : '\t') + 'XmlUtil.toJson(xmlString)// Test'
        });
    });
}

for (const action of ['Monaco typing', 'Monaco Tab', 'Monaco new line', 'textarea Enter', 'Tab without editing']) {
    test(`XSLT keyboard reference follows the last edited field after ${action}`, async ({ page }) => {
        const fallback = action === 'textarea Enter';
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        const type = 'com.mirth.connect.plugins.xsltstep.XsltStep';
        const { fixtures, path, writes, saved } = iteratorFixture([{
            type, name: 'Stylesheet', sourceXml: 'msg', resultVariable: 'original',
            template: fallback ? '    ' : '', useCustomFactory: false, customFactory: '',
        }]);
        await mockEngine(page, fixtures);
        await page.goto(path);
        const result = page.getByRole('textbox', { name: 'Result Variable', exact: true });
        const surface = page.locator(fallback ? '.step-editor-fill .ce-area' : '.step-editor-fill .monaco-editor:visible');
        await expect(surface).toBeVisible();
        await command(page, 'Focus results');
        await tabTo(page, result);
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('out');
        if (fallback) await tabTo(page, surface);
        const input = fallback ? surface : await tabToEditor(page, surface);
        await expect(page.getByText('Insert into Result Variable', { exact: true })).toBeVisible();

        const token = 'XmlUtil.toJson(xmlString)';
        const pass = action === 'Tab without editing';
        let template = '';
        if (action === 'Monaco typing') {
            await page.keyboard.type('x');
            // Make completion deterministic so Tab cannot accept XML while leaving the editor.
            await page.keyboard.press('Control+Space');
            await expect(page.locator('.suggest-widget.visible')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.locator('.suggest-widget.visible')).toHaveCount(0);
            await expect(input).toBeFocused();
            template = 'x' + token;
        } else if (action === 'Monaco Tab') {
            await page.keyboard.press('Tab');
            template = '\t' + token;
        } else if (action === 'Monaco new line') {
            const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'));
            await page.keyboard.press(mac ? 'Meta+Enter' : 'Control+Enter');
            template = '\n' + token;
        } else if (fallback) {
            await page.keyboard.press('Enter');
            await expect(input).toHaveValue(/\n    /);
            template = await input.evaluate((area: HTMLTextAreaElement, text) =>
                area.value.slice(0, area.selectionStart) + text + area.value.slice(area.selectionEnd), token);
        }
        if (!pass) await expect(page.getByText('Insert into code editor', { exact: true })).toBeVisible();
        await insertXmlReference(page);
        await expect(pass ? result : input).toBeFocused();
        expect(writes()).toBe(0);
        await page.keyboard.press('Control+s');
        await expect.poll(writes).toBe(1);
        const body = saved();
        // CRLF in the Monaco model selects the channel's lossless XML save path.
        const step = typeof body === 'string' ? await page.evaluate(({ body, type }) => {
            const node = new DOMParser().parseFromString(body, 'application/xml').getElementsByTagName(type)[0];
            return { resultVariable: node.querySelector('resultVariable')!.textContent, template: node.querySelector('template')!.textContent };
        }, { body, type }) : body[type][0];
        expect(step.resultVariable).toBe(pass ? 'out' + token : 'out');
        expect(step.template.replace(/\r\n/g, '\n')).toBe(template);
    });
}

test('a transformer step retains its identity through menu reorder and inserts a reference without dragging', async ({ page }) => {
    const steps = ['One', 'Two'].map((name, index) => ({
        '@version': '4.6.0', name, sequenceNumber: String(index), enabled: true, script: '// ' + name,
    }));
    const model = channelWithSourceElement('c-started', 'transformer', scriptType, steps);
    await page.route('**/vendor/monaco/**', route => route.abort());
    await start(page, { 'GET /channels/c-started': { channel: model } });
    await channel(page, 'edit');
    await expect(page.getByRole('tab', { name: 'Summary' })).toBeVisible();
    await command(page, 'Focus details');
    await tabTo(page, page.getByRole('tab', { name: 'Summary' }));
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Source', exact: true })).toHaveAttribute('aria-selected', 'true');
    await command(page, 'Focus tasks');
    await tabTo(page, page.getByRole('button', { name: /^Edit Transformer/ }));
    await page.keyboard.press('Enter');
    const rows = page.locator('tr[data-path]');
    await expect(rows).toHaveCount(2);
    await command(page, 'Focus results');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(rows.last()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('F2');
    await expect(rows.last().getByRole('checkbox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await menuItem(page, page.getByRole('menuitem', { name: 'Move Step Up' }));
    await page.keyboard.press('Enter');
    await expect(rows.first().locator('input.grid-name')).toHaveValue('Two');
    await expect(rows.first()).toBeFocused();
    await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
    const script = page.locator('.step-editor-fill .ce-area');
    await expect(script).toHaveValue('// Two');
    await tabTo(page, script);
    // Safari maps End to scrolling, so move the caret through the text.
    for (const _ of '// Two') await page.keyboard.press('ArrowRight');
    await expect(script).toHaveJSProperty('selectionStart', '// Two'.length);
    await insertXmlReference(page);
    await expect(script).toBeFocused();
    await expect(script).toHaveValue('// TwoXmlUtil.toJson(xmlString)');
    await tabTo(page, page.locator('.step-editor-fill .ce-pop-btn'));
    await page.keyboard.press('Enter');
    const dialog = page.locator('.ce-popout-overlay');
    await expect(dialog.getByRole('textbox', { name: 'Filter references' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.step-editor-fill .ce-pop-btn')).toBeFocused();
});

test('keyboard comparison confirms both source IDs and tabs through both read-only diff panes', async ({ page }) => {
    const messages = [123, 122].map(messageId => ({
        messageId: String(messageId), channelId: 'c-started', processed: true,
        connectorMessages: { entry: [{ int: 0, connectorMessage: {
            metaDataId: 0, connectorName: 'Source', status: 'TRANSFORMED',
            raw: { content: 'Body ' + messageId, dataType: 'RAW' }
        } }] },
    }));
    await start(page, {
        'GET /channels/c-started/connectorNames': { map: { entry: [{ int: 0, string: 'Source' }] } },
        'GET /channels/c-started/messages': { list: { message: messages } },
        'GET /channels/c-started/messages/count': { long: 2 },
        'GET /channels/c-started/messages/123': messages[0],
        'GET /channels/c-started/messages/122': messages[1],
        'GET /channels/c-started/messages/*/attachments': '',
    });
    await channel(page, 'messages');
    const rows = page.locator('.msg-table tr[data-row-key]');
    await expect(rows).toHaveCount(2);
    await command(page, 'Focus results');
    for (const [i, name] of ['Select for Compare', 'Compare to Selection'].entries()) {
        if (i) await page.keyboard.press('ArrowDown');
        await expect(rows.nth(i)).toBeFocused();
        await page.keyboard.press('Shift+F10');
        await menuItem(page, page.getByRole('menuitem', { name }));
        await page.keyboard.press('ArrowRight');
        await menuItem(page, page.getByRole('menuitem', { name: 'Raw', exact: true }));
        await page.keyboard.press('Enter');
        if (!i) await expect(page.locator('.compare-chip')).toContainText('Msg 123');
    }
    const confirm = page.getByRole('dialog');
    await expect(confirm).toContainText('Msg 123 · Source · Raw');
    await expect(confirm).toContainText('Msg 122 · Source · Raw');
    await tabTo(page, confirm.getByRole('button', { name: 'Compare', exact: true }));
    await page.keyboard.press('Enter');
    const diff = page.locator('.compare-overlay');
    await expect(diff.locator('.compare-close')).toBeFocused();
    await expect(diff.locator('.compare-pane-overlay')).toHaveCount(0);
    const panes = diff.locator('.monaco-editor:visible');
    await expect(panes).toHaveCount(2);
    await tabToEditor(page, panes.first());
    const right = await tabToEditor(page, panes.last());
    await page.keyboard.press('Tab');
    await expect(right).not.toBeFocused();
    await expect(diff.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(diff).toHaveCount(0);
    await expect(rows.last()).toBeFocused();
});

test('Settings keeps the value draft across Monaco Escape and restores the selected tab on cancel', async ({ page }) => {
    let saves = 0;
    await start(page, {
        'GET /server/configurationMap': { map: { entry: [
            { string: 'demo.key', 'com.mirth.connect.util.ConfigurationProperty': { value: 'original', comment: '' } }
        ] } },
        'PUT /server/configurationMap': () => { saves++; return ''; },
    });
    await command(page, '/Settings');
    await tabTo(page, page.getByRole('tab', { name: 'Server', exact: true }));
    for (const name of ['Administrator', 'Tags', 'Configuration Map']) {
        await page.keyboard.press('ArrowRight');
        await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    }

    const row = page.locator('main table.dt tbody tr').first();
    await expect(row.getByLabel('Key', { exact: true })).toHaveValue('demo.key');
    await tabTo(page, row);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /Value — demo\.key/ });
    const surface = dialog.locator('.monaco-editor:visible').first();
    const editor = await tabToEditor(page, surface);
    const modifier = await page.evaluate(() => navigator.userAgent.includes('Macintosh') ? 'Meta' : 'Control');

    // Find owns the first Escape even while the dialog is still pristine.
    await page.keyboard.press(modifier + '+f');
    await expect(dialog.locator('.find-widget.visible')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog.locator('.find-widget.visible')).toHaveCount(0);
    await expect(editor).toBeFocused();

    await page.keyboard.press(modifier + '+a');
    await page.keyboard.type('reviewed');
    await expect(dialog).toHaveAccessibleName(/demo\.key \*/);
    await page.keyboard.press('Escape');
    await expect(editor).toBeFocused();
    await tabMode(page);
    await tabTo(page, dialog.getByRole('button', { name: 'OK', exact: true }));
    await page.keyboard.press('Enter');
    await expect(row).toBeFocused();
    await expect(row.getByLabel('Value', { exact: true })).toHaveValue('reviewed');

    const selected = page.getByRole('tab', { name: /^Configuration Map/ });
    await tabTo(page, selected, true);
    const prompt = page.getByRole('dialog', { name: 'Unsaved Changes' });
    await page.keyboard.press('ArrowRight');
    await expect(prompt).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(prompt).toHaveCount(0);
    await expect(row.getByLabel('Value', { exact: true })).toHaveValue('reviewed');

    // Retry deliberately. A canceled arrow switch must not reopen itself.
    await page.keyboard.press('ArrowRight');
    await tabTo(page, prompt.getByRole('button', { name: "Don't Save" }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: 'Database Tasks' })).toHaveAttribute('aria-selected', 'true');
    expect(saves).toBe(0);
});
