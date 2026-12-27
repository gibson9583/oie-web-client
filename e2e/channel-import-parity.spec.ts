import type { Page, Request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import {
    channelWrite, channelXml, existingGroups, groupXml, importedLibrary, invalidChannelSummary, invalidLifecycleScript,
    latestChannel, library, missingJmsDraft, template, type ChannelWrite, type Model
} from './channel-import-fixtures.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

async function setup(page: Page, overrides: Model = {}) {
    const writes: { path: string; override: string | null; parts: Model }[] = [];
    await page.addInitScript(() => {
        const fetch = window.fetch;
        (window as any).__importForms = [];
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const [, init] = args;
            if (init?.body instanceof FormData) {
                const fields = await Promise.all([...init.body.entries()].map(async ([key, value]) => {
                    const text = typeof value === 'string' ? value : await value.text();
                    return [key, value instanceof Blob && value.type === 'application/xml' ? text : JSON.parse(text)];
                }));
                (window as any).__importForms.push(Object.fromEntries(fields));
            }
            return fetch(...args);
        };
    });
    const record = async (request: any, result: any) => {
        const url = new URL(request.url());
        const parts = await page.evaluate(() => (window as any).__importForms.shift());
        writes.push({ path: url.pathname, override: url.searchParams.get('override'), parts });
        return result;
    };
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: existingGroups() } },
        'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
        'POST /channelgroups/_bulkUpdate': (request: any) => record(request, true),
        'POST /codeTemplateLibraries/_bulkUpdate': (request: any) => record(request, { codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: {} } }),
        ...overrides
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Channels', exact: true }).click();
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    return writes;
}

async function importFile(page: Page, xml: string, task = 'Import Group') {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: task, exact: true }).click();
    const format = xml.trim().startsWith('<') ? 'xml' : 'json';
    await (await chooser).setFiles({ name: `parity.${format}`, mimeType: `application/${format}`, buffer: Buffer.from(xml) });
}

async function acceptChannelOverwrite(page: Page) {
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Channel', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
}

async function importNewDraft(page: Page, id: string, content: string) {
    const writes: Request[] = [], deploys: Request[] = [];
    const validated: (string | null)[] = [];
    await setup(page, {
        [`GET /channels/${id}`]: () => content.startsWith('<') ? writes[0]?.postData() ?? null : writes[0]?.postDataJSON() ?? null,
        'POST /channels': (request: Request) => { writes.push(request); return true; },
        [`PUT /channels/${id}`]: () => { throw new Error('Unexpected update of an imported draft'); },
        [`POST /channels/${id}/_deploy`]: (request: Request) => { deploys.push(request); return ''; },
        'POST /javascript/_validate': (request: Request) => {
            validated.push(request.postData());
            return { error: request.postData() === invalidLifecycleScript ? 'Error on line 1: syntax error.' : null };
        }
    });
    await importFile(page, content, 'Import Channel');
    return { writes, deploys, validated };
}

test('XML import retains and validates typed lifecycle script text before deployment', async ({ page }) => {
    const channel = makeChannel('typed-script');
    const script = '  // deploy & start\n  return;';
    channel.deployScript = { '@class': 'string', '@xml:space': 'preserve', $: script };
    channel.undeployScript = { '@class': 'null' };
    await page.route('**/vendor/monaco/**', route => route.abort());
    const { writes, validated, deploys } = await importNewDraft(page, channel.id, fixtureXml('channel', channel));
    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await expect(page.locator('textarea.ce-area')).toHaveValue(script);
    await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
    await page.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect.poll(() => deploys).toHaveLength(1);
    expect(validated.sort()).toEqual([script, channel.preprocessingScript, channel.postprocessingScript].sort());
    expect(writes).toHaveLength(1);
    const savedScripts = await page.evaluate(xml => Array.from(
        new DOMParser().parseFromString(xml ?? '', 'application/xml').querySelectorAll('deployScript, undeployScript'),
        node => [node.tagName, node.textContent]
    ), writes[0].postData());
    expect(savedScripts).toEqual([['deployScript', script]]);
});

test('warns when the engine saves an imported draft as invalid and preserves recovery XML', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    const { channel, jms, placeholder } = missingJmsDraft();
    const creates: ChannelWrite[] = [];
    const updates: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/missing-jms': () => creates.length ? placeholder(1 + updates.length) : null,
        'POST /channels': (request: Request) => { creates.push(channelWrite(request)); return true; },
        'PUT /channels/missing-jms': (request: Request) => { updates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () =>
            invalidChannelSummary((updates.at(-1) ?? creates[0]).body!, 1 + updates.length)
    });
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await save.click();
    await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
    await expect(page.getByText('Saved Missing JMS', { exact: true })).toHaveCount(0);
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(save).toHaveCount(0);
    expect(creates).toHaveLength(1);
    expect(creates[0].body).toContain(jms.class);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    const exported = readFileSync(await (await download).path(), 'utf8');
    expect(exported).toContain(jms.class);
    expect(exported).toContain('<destinationName>queue.test</destinationName>');
    expect(exported).toContain('<revision>1</revision>');

    await page.getByPlaceholder('Describe what this channel does…').fill('Retain this edit');
    await save.click();
    await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
    expect(creates).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].body).toContain('Retain this edit');
    expect(updates[0].body).toContain(jms.class);
});

test('a repaired import clears the invalid result after a failed readback and requires a fresh Enable before deployment', async ({ page }) => {
    const { channel, jms, placeholder } = missingJmsDraft();
    const creates: ChannelWrite[] = [];
    const updates: ChannelWrite[] = [];
    channel.exportData = { metadata: { enabled: true } };
    let failedReadbacks = 0, deploys = 0;
    await setup(page, {
        'GET /channels/missing-jms': () => {
            if (!creates.length) return null;
            if (!updates.length) return placeholder();
            if (++failedReadbacks === 1) return { __status: 503 };
            return updates.at(-1)!.body;
        },
        'POST /channels': (request: Request) => { creates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(creates[0].body!, 1),
        'POST /channels/missing-jms/_deploy': () => { deploys++; return ''; },
        'PUT /channels/missing-jms': (request: Request) => { updates.push(channelWrite(request)); return true; }
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    await expect(enabled).toBeChecked();
    await save.click();
    await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(enabled).not.toBeChecked();
    await expect(save).toHaveCount(0);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    const type = page.locator('.dest-type-row > select');
    await type.selectOption('Channel Writer');
    await page.getByRole('dialog', { name: 'Change Connector Type', exact: true })
        .getByRole('button', { name: 'Switch Type', exact: true }).click();
    await expect(type).toHaveValue('Channel Writer');
    await save.click();
    await expect(page.getByText('Saved Missing JMS', { exact: true })).toBeVisible();
    await expect(warning).toHaveCount(0);
    expect(failedReadbacks).toBe(1);
    expect(creates).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(updates[0].body).toContain('Channel Writer');
    expect(updates[0].body).not.toContain(jms.class);
    expect(updates[0].body).toMatch(/<metadata>\s*<enabled>false<\/enabled>/);

    const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
    await deploy.click();
    await expect(warning).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await enabled.check();
    await deploy.click();
    await page.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect.poll(() => deploys).toBe(1);
    expect(updates).toHaveLength(2);
    expect(updates[1].body).toMatch(/<metadata>\s*<enabled>true<\/enabled>/);
});

for (const scope of ['Channel', 'Group']) {
    test(`${scope} backup restores XStream control characters through the import dialog`, async ({ page }) => {
        const senderText = 'FIELD1\u001fFIELD2\rLiteral &#31;';
        const code = '// Separator: \u001f\rfunction test() {}';
        const bundledTemplate = template('tpl');
        bundledTemplate.properties.code = code;
        const sender = CASES.find(item => item.name === 'JMS Sender')!;
        const source = makeChannel('c-started', {
            destination: { transportName: sender.name, properties: { ...sender.properties(), template: senderText } }
        });
        source.name = 'Demo Started';
        source.exportData = { codeTemplateLibraries: { codeTemplateLibrary: {
                ...library('lib', [bundledTemplate]), enabledChannelIds: { string: ['c-started'] }
        } } };
        let restoring = false;
        const channels: ChannelWrite[] = [];
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        const writes = await setup(page, {
            'GET /channels': () => ({ list: { channel: restoring ? [] : [source] } }),
            'GET /channels/c-started': () => restoring ? channels.at(-1)?.body ?? { channel: null } : { channel: source },
            'POST /channels': (request: any) => { channels.push(channelWrite(request)); return true; },
            'GET /channelgroups': () => restoring ? '<list/>' : '<list>'
                + groupXml('g-1', 'Demo Group', '<channel><id>c-started</id></channel>') + '</list>',
            'PUT /channels/c-started': (request: any) => { channels.push(channelWrite(request)); return true; }
        });
        await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'yes' }));
        const download = page.waitForEvent('download');
        if (scope === 'Group') {
            await page.getByRole('gridcell', { name: '[Demo Group]', exact: true }).click();
            await page.getByRole('button', { name: 'Export Group', exact: true }).click();
        } else {
            await page.getByRole('gridcell', { name: 'Demo Started', exact: true }).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Export All Channels', exact: true }).click();
        }
        const bytes = readFileSync(await (await download).path());
        let xml: string;
        if (scope === 'Channel') {
            const zip = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(bytes));
            const [entry] = await zip.getEntries();
            xml = await entry.getData(new zipjs.TextWriter());
            await zip.close();
        } else xml = bytes.toString('utf8');

        restoring = true;
        const task = `Import ${scope}`;
        await importFile(page, xml, task);
        const bundlePrompt = page.getByRole('dialog', { name: task, exact: true });
        await expect(bundlePrompt).toBeVisible();
        await bundlePrompt.getByRole('button', { name: 'Yes', exact: true }).click();
        if (scope === 'Channel') {
            await expect(page).toHaveURL(/\/channels\/c-started\/edit/);
            expect(channels).toHaveLength(0);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(page.getByText('Saved Demo Started', { exact: true })).toBeVisible();
        } else await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
        expect(channels).toHaveLength(1);
        expect(channels[0].body).toContain('<template>FIELD1&#31;FIELD2&#13;Literal &amp;#31;</template>');
        expect(writes[0].parts.updatedCodeTemplates).toContain('<code>// Separator: &#31;&#13;function test() {}</code>');
        if (scope === 'Group') {
            expect(writes[1].parts.channelGroups.set.channelGroup).toMatchObject([
                { id: 'g-1', channels: { channel: [{ id: 'c-started' }] } }
            ]);
        }
    });
}

test('a failed embedded channel is excluded while successful channels remain imported', async ({ page }) => {
    const writes = await setup(page, { 'PUT /channels/*': (request: any) => request.postData().includes('<id>bad</id>')
        ? { __status: 500, body: 'channel rejected' } : true });
    await importFile(page, groupXml('new', 'Imported Group', channelXml('good', 'Good') + channelXml('bad', 'Bad')));
    // The final summary is the top modal; the retained per-channel error sits
    // below it. Assert and dismiss the summary before inspecting error details.
    const summary = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(summary).toContainText('Imported 1 group(s) from parity.xml; 1 channel(s) were skipped or failed.');
    await summary.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('channel rejected');
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new').channels.channel).toEqual([{ id: 'good' }]);
});

test('group conflict retry sends the same channel without repeating bundled library writes', async ({ page }) => {
    const calls: ChannelWrite[] = [];
    const writes = await setup(page, {
        'GET /channels/c-started': latestChannel(1),
        'PUT /channels/c-started': (request: any) => { calls.push(channelWrite(request)); return calls.length > 1; }
    });
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('c-started', 'Demo Started', importedLibrary)));
    await acceptChannelOverwrite(page);
    await page.getByRole('dialog', { name: 'Import Group', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    expect(calls).toEqual([
        { override: 'false', startEdit: null, body: expect.any(String) },
        { override: 'true', startEdit: null, body: calls[0].body }
    ]);
    expect(calls[0].body).not.toContain('<codeTemplateLibraries>');
    expect(writes.filter(write => write.path.includes('codeTemplateLibraries'))).toHaveLength(1);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: 'c-started' }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels).toBeNull();
});
