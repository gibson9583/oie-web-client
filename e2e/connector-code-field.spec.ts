import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { tabTo } from './keyboard-helpers.js';
import { makeChannel, CASES } from './connector-fixtures.js';
import type { Locator, Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

/*
 * Connector code fields (react-forms CodeField): the editor keeps every
 * keystroke when renders lag behind typing, and a programmatic property change
 * (Web Service Generate Envelope) still reaches the editor.
 */

const connector = (name: string, patch: any = {}) => {
    const c = CASES.find((k: any) => k.name === name)!;
    return { transportName: c.name, properties: { ...(c.properties as any)(), ...patch } };
};
const models = (page: any) => page.evaluate(() => (window as any).monaco.editor.getModels()
    .map((m: any) => m.getValue()).join('|'));

test('typing into a connector code field keeps every keystroke on a slow machine', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'CPU throttling is a Chromium DevTools feature');
    const id = 'code-field-typing';
    await mockEngine(page, { [`GET /channels/${id}`]: { channel: makeChannel(id, { source: connector('JavaScript Reader') }) } });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    await page.locator('.ce .monaco-editor').first().click();
    await page.keyboard.press('ControlOrMeta+End');
    const text = 'typedQuicklyabcdefghijklmnop';
    await page.keyboard.type(text);
    await expect.poll(() => models(page)).toContain(text);
});

test('Generate Envelope replaces the SOAP envelope in the editor', async ({ page }) => {
    const id = 'code-field-envelope';
    const envelope = '<soapenv:Envelope><soapenv:Body>generated</soapenv:Body></soapenv:Envelope>';
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel: makeChannel(id, {
            destination: connector('Web Service Sender', { operation: 'getPatient', envelope: '', soapAction: '' })
        }) },
        'POST /connectors/ws/_isWsdlCached': { boolean: true },
        'POST /connectors/ws/_generateEnvelope': envelope,
        'POST /connectors/ws/_getSoapAction': 'urn:getPatient'
    });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await expect(page.locator('.ce .monaco-editor').first()).toBeVisible();
    await page.getByRole('button', { name: 'Generate Envelope', exact: true }).click();
    await expect.poll(() => models(page)).toContain(envelope);
});

// Exercise both mappings rails against the actual receiving editor. Database
// Writer can replace its SQL editor with JavaScript after the rail has rendered.
async function openMappings(page: Page, surface: string, fallback: boolean, name: string, patch: any) {
    if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
    const id = 'destination-mapping';
    let channel = makeChannel(id, { destination: connector(name, patch) });
    const writes: any[] = [];
    await mockEngine(page, {
        [`GET /channels/${id}`]: () => ({ channel }),
        [`PUT /channels/${id}`]: (request: any) => {
            channel = request.postDataJSON().channel;
            writes.push(channel);
            return '';
        },
    });
    await page.goto(`/channels/${id}/${surface === 'wizard' ? 'guided' : 'edit'}`);
    if (surface === 'wizard') await page.locator('.wiz-step', { hasText: 'Destinations' }).click();
    else await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await expect(page.locator('.cform-section').first()).toBeVisible();
    return async () => {
        await page.getByRole('button', { name: 'Save Changes', exact: true }).first().click();
        await expect.poll(() => writes.length).toBe(1);
        const dests = writes[0].destinationConnectors.connector;
        return (Array.isArray(dests) ? dests[0] : dests).properties;
    };
}

async function codeField(page: Page, key: string, fallback: boolean) {
    const editor = page.locator(`[data-fkey="${key}"] .ce`);
    await expect(editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor')).toBeVisible();
    return editor;
}

const codeValue = (editor: Locator) => editor.evaluate(el => {
    const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
    return instance ? instance.getValue() as string : (el.querySelector('textarea.ce-area') as HTMLTextAreaElement).value;
});

async function focusCodeEnd(editor: Locator) {
    await focusCodeOffset(editor, (await codeValue(editor)).length);
}

async function focusCodeOffset(editor: Locator, offset: number) {
    await editor.evaluate((el, offset) => {
        const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
        if (instance) {
            instance.setPosition(instance.getModel().getPositionAt(offset));
            instance.focus();
        } else {
            const area = el.querySelector('textarea.ce-area') as HTMLTextAreaElement;
            area.focus();
            area.setSelectionRange(offset, offset);
        }
    }, offset);
}

for (const useScript of [false, true]) {
    const mode = useScript ? 'guided JavaScript' : 'classic SQL';
    test(`Database Reader ${mode}: Monaco follows post-process mode without leaving Source`, async ({ page }) => {
        const id = 'post-process';
        const source = connector('Database Reader', useScript
            ? { useScript, aggregateResults: true, updateMode: 3, select: 'return [];' }
            : {});
        await mockEngine(page, { [`GET /channels/${id}`]: { channel: makeChannel(id, { source }) } });
        await page.goto(`/channels/${id}/${useScript ? 'guided' : 'edit'}`);
        if (useScript) await page.locator('.wiz-step', { hasText: 'Source' }).click();
        else await page.getByRole('tab', { name: 'Source', exact: true }).click();

        // Wait for the real editor before toggling. A late upgrade already sees the new mode.
        const editor = await codeField(page, 'update', false);
        const choose = (name: string) => page.locator('[data-fkey="updateMode"]').getByRole('radio', { name }).check();
        const type = async (text: string) => {
            await focusCodeEnd(editor);
            await page.keyboard.type(text);
        };
        if (!useScript) await choose('After each message');
        const statement = useScript ? 'return 1' : 'UPDATE jobs SET done = 1';
        await type(statement);
        await expect.poll(() => codeValue(editor)).toBe(statement);

        await choose('Never');
        await type('x');
        expect(await codeValue(editor)).toBe(statement);
        await choose(useScript ? 'Once for all rows' : 'Once after all messages');
        await type(';');
        await expect.poll(() => codeValue(editor)).toBe(statement + ';');
    });
}

for (const fallback of [false, true]) {
    test(`File Writer code view replaces the selected template variable in ${fallback ? 'textarea' : 'Monaco'} by keyboard`, async ({ page }) => {
        const raw = '${message.rawData}', transformed = '${message.transformedData}';
        const save = await openMappings(page, 'classic', fallback, 'File Writer', {
            template: raw, host: '/out', outputPattern: 'out.txt',
        });
        const editor = await codeField(page, 'template', fallback);
        await editor.locator('.ce-pop-btn').press('Enter');
        const overlay = page.locator('.ce-popout-overlay');
        const input = overlay.locator(fallback ? 'textarea.ce-area' : '.monaco-editor [role="textbox"][tabindex="0"]');
        await expect(input).toBeFocused();
        const state = () => overlay.locator('.ce').evaluate(el => {
            const area = el.querySelector<HTMLTextAreaElement>('textarea.ce-area');
            if (area) return [area.value, area.selectionStart, area.selectionEnd];
            const monaco = (window as any).monaco as typeof import('monaco-editor');
            const instance = monaco.editor.getEditors().find(ed => el.contains(ed.getDomNode()))!;
            const model = instance.getModel()!;
            const range = instance.getSelection()!;
            return [instance.getValue(), model.getOffsetAt(range.getStartPosition()), model.getOffsetAt(range.getEndPosition())];
        });
        const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'));
        const modifier = fallback ? 'ControlOrMeta' : mac ? 'Meta' : 'Control';
        await page.keyboard.press(modifier + '+a');
        await expect.poll(state).toEqual([raw, 0, raw.length]);
        await page.keyboard.press(mac ? 'Control+Shift+m' : 'Control+m');
        const variables = overlay.locator('.ce-popout-var');
        await tabTo(page, variables.first());
        const index = (await variables.allTextContents()).indexOf('Transformed Data');
        expect(index).toBeGreaterThanOrEqual(0);
        for (let i = 1; i <= index; i++) {
            await page.keyboard.press('ArrowDown');
            await expect(variables.nth(i)).toBeFocused();
        }
        await expect(variables.nth(index)).toHaveAttribute('title', transformed);
        await page.keyboard.press('Enter');
        await expect(input).toBeFocused();
        await expect.poll(state).toEqual([transformed, transformed.length, transformed.length]);
        await tabTo(page, overlay.getByRole('button', { name: 'Back', exact: true }), true);
        await page.keyboard.press('Enter');
        await expect(overlay).toHaveCount(0);
        expect((await save()).template).toBe(transformed);
    });
}

async function expectCompletionScope(page: Page, channelId: string, context: string) {
    await expect.poll(() => page.evaluate(async () => {
        const path = '/core/script-completions.js';
        return (await import(path)).activeScope();
    })).toEqual({ channelId, contexts: [context] });
}

const mapping = (page: Page, label: string) => page.locator('[draggable="true"][title]').filter({ hasText: new RegExp(`^${label}$`) });

async function dropMapping(page: Page, source: Locator, target: Locator) {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent('dragstart', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
    await source.dispatchEvent('dragend', { dataTransfer });
    await dataTransfer.dispose();
}

for (const surface of ['classic', 'wizard']) {
    for (const preceding of [false, true]) {
        test(`${surface} HTTP Sender mappings after removing the ${preceding ? 'preceding' : 'chosen'} header`, async ({ page }) => {
            if (!preceding) {
                await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }));
            }
            const headers = { '@class': 'linked-hash-map', entry: ['one', 'two', 'three'].map((value, i) => ({
                string: 'X-Request-' + (i + 1), list: { string: value },
            })) };
            const save = await openMappings(page, surface, true, 'HTTP Sender', { headers, content: 'ok' });
            const values = page.getByPlaceholder('Value', { exact: true });
            await expect(values).toHaveCount(3);
            const chosen = values.nth(preceding ? 1 : 0);
            await chosen.press('ControlOrMeta+a');
            await page.keyboard.press('ArrowRight');
            await expect(chosen).toHaveJSProperty('selectionStart', 3);
            const firstRemove = values.first().locator('..').getByTitle('Remove');
            await tabTo(page, firstRemove, preceding);
            await page.keyboard.press('Enter');
            await expect(values).toHaveCount(2);
            await expect(firstRemove).toBeFocused();
            await expect(values.first()).toHaveValue('two');
            const mappings = page.getByRole('group', { name: 'Destination mappings' });
            const channelId = mappings.getByRole('button', { name: 'Channel ID', exact: true });
            await tabTo(page, channelId);
            await page.keyboard.press('Enter');
            const expected = preceding ? 'two${channelId}' : 'two';
            if (!preceding) {
                const warning = page.getByRole('dialog', { name: 'Warning' });
                await expect(warning).toContainText('Focus a text field first');
                await page.keyboard.press('Escape');
                await expect(warning).toHaveCount(0);
            }
            await expect(preceding ? values.first() : channelId).toBeFocused();
            await expect(values.first()).toHaveValue(expected);
            await expect(values.last()).toHaveValue('three');
            expect((await save()).headers.entry).toEqual([
                { string: 'X-Request-2', list: { string: [expected] } },
                { string: 'X-Request-3', list: { string: ['three'] } },
            ]);
        });
    }

    for (const fallback of [false, true]) {
        const backend = fallback ? 'textarea' : 'Monaco';
        test(`${surface} ${backend}: JavaScript Writer saves channel globals and Swing snippets in expressions, strings and E4X`, async ({ page }, testInfo) => {
            let expected = 'var transformed = ;\nvar channel = ;\nvar channelLabel = ;\nvar external = "";\nvar xml = <root></root>;\n\nreturn transformed;';
            const save = await openMappings(page, surface, fallback, 'JavaScript Writer', { script: expected });
            const editor = await codeField(page, 'script', fallback);
            await focusCodeOffset(editor, expected.indexOf(';'));
            await mapping(page, 'Transformed Data').click();
            expected = expected.replace('var transformed = ;', 'var transformed = connectorMessage.getTransformedData();');
            await expect.poll(() => codeValue(editor)).toBe(expected);
            await focusCodeOffset(editor, expected.indexOf(';\nvar channelLabel'));
            await dropMapping(page, mapping(page, 'Channel ID'), editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor'));
            expected = expected.replace('var channel = ;', 'var channel = channelId;');
            await expect.poll(() => codeValue(editor)).toBe(expected);

            // A plain external text drop is literal, even if it happens to
            // contain the same text as a known destination mapping.
            await focusCodeOffset(editor, expected.indexOf('""') + 1);
            const external = await page.evaluateHandle(() => {
                const data = new DataTransfer();
                data.setData('text/plain', '${channelId}');
                return data;
            });
            await editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor').dispatchEvent('drop', { dataTransfer: external });
            await external.dispose();
            expected = expected.replace('""', '"${channelId}"');
            await expect.poll(() => codeValue(editor)).toBe(expected);

            // Swing retains CDATA in JavaScript: it is an XML fragment, so test
            // insertion in an E4X literal rather than as a standalone expression.
            await expect(mapping(page, 'Count')).toHaveCount(0);
            await focusCodeOffset(editor, expected.indexOf('</root>'));
            await dropMapping(page, mapping(page, 'CDATA Tag'), editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor'));
            expected = expected.replace('<root></root>', '<root><![CDATA[]]></root>');
            await expect.poll(() => codeValue(editor)).toBe(expected);

            await editor.locator('.ce-pop-btn').click({ force: true });
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^Channel ID$/ })).toHaveAttribute('title', 'channelId');
            const channelName = overlay.locator('.ce-popout-var').filter({ hasText: /^Channel Name$/ });
            await expect(channelName).toHaveAttribute('title', 'channelName');
            await focusCodeOffset(overlay.locator('.ce'), expected.indexOf(';\nvar external'));
            await channelName.click();
            expected = expected.replace('var channelLabel = ;', 'var channelLabel = channelName;');
            await expect.poll(() => codeValue(overlay.locator('.ce'))).toBe(expected);
            await expect(overlay.locator('.ce-popout-var', { hasText: 'Transformed Data' })).toHaveAttribute('title', 'connectorMessage.getTransformedData()');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^Count$/ })).toHaveCount(0);
            await expect(overlay.locator('.ce-popout-var', { hasText: 'CDATA Tag' })).toHaveAttribute('title', '<![CDATA[]]>');
            await focusCodeOffset(overlay.locator('.ce'), expected.indexOf('\n\nreturn') + 1);
            await overlay.locator('.ce-popout-var', { hasText: 'Unique ID' }).click();
            expected = expected.replace('\n\nreturn', '\nvar uuid = UUIDGenerator.getUUID();\nreturn');
            await expect.poll(() => codeValue(overlay.locator('.ce'))).toBe(expected);
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
            const saved = await save();
            expect(saved.script).toBe(expected);
            // Preserve the browser's actual PUT script for Rhino execution in
            // the engine-context audit; this is code, not commented-out tokens.
            const scriptPath = testInfo.outputPath('saved-script.js');
            await writeFile(scriptPath, saved.script);
            await testInfo.attach('saved-script', { path: scriptPath, contentType: 'application/javascript' });
        });

        test(`${surface} ${backend}: Database Writer saves JavaScript mappings while Use JavaScript is enabled`, async ({ page }) => {
            const save = await openMappings(page, surface, fallback, 'Database Writer', { query: 'SELECT 1' });
            await page.locator('[data-fkey="useScript"]').getByRole('radio', { name: 'Yes', exact: true }).check();
            const editor = await codeField(page, 'query', fallback);
            const boilerplate = await codeValue(editor);
            await focusCodeEnd(editor);
            if (!fallback) await expectCompletionScope(page, 'destination-mapping', 'DESTINATION_DISPATCHER');
            await mapping(page, 'Unique ID').click();
            const expected = boilerplate + 'var uuid = UUIDGenerator.getUUID();';
            await expect.poll(() => codeValue(editor)).toBe(expected);
            await expect(mapping(page, 'Count')).toHaveCount(0);

            // Swing's transfer mode belongs to the destination connector, so
            // its plain text fields receive the same JavaScript snippets.
            const username = page.locator('input[data-fkey="username"]');
            await username.fill('mapped-');
            await mapping(page, 'Channel ID').click();
            await dropMapping(page, mapping(page, 'Raw Data'), username);
            const expectedUsername = 'mapped-channelIdconnectorMessage.getRawData()';
            await expect(username).toHaveValue(expectedUsername);
            const saved = await save();
            expect(saved.useScript).toBe(true);
            expect(saved.query).toBe(expected);
            expect(saved.username).toBe(expectedUsername);
        });

        test(`${surface} ${backend}: Database Writer mappings follow SQL to JavaScript to SQL switches`, async ({ page }) => {
            const save = await openMappings(page, surface, fallback, 'Database Writer', { query: 'SELECT ' });
            let editor = await codeField(page, 'query', fallback);
            await focusCodeEnd(editor);
            await mapping(page, 'Channel ID').click();
            await expect.poll(() => codeValue(editor)).toBe('SELECT ${channelId}');

            await page.locator('[data-fkey="useScript"]').getByRole('radio', { name: 'Yes', exact: true }).check();
            editor = await codeField(page, 'query', fallback);
            const boilerplate = await codeValue(editor);
            await focusCodeEnd(editor);
            await dropMapping(page, mapping(page, 'Transformed Data'), editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor'));
            await expect.poll(() => codeValue(editor)).toBe(boilerplate + 'connectorMessage.getTransformedData()');

            await page.locator('[data-fkey="useScript"]').getByRole('radio', { name: 'No', exact: true }).check();
            editor = await codeField(page, 'query', fallback);
            await focusCodeEnd(editor);
            await mapping(page, 'Transformed Data').click();
            await expect.poll(() => codeValue(editor)).toBe('${message.transformedData}');
            const saved = await save();
            expect(saved.useScript).toBe(false);
            expect(saved.query).toBe('${message.transformedData}');
        });
    }

    test(`${surface}: template fields retain Velocity tokens and template-only mappings`, async ({ page }) => {
        const save = await openMappings(page, surface, true, 'File Writer', { template: '' });
        const editor = await codeField(page, 'template', true);
        await focusCodeEnd(editor);
        await mapping(page, 'Transformed Data').click();
        await dropMapping(page, mapping(page, 'Count'), editor.locator('textarea.ce-area'));
        await expect.poll(() => codeValue(editor)).toBe('${message.transformedData}${COUNT}');
        await editor.locator('.ce-pop-btn').click({ force: true });
        const overlay = page.locator('.ce-popout-overlay');
        await expect(overlay.locator('.ce-popout-var', { hasText: 'Transformed Data' })).toHaveAttribute('title', '${message.transformedData}');
        await overlay.locator('.ce-popout-var', { hasText: 'CDATA Tag' }).click();
        await overlay.getByRole('button', { name: 'Back', exact: true }).click();

        // Classic's controlled text inputs must still update their saved property.
        if (surface === 'classic') {
            const filename = page.locator('input[data-fkey="outputPattern"]');
            await filename.fill('mapped-');
            await mapping(page, 'Channel ID').click();
            await dropMapping(page, mapping(page, 'Unique ID'), filename);
            await expect(filename).toHaveValue('mapped-${channelId}${UUID}');
        }
        const saved = await save();
        expect(saved.template).toBe('${message.transformedData}${COUNT}<![CDATA[]]>');
        if (surface === 'classic') expect(saved.outputPattern).toBe('mapped-${channelId}${UUID}');
    });
}

for (const name of ['JavaScript Reader', 'Database Reader', 'HTTP Listener']) {
    test(`${name} Monaco: source code views do not offer destination-only mappings`, async ({ page }) => {
        const id = 'source-mapping-context';
        const source = connector(name, name === 'Database Reader' ? { useScript: true, updateMode: 3, select: 'return [];', update: 'return;' } : {});
        if (name === 'HTTP Listener') source.properties.pluginProperties = {
            'com.mirth.connect.plugins.httpauth.javascript.JavaScriptHttpAuthProperties': {
                '@version': '4.6.0', authType: 'JAVASCRIPT', script: 'return AUTHORIZED;',
            },
        };
        await mockEngine(page, { [`GET /channels/${id}`]: { channel: makeChannel(id, { source }) } });
        await page.goto(`/channels/${id}/edit`);
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        const editors = page.locator('.ce');
        await expect(editors).toHaveCount(name === 'Database Reader' ? 2 : 1);
        for (let index = 0; index < await editors.count(); index++) {
            const editor = editors.nth(index);
            await expect(editor.locator('.monaco-editor')).toBeVisible();
            await editor.locator('.ce-pop-btn').click({ force: true });
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay).toBeVisible();
            await expect(overlay.locator('.ce-popout-vars')).toHaveCount(0);
            await expectCompletionScope(page, id, 'SOURCE_RECEIVER');
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
        }
    });
}

test('HTTP authentication releases its completion scope when its script editor is removed', async ({ page }) => {
    const id = 'auth-scope-disposal';
    await mockEngine(page, { [`GET /channels/${id}`]: {
        channel: makeChannel(id, { source: connector('HTTP Listener') }),
    } });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const authType = page.locator('.field').filter({ has: page.getByText('Authentication Type', { exact: true }) }).locator('select');
    const readScope = () => page.evaluate(async () => {
        const path = '/core/script-completions.js';
        return (await import(path)).activeScope();
    });
    const previousScope = await readScope();

    await authType.selectOption('JAVASCRIPT');
    const editor = page.locator('.ce');
    await expect(editor.locator('.monaco-editor')).toBeVisible();
    await focusCodeEnd(editor);
    await expectCompletionScope(page, id, 'SOURCE_RECEIVER');

    // This unmount does not change routes, so the route-level Monaco sweep
    // cannot hide an incorrect destroy/dispose hook in the plugin.
    await authType.selectOption('NONE');
    await expect(editor).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as any).monaco.editor.getModels().length)).toBe(0);
    await expect.poll(readScope).toEqual(previousScope);

    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await expect(editor.locator('.monaco-editor')).toBeVisible();
    await focusCodeEnd(editor);
    await expectCompletionScope(page, id, 'CHANNEL_DEPLOY');
    await expect.poll(() => page.evaluate(() => (window as any).monaco.editor.getModels().length)).toBe(1);
});
