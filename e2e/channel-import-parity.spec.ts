import type { Page, Request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { DEFAULT_FIXTURES } from './fixtures.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

type Model = Record<string, any>;
const existingGroups = () => [{ id: 'g-1', name: 'Demo Group', revision: 7, channels: { channel: [{ id: 'c-started' }] } }];
const template = (id: string) => ({ id, name: id, revision: 3, properties: { '@class': 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties', type: 'FUNCTION', code: 'original code' } });
const library = (id: string, templates: Model[] = []) => ({ id, name: id, revision: 4, includeNewChannels: false, enabledChannelIds: '', disabledChannelIds: '', codeTemplates: { codeTemplate: templates } });
const importedLibrary = `<codeTemplateLibrary version="4.6.0"><id>lib</id><name>lib</name><revision>0</revision><includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/><codeTemplates><codeTemplate version="4.6.0"><id>tpl</id><name>tpl</name><revision>0</revision><properties class="com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties" version="4.6.0"><type>FUNCTION</type><code>imported code</code></properties></codeTemplate></codeTemplates></codeTemplateLibrary>`;
const channelXml = (id: string, name: string, libraries = '') => `<channel version="4.6.0"><id>${id}</id><name>${name}</name><revision>1</revision>${libraries ? `<exportData><codeTemplateLibraries>${libraries}</codeTemplateLibraries></exportData>` : ''}</channel>`;
const groupXml = (id: string, name: string, channels = '<channel><id>c-stopped</id></channel>') => `<channelGroup version="4.6.0"><id>${id}</id><name>${name}</name><revision>1</revision><channels>${channels}</channels></channelGroup>`;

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

type ChannelWrite = { override: string | null; startEdit: string | null; body: string | null };
function channelWrite(request: any): ChannelWrite {
    const params = new URL(request.url()).searchParams;
    return { override: params.get('override'), startEdit: params.get('startEdit'), body: request.postData() };
}
function importChannelContent(format: 'xml' | 'json', id = 'c-started', name = 'Demo Started') {
    return format === 'xml' ? channelXml(id, name) : JSON.stringify({ channel: { '@version': '4.6.0', id, name, revision: 1 } });
}
const latestChannel = (userId?: number | string) => ({ channel: { id: 'c-started', name: 'Demo Started', revision: 8,
    exportData: { metadata: { userId, lastModified: { time: 1_900_000_000_000, timezone: 'UTC' } } } } });
async function acceptChannelOverwrite(page: Page) {
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Channel', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
}

const legacyChannel = '<channel version="3.4.2"><id>legacy-backup</id><name>Legacy backup</name><revision>0</revision>'
    + '<enabled>false</enabled><properties/><sourceConnector version="3.4.2">'
    + '<properties class="com.mirth.connect.connectors.vm.VmReceiverProperties" version="3.4.2"/>'
    + '<transportName>Channel Reader</transportName><transformer version="3.4.2"><steps/></transformer>'
    + '</sourceConnector><destinationConnectors/></channel>';

function missingJmsDraft() {
    const jms = CASES.find(connector => connector.name === 'JMS Sender')!;
    const id = 'missing-jms';
    const name = 'Missing JMS';
    const channel = makeChannel(id, { destination: { transportName: jms.name, properties: jms.properties() } });
    channel.name = name;
    const placeholder = (revision = 1) => `<channel version="4.6.0"><id>${id}</id><name>${name}</name>`
        + `<revision>${revision}</revision><nextMetaDataId>1</nextMetaDataId>`
        + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
        + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/>'
        + '<exportData><metadata><enabled>false</enabled></metadata></exportData></channel>';
    return { channel, jms, placeholder };
}

function invalidChannelSummary(body: string, revision: number): string {
    const original = body.replace(/<revision>\d+<\/revision>/, `<revision>${revision}</revision>`);
    return '<list><channelSummary><channelId>missing-jms</channelId><channelStatus>'
        + original + '</channelStatus></channelSummary></list>';
}

const invalidLifecycleScript = 'var invalid = ;';

async function importNewDraft(page: Page, id: string, content: string) {
    const writes: Request[] = [], deploys: Request[] = [];
    const validated: (string | null)[] = [];
    const record = (request: Request) => {
        expect(request.method()).toBe(writes.length ? 'PUT' : 'POST');
        writes.push(request);
        return true;
    };
    await setup(page, {
        [`GET /channels/${id}`]: () => {
            const last = writes.at(-1);
            if (!last) return null;
            return content.startsWith('<') ? last.postData() : last.postDataJSON();
        },
        'POST /channels': record,
        [`PUT /channels/${id}`]: record,
        [`POST /channels/${id}/_deploy`]: (request: Request) => { deploys.push(request); return ''; },
        'POST /javascript/_validate': (request: Request) => {
            validated.push(request.postData());
            return { error: request.postData() === invalidLifecycleScript ? 'Error on line 1: syntax error.' : null };
        }
    });
    await importFile(page, content, 'Import Channel');
    return { writes, deploys, validated, save: page.getByRole('button', { name: 'Save Changes', exact: true }) };
}

async function deployNewDraft(page: Page, deploys: Request[]) {
    await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
        .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect.poll(() => deploys.length).toBe(1);
}

for (const wrapped of [false, true]) {
    test(`JSON import preserves exact numeric metadata names${wrapped ? ' with singleton properties' : ''} through Revert and Save`, async ({ page }) => {
        const channel = makeChannel('numeric-columns');
        channel.properties.metaDataColumns.metaDataColumn = ['FIRST', 'SECOND'].map(name => ({ name, type: 'STRING', mappingName: name }));
        if (wrapped) channel.properties = [channel.properties];
        const content = JSON.stringify({ channel }).replace('"name":"FIRST"', '"name":0')
            .replace('"name":"SECOND"', '"name":9007199254740993');
        const { writes, save } = await importNewDraft(page, channel.id, content);
        const panel = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
        const names = panel.locator('input[type=text]');
        await expect(names.first()).toHaveValue('0');
        await expect(names.nth(2)).toHaveValue('9007199254740993');
        await names.nth(2).fill('0');
        await panel.getByRole('button', { name: 'Revert', exact: true }).click();
        await page.getByRole('dialog', { name: 'Revert Custom Metadata' }).getByRole('button', { name: 'Revert' }).click();
        await save.click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].postDataJSON().channel.properties.metaDataColumns.metaDataColumn.map((column: Model) => column.name)).toEqual(['0', '9007199254740993']);
    });
}

for (const collection of ['unwrapped', 'wrapped', 'qualified'] as const) {
    test(`JSON import preserves wrapped metadata names (${collection} collection)`, async ({ page }) => {
        const channel = makeChannel('wrapped-metadata');
        const names = [['SOURCE'], { '@class': 'string', $: 'TYPE' }, { $: 'CUSTOM' },
            { '@class': 'java.lang.String', $: 'QUALIFIED' }, ['LARGE_ARRAY'], { $: 'LARGE_SCALAR' }];
        const expected = ['SOURCE', 'TYPE', 'CUSTOM', 'QUALIFIED', '9007199254740993', '9007199254740995']
            .map((name, index) => ({ name, type: 'STRING', mappingName: `mapping${index}` }));
        const alias = collection === 'qualified' ? 'com.mirth.connect.donkey.model.channel.MetaDataColumn' : 'metaDataColumn';
        const columns = { [alias]: expected.map((column, index) => ({ ...column, name: names[index] })) };
        channel.properties.metaDataColumns = collection === 'unwrapped' ? columns : [columns];
        const content = JSON.stringify({ channel }).replace('"LARGE_ARRAY"', '9007199254740993')
            .replace('"LARGE_SCALAR"', '9007199254740995');
        const { writes, save } = await importNewDraft(page, channel.id, content);
        const panel = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
        const fields = panel.locator('input[type=text]');
        await expect(fields).toHaveCount(expected.length * 2);
        for (const [index, column] of expected.entries()) {
            await expect(fields.nth(index * 2)).toHaveValue(column.name);
            await expect(fields.nth(index * 2 + 1)).toHaveValue(column.mappingName);
        }
        await save.click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].postDataJSON().channel.properties.metaDataColumns[alias]).toEqual(expected);
    });
}

for (const [shape, collection] of [['empty object', {}], ['linked list', { '@class': 'linked-list' }], ['empty text', '']] as const) {
    test(`JSON import preserves empty metadata columns (${shape})`, async ({ page }) => {
        const channel = makeChannel('empty-metadata');
        channel.properties.metaDataColumns = [collection];
        const { writes, save } = await importNewDraft(page, channel.id, JSON.stringify({ channel }));
        await expect(page.getByText('No custom metadata columns', { exact: true })).toBeVisible();
        await save.click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].postDataJSON().channel.properties.metaDataColumns).toEqual(collection);
    });
}

for (const format of ['json', 'xml'] as const) {
    test(`${format.toUpperCase()} import validates and saves padded pruning ages as decimal days`, async ({ page }) => {
        const channel = makeChannel('pruning-record');
        channel.exportData = { metadata: { enabled: true, pruningSettings: [{
            pruneMetaDataDays: ['010'], pruneContentDays: [{ '@class': 'int', $: '060' }], archiveEnabled: false
        }] } };
        const data = format === 'xml' ? fixtureXml('channel', channel) : JSON.stringify({ channel });
        const { writes, save } = await importNewDraft(page, channel.id, data);
        await save.click();
        const error = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
        await expect(error).toContainText('Content pruning age cannot be greater than metadata pruning age');
        expect(writes).toEqual([]);
        await error.getByRole('button', { name: 'OK', exact: true }).click();
        const metadata = page.getByRole('spinbutton', { name: 'Metadata pruning age (days)' });
        const content = page.getByRole('spinbutton', { name: 'Content pruning age (days)' });
        await expect(metadata).toHaveValue('10');
        await expect(content).toHaveValue('60');
        await content.fill('9');
        await save.click();
        await expect.poll(() => writes.length).toBe(1);
        if (format === 'xml') {
            expect(writes[0].postData()).toContain('<pruneMetaDataDays>10</pruneMetaDataDays>');
            expect(writes[0].postData()).toContain('<pruneContentDays>9</pruneContentDays>');
        } else {
            expect(writes[0].postDataJSON().channel.exportData.metadata.pruningSettings).toMatchObject({
                pruneMetaDataDays: 10, pruneContentDays: 9, archiveEnabled: false
            });
        }
    });
}

for (const field of ['exportData', 'metadata'] as const) {
    test(`JSON import with singleton ${field} saves invalid scripts disabled and can be corrected`, async ({ page }) => {
        const channel = makeChannel('script-record');
        const typedScript = { '@class': 'string', $: invalidLifecycleScript };
        channel.deployScript = field === 'exportData' ? [typedScript] : typedScript;
        channel.undeployScript = [];
        channel.exportData = { metadata: { enabled: true, pruningSettings: { pruneMetaDataDays: 10 } } };
        if (field === 'exportData') channel.exportData = [channel.exportData];
        else channel.exportData.metadata = [channel.exportData.metadata];
        await page.route('**/vendor/monaco/**', route => route.abort());
        const { writes, save, deploys } = await importNewDraft(page, channel.id, JSON.stringify({ channel }));
        await save.click();
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        await expect(warning).toContainText('Channel saved disabled');
        expect(writes).toHaveLength(1);
        expect(writes[0].postDataJSON().channel).toMatchObject({
            deployScript: invalidLifecycleScript, undeployScript: '',
            exportData: { metadata: { enabled: false, pruningSettings: { pruneMetaDataDays: 10 } } }
        });
        expect(deploys).toHaveLength(0);
        await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

        await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
        await page.locator('textarea.ce-area').fill('return;');
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
        await deployNewDraft(page, deploys);
        expect(writes.map(request => request.postDataJSON().channel.exportData.metadata.enabled)).toEqual([false, true]);
    });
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
    await deployNewDraft(page, deploys);
    expect(validated.sort()).toEqual([script, channel.preprocessingScript, channel.postprocessingScript].sort());
    expect(writes).toHaveLength(1);
    const savedScripts = await page.evaluate(xml => {
        const saved = new DOMParser().parseFromString(xml ?? '', 'application/xml');
        return {
            deploy: saved.querySelector('deployScript')?.textContent,
            undeploy: saved.querySelector('undeployScript')?.textContent ?? null,
        };
    }, writes[0].postData());
    expect(savedScripts).toEqual({ deploy: script, undeploy: null });
});

for (const field of ['exportData', 'metadata', 'pruningSettings', 'pruneMetaDataDays'] as const) {
    test(`XML import with null ${field} saves invalid scripts disabled and preserves pruning edits`, async ({ page }) => {
        const channel = makeChannel('xml-null-metadata');
        channel.deployScript = invalidLifecycleScript;
        const marker = { '@class': 'null' };
        const pruningSettings = field === 'pruningSettings' ? marker : { pruneMetaDataDays: marker, pruneContentDays: marker };
        const metadata = field === 'metadata' ? marker : { enabled: true, pruningSettings };
        channel.exportData = field === 'exportData' ? marker : { metadata };
        const { writes, save } = await importNewDraft(page, channel.id, fixtureXml('channel', channel));
        const age = page.getByRole('spinbutton', { name: 'Metadata pruning age (days)' });
        await expect(age).toBeDisabled();
        await expect(page.getByRole('spinbutton', { name: 'Content pruning age (days)' })).toBeDisabled();
        await page.getByRole('radio', { name: 'Prune metadata older than' }).check();
        await age.fill('10');
        await save.click();
        await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toContainText('Channel saved disabled');

        expect(writes).toHaveLength(1);
        const savedData = writes[0].postData()?.match(/<exportData\b[\s\S]*?<\/exportData>/)?.[0];
        expect(savedData).toContain('<enabled>false</enabled>');
        expect(savedData).toContain('<pruneMetaDataDays>10</pruneMetaDataDays>');
        expect(savedData).not.toContain('class="null"');
    });
}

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

for (const savedByThisEdit of [true, false]) {
    test(`invalid import with a concurrent revision advance ${savedByThisEdit ? 'warns for this save' : 'ignores a later save'}`, async ({ page }) => {
        const { channel, placeholder } = missingJmsDraft();
        channel.exportData = { metadata: { enabled: true } };
        const updates: ChannelWrite[] = [];
        let existing = false;
        let summaries = 0;
        await setup(page, {
            'GET /channels/missing-jms': () => {
                if (!existing) return null;
                if (updates.length === 2) return placeholder(3);
                return { channel: { ...channel, revision: updates.length + 1,
                    exportData: { metadata: { userId: 2 } } } };
            },
            'PUT /channels/missing-jms': (request: Request) => {
                updates.push(channelWrite(request));
                return updates.length === 2;
            },
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                summaries++;
                const original = updates[1].body!;
                const xml = savedByThisEdit ? original : original.replace(/<lastModified>\s*<time>\d+/, '<lastModified><time>0');
                return invalidChannelSummary(xml, 3);
            }
        });
        await importFile(page, fixtureXml('channel', channel), 'Import Channel');
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
        await expect(save).toBeVisible();
        existing = true;
        await save.click();
        const overwrite = conflict.getByRole('button', { name: 'Overwrite', exact: true });
        await overwrite.click();
        await overwrite.click();
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        if (savedByThisEdit) {
            await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
            await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
            await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).not.toBeChecked();
            const revision = await page.evaluate(async () => (await import(String('/core/store.js'))).getState('editingChannel').revision);
            expect(revision).toBe(3);
        } else {
            await expect(page.getByText('Saved Missing JMS', { exact: true })).toBeVisible();
            await expect(warning).toHaveCount(0);
            await expect(page.getByRole('checkbox', { name: 'Enabled', exact: true })).toBeChecked();
        }
        expect(summaries).toBe(1);
        expect(updates.map(update => update.override)).toEqual(['false', 'true']);
        expect(updates[1].body).toContain('<revision>2</revision>');
    });
}

test('a matching invalid revision from another user still requires overwrite confirmation', async ({ page }) => {
    const { channel, placeholder } = missingJmsDraft();
    const updates: ChannelWrite[] = [];
    let existing = false;
    let summaries = 0;
    await setup(page, {
        'GET /channels/missing-jms': () => {
            if (!existing) return null;
            if (updates.length) return placeholder(2);
            return { channel: { ...makeChannel(channel.id), name: channel.name, revision: 1,
                exportData: { metadata: { userId: 1 } } } };
        },
        'PUT /channels/missing-jms': (request: Request) => { updates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => {
            summaries++;
            return invalidChannelSummary(updates[0].body!.replace('<userId>1</userId>', '<userId>2</userId>'), 2);
        }
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await expect(save).toBeVisible();
    existing = true;
    await save.click();
    await expect(page.getByText('Saved Missing JMS', { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toHaveCount(0);
    expect(summaries).toBe(1);
    expect(updates[0].body).toContain('<revision>2</revision>');
    expect(updates[0].body).toContain('<userId>1</userId>');

    await page.getByPlaceholder('Describe what this channel does…').fill('Another edit');
    await save.click();
    const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(updates).toHaveLength(1);
});

for (const debug of [false, true]) {
    test(`classic ${debug ? 'Debug Deploy' : 'Save and Deploy'} stops after a confirmed invalid import`, async ({ page }) => {
        const { channel, placeholder } = missingJmsDraft();
        const creates: ChannelWrite[] = [];
        const deploys: string[] = [];
        await setup(page, {
            'GET /channels/missing-jms': () => creates.length ? placeholder() : null,
            'POST /channels': (request: Request) => { creates.push(channelWrite(request)); return true; },
            'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(creates[0].body!, 1),
            'POST /channels/missing-jms/_deploy': (request: Request) => { deploys.push(request.url()); return ''; }
        });
        await importFile(page, fixtureXml('channel', channel), 'Import Channel');
        const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        if (debug) {
            await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
            await page.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
        } else {
            await deploy.click();
            await page.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
        }
        await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
        await expect(page.getByRole('dialog', { name: 'Debug Channel Deploy Options', exact: true })).toHaveCount(0);
        await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
        await expect(page).toHaveURL(/\/channels\/missing-jms\/edit/);
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
        await expect(page.getByText(/^(Deploying Missing JMS|Deployed Missing JMS in debug mode)$/)).toHaveCount(0);

        await deploy.click();
        await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
        expect(creates).toHaveLength(1);
        expect(deploys).toEqual([]);
    });
}

for (const action of ['Create Channel', 'Create & Deploy', 'Save on exit']) {
    test(`wizard warns when the engine saves an invalid import via ${action}`, async ({ page }) => {
        const { channel, jms, placeholder } = missingJmsDraft();
        const creates: ChannelWrite[] = [];
        const deploys: string[] = [];
        await setup(page, {
            'GET /channels/missing-jms': () => creates.length ? placeholder() : null,
            'POST /channels': (request: Request) => { creates.push(channelWrite(request)); return true; },
            'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(creates[0].body!, 1),
            'POST /channels/*/_deploy': (request: Request) => { deploys.push(request.url()); return ''; }
        });
        await importFile(page, fixtureXml('channel', channel), 'Import Channel');
        await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();
        await expect(page).toHaveURL(/\/channels\/new\/guided/);
        if (action === 'Save on exit') {
            await page.getByRole('button', { name: 'Channels', exact: true }).click();
            await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
        } else {
            const next = page.getByRole('button', { name: 'Next', exact: true });
            for (let step = 0; step < 6; step++) await next.click();
            await page.getByRole('button', { name: action, exact: true }).click();
        }
        const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
        await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
        await expect(warning).toContainText('export the original definition for recovery');
        await expect(page).toHaveURL(/\/channels$/);
        await expect(page.getByText('Channel “Missing JMS” created.', { exact: true })).toHaveCount(0);
        expect(creates).toHaveLength(1);
        expect(creates[0].body).toContain(jms.class);
        expect(deploys).toEqual([]);
    });
}

test('a repaired import with an unavailable readback does not reuse the previous invalid result', async ({ page }) => {
    const { channel, jms, placeholder } = missingJmsDraft();
    const creates: ChannelWrite[] = [];
    const updates: ChannelWrite[] = [];
    let failedReadbacks = 0;
    await setup(page, {
        'GET /channels/missing-jms': () => {
            if (!creates.length) return null;
            if (!updates.length) return placeholder();
            if (++failedReadbacks === 1) return { __status: 503 };
            return updates[0].body;
        },
        'POST /channels': (request: Request) => { creates.push(channelWrite(request)); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(creates[0].body!, 1),
        'PUT /channels/missing-jms': (request: Request) => { updates.push(channelWrite(request)); return true; }
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await save.click();
    await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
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
});

test('repairing an enabled import requires a fresh Enable choice before deployment', async ({ page }) => {
    const { channel, placeholder } = missingJmsDraft();
    channel.exportData = { metadata: { enabled: true } };
    let created: string | null = null;
    let deploys = 0;
    const updates: string[] = [];
    await setup(page, {
        'GET /channels/missing-jms': () => updates.at(-1) ?? (created ? placeholder() : null),
        'POST /channels': (request: Request) => { created = request.postData(); return true; },
        'POST /channels/_getSummary?ignoreNewChannels=true': () => invalidChannelSummary(created!, 1),
        'PUT /channels/missing-jms': (request: Request) => { updates.push(request.postData()!); return true; },
        'POST /channels/missing-jms/_deploy': () => { deploys++; return ''; },
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
    const saveAndDeploy = page.getByRole('button', { name: 'Save and Deploy', exact: true });
    const warning = page.getByRole('dialog', { name: 'Warning', exact: true });
    await expect(enabled).toBeChecked();
    await save.click();
    await expect(warning).toContainText('The engine saved "Missing JMS" as an invalid channel.');
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(enabled).not.toBeChecked();
    await expect(save).toHaveCount(0);

    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.locator('.dest-type-row > select').selectOption('Channel Writer');
    await page.getByRole('button', { name: 'Switch Type', exact: true }).click();
    await deploy.click();
    await saveAndDeploy.click();
    await expect(warning).toContainText('Enable and save the channel before deploying.');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatch(/<metadata>\s*<enabled>false<\/enabled>/);
    expect(deploys).toBe(0);

    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await enabled.check();
    await deploy.click();
    await saveAndDeploy.click();
    await expect.poll(() => deploys).toBe(1);
    expect(updates).toHaveLength(2);
    expect(updates[1]).toMatch(/<metadata>\s*<enabled>true<\/enabled>/);
});

for (const choice of ['Cancel', 'Save and Open']) {
    test(`legacy channel conversion requires explicit persistence consent (${choice})`, async ({ page }) => {
        const posted: ChannelWrite[] = [];
        const converted = { channel: { ...makeChannel('legacy-backup'), name: 'Legacy backup', revision: 1,
            exportData: { metadata: { enabled: false } } } };
        await setup(page, {
            'POST /channels': (request: any) => { posted.push(channelWrite(request)); return true; },
            'GET /channels/legacy-backup': () => posted.length ? converted : null
        });
        await importFile(page, legacyChannel, 'Import Channel');
        await page.getByRole('dialog', { name: 'Select an Option', exact: true })
            .getByRole('button', { name: 'Yes', exact: true }).click();
        const conversion = page.getByRole('dialog', { name: 'Convert Legacy Channel', exact: true });
        await expect(conversion).toContainText('Save "Legacy backup"');
        expect(posted).toHaveLength(0);
        await conversion.getByRole('button', { name: choice, exact: true }).click();
        if (choice === 'Cancel') {
            await expect(conversion).toHaveCount(0);
            await expect(page).toHaveURL(/\/channels$/);
            expect(posted).toHaveLength(0);
        } else {
            await expect(page).toHaveURL(/\/channels\/legacy-backup\/edit$/);
            await expect(page.getByRole('tab', { name: 'Summary', exact: true })).toBeVisible();
            await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
            expect(posted).toHaveLength(1);
            expect(posted[0].body).toContain('<channel version="3.4.2">');
            expect(posted[0].body).toContain('<enabled>false</enabled>');
            expect(posted[0].body).toContain('<steps/>');
            expect(posted[0].body).not.toContain('<exportData');
        }
    });
}

test('a legacy SMB backup keeps the Swing migration defaults when opened and saved', async ({ page }) => {
    const fileConnector = (name: string) => ({
        transportName: name,
        properties: {
            ...CASES.find(connector => connector.name === name)!.properties(),
            '@version': '3.8.0', scheme: 'SMB', host: 'fileserver/share',
            anonymous: false, username: 'file-user', password: 'test-only'
        }
    });
    const channel = makeChannel('legacy-smb', { source: fileConnector('File Reader'), destination: fileConnector('File Writer') });
    channel['@version'] = '3.8.0';
    const posted: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/legacy-smb': () => posted[0]?.body ?? null,
        'POST /channels': (request: any) => { posted.push(channelWrite(request)); return true; }
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(page.locator('[data-fkey="schemeProperties.smbMinVersion"]')).toHaveValue('SMB1');
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('cell', { name: 'Destination 1', exact: true }).click();
    await expect(page.locator('[data-fkey="schemeProperties.smbMinVersion"]')).toHaveValue('SMB1');
    expect(posted).toHaveLength(0);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => posted).toHaveLength(1);
    expect(posted[0].body?.match(/<smbMinVersion>SMB1<\/smbMinVersion>/g)).toHaveLength(2);
    expect(posted[0].body?.match(/<smbMaxVersion>SMB311<\/smbMaxVersion>/g)).toHaveLength(2);
});

test('a 3.6 draft saves disabled and newly added steps after the Swing migration', async ({ page }) => {
    const channel = makeChannel('legacy-step');
    channel['@version'] = '3.6.0';
    const stepType = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    const ruleType = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
    channel.sourceConnector.transformer.elements = {
        [stepType]: { name: 'Archived step', sequenceNumber: '0', script: 'var restored = true;' }
    };
    channel.sourceConnector.filter.elements = {
        [ruleType]: { '@version': '3.6.0', name: 'Archived rule', sequenceNumber: '0', script: 'return true;', operator: 'NONE' }
    };
    const posted: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/legacy-step': () => posted[0]?.body ?? null,
        'POST /channels': (request: Request) => { posted.push(channelWrite(request)); return true; }
    });
    await importFile(page, fixtureXml('channel', channel), 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option', exact: true })
        .getByRole('button', { name: 'Yes', exact: true }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Transformer (1)', exact: true }).click();
    const archived = page.locator('tr[data-path="0"] input[type=checkbox]');
    await expect(archived).toBeChecked();
    await archived.uncheck();
    await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
    const addedType = page.locator('tr[data-path="1"] select');
    await expect(addedType).toHaveValue('com.mirth.connect.plugins.mapper.MapperStep');
    await addedType.selectOption(stepType);
    await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
    expect(posted).toHaveLength(0);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => posted).toHaveLength(1);
    const elements = await page.evaluate(({ xml, stepType, ruleType }) => {
        const doc = new DOMParser().parseFromString(xml ?? '', 'application/xml');
        const read = (type: string) => Array.from(doc.getElementsByTagName(type), item => ({
            version: item.getAttribute('version'),
            enabled: Array.from(item.querySelectorAll(':scope > enabled'), field => field.textContent)
        }));
        return { steps: read(stepType), rules: read(ruleType) };
    }, { xml: posted[0].body, stepType, ruleType });
    expect(elements.steps).toEqual([
        { version: '3.7.0', enabled: ['false'] },
        { version: '3.7.0', enabled: ['true'] }
    ]);
    expect(elements.rules).toEqual([{ version: '3.7.0', enabled: ['true'] }]);
    expect(posted[0].body).toContain('<channel version="3.6.0">');
});

test('Import Channel rejects an engine XML channel list without writing channels', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', request => {
        if (request.method() === 'PUT' || request.method() === 'POST') writes.push(new URL(request.url()).pathname);
    });
    await setup(page);
    writes.length = 0;
    await importFile(page, `<list>${channelXml('first', 'First Channel')}${channelXml('second', 'Second Channel')}</list>`, 'Import Channel');
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Not a valid channel XML file');
    expect(writes).toEqual([]);
    await expect(page).toHaveURL(/\/channels$/);
});

test('group import remaps same-ID different-name groups and preserves unrelated groups', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Imported Group'));
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(writes[0].override).toBe('false');
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.id === 'g-1').name).toBe('Demo Group');
    expect(groups.find((group: Model) => group.name === 'Imported Group').id).not.toBe('g-1');
});

test('named-group overwrite is explicit and replaces its membership without deleting unrelated groups', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Demo Group'));
    const dialog = page.getByRole('dialog', { name: 'Import Group' });
    await expect(dialog).toContainText('overwrite the existing group');
    expect(writes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    expect(writes[0].parts.channelGroups.set.channelGroup).toEqual([expect.objectContaining({ id: 'g-1', revision: 7, channels: { channel: [{ id: 'c-stopped' }] } })]);
});

test('named-group create-new keeps the existing group', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Demo Group'));
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'No', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Group' });
    await dialog.getByRole('textbox').fill('Imported Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.name === 'Demo Group').id).toBe('g-1');
    expect(groups.find((group: Model) => group.name === 'Imported Copy').id).not.toBe('g-1');
});

test('group changes made while the conflict dialog is open are not overwritten', async ({ page }) => {
    let groups = existingGroups();
    const writes = await setup(page, { 'GET /channelgroups': () => ({ list: { channelGroup: groups } }) });
    await importFile(page, groupXml('g-1', 'Demo Group'));
    const dialog = page.getByRole('dialog', { name: 'Import Group' });
    await expect(dialog).toBeVisible();
    groups = [{ ...groups[0], revision: 8 }];
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('Channel groups changed during import');
    expect(writes).toHaveLength(0);
});

test('shared group library exports contain each template only once', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary) + channelXml('second', 'Second', importedLibrary)));
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate).toEqual([{ '@version': '4.6.0', id: 'tpl' }]);
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toHaveLength(1);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['first', 'second']);
});

test('channel import converts a bundled legacy library before saving its template', async ({ page }) => {
    const writes = await setup(page);
    const legacyLibrary = readFileSync(new URL('./fixtures/code-template-library-3.4.2.xml', import.meta.url), 'utf8')
        .replace(/<\/?list>/g, '');
    await importFile(page, channelXml('test-channel', 'Test Channel', legacyLibrary), 'Import Channel');
    await page.getByRole('dialog', { name: 'Import Channel' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page).toHaveURL(/\/channels\/test-channel\/edit/);
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
        id: '10000000-0000-4000-8000-000000000002',
        properties: expect.objectContaining({ type: 'FUNCTION', code: 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}' })
    })]);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['test-channel']);
});

test('pre-3.5 group import restores shared libraries and deployment dependencies', async ({ page }) => {
    const legacyLibrary = readFileSync(new URL('./fixtures/code-template-library-3.4.2.xml', import.meta.url), 'utf8')
        .replace(/<\/?list>/g, '');
    const dependent = legacyChannel.replace('</channel>', `
        <codeTemplateLibraries>${legacyLibrary}</codeTemplateLibraries>
        <dependencyIds><string>legacy-peer</string></dependencyIds>
        <dependentIds><string>c-started</string></dependentIds>
    </channel>`);
    const peer = legacyChannel.replace('legacy-backup', 'legacy-peer').replace('Legacy backup', 'Legacy peer')
        .replace('</channel>', `
            <codeTemplateLibraries>
                <codeTemplateLibrary reference="../../../channel/codeTemplateLibraries/codeTemplateLibrary"/>
            </codeTemplateLibraries>
            <dependentIds><string>legacy-backup</string></dependentIds>
        </channel>`);
    const channels: ChannelWrite[] = [];
    let dependencies: Model[] = [];
    let dependencyWrites = 0;
    const writes = await setup(page, {
        'GET /server/channelDependencies': () => ({ set: { channelDependency: dependencies } }),
        'PUT /server/channelDependencies': (request: Request) => {
            dependencyWrites++;
            dependencies = request.postDataJSON().set.channelDependency;
            return '';
        },
        'PUT /channels/*': (request: Request) => { channels.push(channelWrite(request)); return true; }
    });
    const xml = groupXml('legacy-group', 'Legacy group', dependent + peer).replace('4.6.0', '3.4.2');
    await importFile(page, xml);
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    const bundlePrompt = page.getByRole('dialog', { name: 'Import Group', exact: true });
    await expect(bundlePrompt).toContainText('has code template library included');
    expect(channels).toHaveLength(0);
    await bundlePrompt.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();

    expect(writes.map(write => write.path)).toEqual(['/api/codeTemplateLibraries/_bulkUpdate', '/api/channelgroups/_bulkUpdate']);
    expect(writes[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['legacy-backup', 'legacy-peer']);
    expect(writes[0].parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
        id: '10000000-0000-4000-8000-000000000002',
        properties: expect.objectContaining({ type: 'FUNCTION', code: 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}' })
    })]);
    expect(dependencies).toEqual([
        { dependentId: 'c-started', dependencyId: 'legacy-backup' },
        { dependentId: 'legacy-backup', dependencyId: 'legacy-peer' }
    ]);
    expect(dependencyWrites).toBe(1);
    expect(channels).toHaveLength(2);
    for (const { body } of channels) {
        expect(body).toContain('<channel version="3.4.2">');
        expect(body).not.toMatch(/<(?:codeTemplateLibraries|dependentIds|dependencyIds)\b/);
    }
    const groups = writes[1].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'legacy-group').channels.channel).toEqual([
        { id: 'legacy-backup' }, { id: 'legacy-peer' }
    ]);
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

test('discarding a single imported channel leaves it absent from the engine', async ({ page }) => {
    const writes: string[] = [];
    await setup(page, {
        'POST /channels': () => { writes.push('create'); return true; },
        'PUT /channels/*': () => { writes.push('update'); return true; }
    });
    await importFile(page, fixtureXml('channel', makeChannel('discarded')), 'Import Channel');
    await expect(page).toHaveURL(/\/channels\/discarded\/edit/);
    await page.getByRole('button', { name: 'Back to Channels', exact: true }).click();
    await page.getByRole('dialog', { name: 'Unsaved Changes' }).getByRole('button', { name: "Don't Save", exact: true }).click();
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    expect(writes).toEqual([]);
});

test('leaving Channels during import inventory skips dependency writes and the draft', async ({ page }) => {
    let signalInventoryStarted!: () => void;
    let releaseInventory!: () => void;
    const inventoryStarted = new Promise<void>(resolve => { signalInventoryStarted = resolve; });
    const inventoryReleased = new Promise<void>(resolve => { releaseInventory = resolve; });
    let delayInventory = false;
    let dependencyReads = 0;
    const writes = await setup(page, {
        'GET /channels': async () => {
            if (delayInventory) {
                delayInventory = false;
                signalInventoryStarted();
                await inventoryReleased;
            }
            return DEFAULT_FIXTURES['GET /channels'];
        },
        'GET /server/channelDependencies': () => {
            dependencyReads++;
            return { set: {} };
        }
    });
    const backup = makeChannel('abandoned');
    backup.exportData = { dependentIds: { string: 'c-started' }, codeTemplateLibraries: { codeTemplateLibrary: library('bundled') } };
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ importLibrariesWithChannels: 'yes' }));
    delayInventory = true;
    await importFile(page, fixtureXml('channel', backup), 'Import Channel');
    await inventoryStarted;
    try {
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Import Channel', exact: true })).toHaveCount(0);
        const inventoryResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels');
        releaseInventory();
        await (await inventoryResponse).finished();

        await page.getByRole('button', { name: 'Channels', exact: true }).click();
        await importFile(page, fixtureXml('channel', makeChannel('next-import')), 'Import Channel');
        await expect(page).toHaveURL(/\/channels\/next-import\/edit/);
        expect(writes).toEqual([]);
        expect(dependencyReads).toBe(0);
    } finally { releaseInventory(); }
});

test('bundled library overwrite asks separately before replacing existing template code', async ({ page }) => {
    const writes = await setup(page, { 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [library('lib', [template('tpl'), template('keep')]), library('untouched')] } } });
    await importFile(page, channelXml('new-channel', 'New Channel', importedLibrary), 'Import Channel');
    await page.getByRole('dialog', { name: 'Import Channel' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Library Conflict' }).getByRole('button', { name: 'Overwrite', exact: true }).click();
    expect(writes).toHaveLength(0);
    await page.getByRole('dialog', { name: 'Import Code Template Conflict' }).getByRole('button', { name: 'Overwrite', exact: true }).click();
    await expect(page).toHaveURL(/\/channels\/new-channel\/edit/);
    const bulk = writes[0];
    expect(bulk.parts.libraries.list.codeTemplateLibrary).toHaveLength(2);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate.map((item: Model) => item.id)).toEqual(['tpl', 'keep']);
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate[0]).toMatchObject({ id: 'tpl', revision: 3, properties: { code: 'imported code' } });
    expect(bulk.parts.removedLibraryIds.set.string).toEqual([]);
});

for (const result of [
    { librariesSuccess: false, overrideNeeded: true },
    { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: { entry: { codeTemplateUpdateResult: { success: false, cause: { detailMessage: 'template rejected' } } } } }
]) test(`bundled libraries abort following writes on ${result.overrideNeeded ? 'concurrent edits' : 'partial template failure'}`, async ({ page }) => {
    let bulkWrites = 0, channelWrites = 0;
    await setup(page, {
        'POST /codeTemplateLibraries/_bulkUpdate': () => { bulkWrites++; return { codeTemplateLibrarySaveResult: result }; },
        'PUT /channels/*': () => { channelWrites++; return true; }
    });
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary)));
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText(result.overrideNeeded ? 'changed during import' : 'template rejected');
    expect(bulkWrites).toBe(1);
    expect(channelWrites).toBe(0);
});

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

test('an unreadable group baseline prevents library and channel writes', async ({ page }) => {
    let failRead = false, channelWrites = 0;
    const writes = await setup(page, {
        'GET /channelgroups': () => failRead ? { __status: 500, body: 'group read rejected' } : { list: { channelGroup: existingGroups() } },
        'PUT /channels/*': () => { channelWrites++; return true; }
    });
    failRead = true;
    await importFile(page, groupXml('new', 'Imported Group', channelXml('new-channel', 'New Channel', importedLibrary)));
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('group read rejected');
    expect(writes).toHaveLength(0);
    expect(channelWrites).toBe(0);
});

for (const scope of ['Channel', 'Group'] as const) for (const [catalogStatus, behavior] of [
    [200, 'remaps resource assignments when the catalog is available'],
    [403, 'keeps resource assignments when the catalog is forbidden'],
    [503, 'keeps resource assignments when the catalog is unavailable'],
    [401, 'stops when the session expires during the catalog read']
] as const) {
    test(`${scope} import ${behavior}`, async ({ page }) => {
        let resourceReads = 0;
        let releaseCatalog!: () => void;
        const catalogReleased = new Promise<void>(resolve => { releaseCatalog = resolve; });
        let dependencyWrites = 0;
        let dependencies: { dependentId: string; dependencyId: string }[] = [];
        const channelBodies: string[] = [];
        const saveChannel = (request: Request) => {
            channelBodies.push(request.postData() || '');
            return true;
        };
        const writes = await setup(page, {
            'GET /server/resources': async () => {
                resourceReads++;
                await catalogReleased;
                return catalogStatus !== 200 ? { __status: catalogStatus } : { list: { directoryResourceProperties: {
                    id: 'target-resource', name: 'Shared Resource'
                } } };
            },
            'GET /server/channelDependencies': () => ({ set: { channelDependency: dependencies } }),
            'PUT /server/channelDependencies': (request: Request) => {
                dependencyWrites++;
                dependencies = request.postDataJSON().set.channelDependency;
                return '';
            },
            'POST /channels': saveChannel,
            'PUT /channels/*': saveChannel
        });
        const channel = makeChannel('resource-import');
        channel.properties.resourceIds = { '@class': 'linked-hash-map', entry: { string: ['source-resource', 'Shared Resource'] } };
        channel.exportData = {
            codeTemplateLibraries: { codeTemplateLibrary: library('lib', [template('tpl')]) },
            dependencyIds: { string: 'c-started' }
        };
        const channelBackup = fixtureXml('channel', channel);
        const groupMember = fixtureXml('channel', { ...channel, id: 'resource-second', name: 'Second Resource Channel', exportData: null });
        const backup = scope === 'Channel' ? channelBackup : groupXml('resource-group', 'Resource Group', channelBackup + groupMember);

        await importFile(page, backup, `Import ${scope}`);
        try {
            await expect.poll(() => resourceReads).toBe(1);
            await expect(page).toHaveURL(/\/channels$/);
            expect(writes).toHaveLength(0);
            expect(dependencyWrites).toBe(0);
            expect(channelBodies).toHaveLength(0);
        } finally { releaseCatalog(); }
        if (catalogStatus === 401) {
            await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            expect(writes).toHaveLength(0);
            expect(dependencyWrites).toBe(0);
            expect(channelBodies).toHaveLength(0);
            return;
        }
        const notice = page.getByRole('dialog', { name: 'Error Loading Resources', exact: true });
        if (catalogStatus === 503) {
            await expect(notice).toContainText('The import will keep the resource assignments from the backup.');
            await expect(notice).toContainText('HTTP 503.');
            expect(writes).toHaveLength(0);
            expect(dependencyWrites).toBe(0);
            expect(channelBodies).toHaveLength(0);
            await notice.getByRole('button', { name: 'OK', exact: true }).click();
        }
        const libraryPrompt = page.getByRole('dialog', { name: `Import ${scope}`, exact: true });
        await expect(libraryPrompt).toBeVisible();
        await expect(notice).toHaveCount(0);
        await libraryPrompt.getByRole('button', { name: 'Yes', exact: true }).click();
        if (scope === 'Channel') {
            await expect(page).toHaveURL(/\/channels\/resource-import\/edit/);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect(page.getByText(`Saved ${channel.name}`, { exact: true })).toBeVisible();
        } else {
            await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
        }
        expect(resourceReads).toBe(1);
        expect(dependencyWrites).toBe(1);
        expect(writes.map(write => write.path)).toEqual(scope === 'Channel'
            ? ['/api/codeTemplateLibraries/_bulkUpdate']
            : ['/api/codeTemplateLibraries/_bulkUpdate', '/api/channelgroups/_bulkUpdate']);
        expect(channelBodies).toHaveLength(scope === 'Channel' ? 1 : 2);
        const expectedId = catalogStatus === 200 ? 'target-resource' : 'source-resource';
        for (const body of channelBodies) {
            expect(body).toContain(`<string>${expectedId}</string><string>Shared Resource</string>`);
        }
    });
}

test('cancelling a group rename keeps completed channels and sends no group write', async ({ page }) => {
    let channelWrites = 0;
    const writes = await setup(page, { 'PUT /channels/*': () => { channelWrites++; return true; } });
    await importFile(page, groupXml('g-1', 'Demo Group', channelXml('new-channel', 'New Channel')));
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'No', exact: true }).click();
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText('Group import cancelled. 1 channel(s) already imported have been kept.', { exact: true })).toBeVisible();
    expect(channelWrites).toBe(1);
    expect(writes).toHaveLength(0);
});


test('group libraries bind to the final copied channel ID instead of a colliding server channel', async ({ page }) => {
    let created = '';
    const writes = await setup(page, { 'PUT /channels/*': (request: any) => { created = request.postData(); return true; } });
    const bundled = importedLibrary.replace('<enabledChannelIds/>', '<enabledChannelIds><string>c-started</string></enabledChannelIds>');
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('c-started', 'Different Channel', bundled)));
    await page.getByRole('dialog', { name: 'Import Group' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 1 group(s) from parity.xml', { exact: true })).toBeVisible();
    const finalId = created.match(/<id>([^<]+)<\/id>/)?.[1];
    expect(finalId).toBeTruthy();
    expect(finalId).not.toBe('c-started');
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual([finalId]);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: finalId }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels.channel).toEqual([{ id: 'c-started' }]);
});


for (const stage of ['warning', 'overwrite', 'rename']) test(`channel import closes without another dialog when the session expires during ${stage}`, async ({ page }) => {
    let channelWrites = 0;
    await setup(page, {
        'GET /session-expiry-probe': { __status: 401 },
        'PUT /channels/*': () => { channelWrites++; return true; }
    });
    await importFile(page, channelXml('c-started', 'Demo Started'), 'Import Channel');
    await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toBeVisible();
    if (stage !== 'warning') {
        await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Import Channel', exact: true })).toBeVisible();
        if (stage === 'rename') await page.getByRole('dialog', { name: 'Import Channel', exact: true }).getByRole('button', { name: 'No', exact: true }).click();
    }
    await page.evaluate(async () => {
        const api = await import(String('/core/api.js'));
        await api.get('/session-expiry-probe').catch(() => {});
    });
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(channelWrites).toBe(0);
});


for (const format of ['xml', 'json'] as const) {
    for (const clock of ['2001-01-01T00:00:00Z', '2040-01-01T00:00:00Z']) {
        test(`${format} overwrite import omits startEdit with browser clock ${clock.slice(0, 4)}`, async ({ page }) => {
            const calls: ChannelWrite[] = [];
            let latestReads = 0;
            await page.clock.setFixedTime(new Date(clock));
            await setup(page, {
                'GET /channels/c-started': () => { latestReads++; return latestChannel(2); },
                'PUT /channels/c-started': (request: any) => { calls.push(channelWrite(request)); return true; }
            });
            await importFile(page, importChannelContent(format), 'Import Channel');
            await acceptChannelOverwrite(page);
            await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toBeVisible();
            expect(calls).toEqual([{ override: 'false', startEdit: null, body: expect.any(String) }]);
            expect(latestReads).toBe(0);
        });
    }

    test(`${format} import retries a conflict saved by the current user without prompting`, async ({ page }) => {
        const calls: ChannelWrite[] = [], events: string[] = [];
        await setup(page, {
            'GET /channels/c-started': () => { events.push('read'); return latestChannel('1'); },
            'PUT /channels/c-started': (request: any) => {
                const call = channelWrite(request);
                calls.push(call); events.push(`write:${call.override}`);
                return calls.length > 1;
            }
        });
        await importFile(page, importChannelContent(format), 'Import Channel');
        await acceptChannelOverwrite(page);
        await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toBeVisible();
        expect(events).toEqual(['write:false', 'read', 'write:true']);
        expect(calls).toEqual([
            { override: 'false', startEdit: null, body: expect.any(String) },
            { override: 'true', startEdit: null, body: calls[0].body }
        ]);
        await expect(page.getByRole('dialog', { name: 'Channel Modified', exact: true })).toHaveCount(0);
    });

    for (const saver of ['another user', 'unknown user'] as const) {
        for (const choice of ['Overwrite', 'Cancel'] as const) {
            test(`${format} import lets the user ${choice.toLowerCase()} a conflict saved by ${saver}`, async ({ page }) => {
                const calls: ChannelWrite[] = [];
                let latestReads = 0;
                await setup(page, {
                    'GET /channels/c-started': () => { latestReads++; return latestChannel(saver === 'another user' ? 2 : undefined); },
                    'PUT /channels/c-started': (request: any) => { calls.push(channelWrite(request)); return calls.length > 1; }
                });
                await importFile(page, importChannelContent(format), 'Import Channel');
                await acceptChannelOverwrite(page);
                const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
                await expect(conflict).toContainText('The saved channel "Demo Started" has changed, or its edit timestamp could not be verified. Overwrite it with your changes?');
                expect(calls).toHaveLength(1);
                expect(latestReads).toBe(1);
                await conflict.getByRole('button', { name: choice, exact: true }).click();
                if (choice === 'Overwrite') {
                    await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toBeVisible();
                    expect(calls).toEqual([
                        { override: 'false', startEdit: null, body: expect.any(String) },
                        { override: 'true', startEdit: null, body: calls[0].body }
                    ]);
                } else {
                    await expect(conflict).toHaveCount(0);
                    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toHaveCount(0);
                    await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toHaveCount(0);
                    expect(calls).toHaveLength(1);
                    // Cancellation releases the import action and a fresh attempt
                    // starts guarded, rather than retaining an override decision.
                    await importFile(page, importChannelContent(format), 'Import Channel');
                    await acceptChannelOverwrite(page);
                    await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toBeVisible();
                    expect(calls).toHaveLength(2);
                    expect(calls[1].override).toBe('false');
                }
            });
        }
    }

    test(`${format} imported draft asks before saving over an intervening creation`, async ({ page }) => {
        const calls: ChannelWrite[] = [];
        let latestReads = 0;
        await setup(page, {
            'GET /channels/new-channel': () => { latestReads++; return { channel: { ...latestChannel(2).channel, id: 'new-channel' } }; },
            'PUT /channels/new-channel': (request: any) => { calls.push(channelWrite(request)); return true; }
        });
        const channel = { ...makeChannel('new-channel'), name: 'New Channel' };
        await importFile(page, format === 'xml' ? fixtureXml('channel', channel) : JSON.stringify({ channel }), 'Import Channel');
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        await expect(save).toBeVisible();
        expect(latestReads).toBe(0);
        expect(calls).toHaveLength(0);
        await save.click();
        const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
        await conflict.getByRole('button', { name: 'Cancel', exact: true }).click();
        expect(calls).toHaveLength(0);
        await save.click();
        await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
        await expect(page.getByText('Saved New Channel', { exact: true })).toBeVisible();
        expect(calls).toHaveLength(1);
        expect(calls[0].override).toBe('false');
        expect(calls[0].body).toContain('New Channel');
    });

    test(`${format} conflict lookup and library bindings use the resolved overwrite ID`, async ({ page }) => {
        const sourceId = 'exported-channel', calls: (ChannelWrite & { id: string })[] = [];
        let latestReads = 0, sourceReads = 0;
        const writes = await setup(page, {
            'GET /channels/c-started': () => { latestReads++; return latestChannel(2); },
            'GET /channels/exported-channel': () => { sourceReads++; return { channel: { ...latestChannel(1).channel, id: sourceId } }; },
            'PUT /channels/*': (request: any) => {
                calls.push({ ...channelWrite(request), id: new URL(request.url()).pathname.split('/').at(-1)! });
                return calls.length > 1;
            }
        });
        const content = format === 'xml'
            ? channelXml(sourceId, 'Demo Started', importedLibrary.replace('<enabledChannelIds/>', `<enabledChannelIds><string>${sourceId}</string></enabledChannelIds>`))
            : JSON.stringify({ channel: { '@version': '4.6.0', id: sourceId, name: 'Demo Started', revision: 1,
                exportData: { codeTemplateLibraries: { codeTemplateLibrary: [{ ...library('lib', [template('tpl')]), enabledChannelIds: { string: [sourceId] } }] } } } });
        await importFile(page, content, 'Import Channel');
        await acceptChannelOverwrite(page);
        await page.getByRole('dialog', { name: 'Import Channel', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
        const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
        await expect(conflict).toBeVisible();
        expect(latestReads).toBe(1);
        expect(sourceReads).toBe(0);
        expect(calls).toHaveLength(1);
        await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
        await expect(page.getByText(`Imported parity.${format}`, { exact: true })).toBeVisible();
        expect(calls).toEqual([
            { id: 'c-started', override: 'false', startEdit: null, body: expect.any(String) },
            { id: 'c-started', override: 'true', startEdit: null, body: calls[0].body }
        ]);
        expect(calls[0].body).not.toContain(sourceId);
        expect(calls[0].body).not.toContain('codeTemplateLibraries');
        const libraries = writes.filter(write => write.path.includes('codeTemplateLibraries'));
        expect(libraries).toHaveLength(1);
        expect(libraries[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['c-started']);
    });
}

for (const failure of ['lookup error', 'missing channel', 'wrong channel ID', 'retry rejected', 'retry error'] as const) {
    test(`channel overwrite import stops safely on ${failure}`, async ({ page }) => {
        const calls: ChannelWrite[] = [];
        let latestReads = 0;
        await setup(page, {
            'GET /channels/c-started': () => {
                latestReads++;
                if (failure === 'lookup error') return { __status: 500, body: 'latest channel lookup failed' };
                if (failure === 'missing channel') return { channel: null };
                if (failure === 'wrong channel ID') return { channel: { ...latestChannel(1).channel, id: 'another-channel' } };
                return latestChannel(1);
            },
            'PUT /channels/c-started': (request: any) => {
                calls.push(channelWrite(request));
                return calls.length > 1 && failure === 'retry error' ? { __status: 500, body: 'forced overwrite failed' } : false;
            }
        });
        await importFile(page, channelXml('c-started', 'Demo Started'), 'Import Channel');
        await acceptChannelOverwrite(page);
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toBeVisible();
        if (failure === 'lookup error') await expect(error).toContainText('latest channel lookup failed');
        if (failure === 'retry error') await expect(error).toContainText('forced overwrite failed');
        if (failure === 'retry rejected') await expect(error).toContainText('engine did not confirm the channel save');
        expect(latestReads).toBe(1);
        expect(calls.map(call => call.override)).toEqual(failure.startsWith('retry') ? ['false', 'true'] : ['false']);
        expect(calls.every(call => call.startEdit === null)).toBe(true);
        await expect(page.getByText('Imported parity.xml', { exact: true })).toHaveCount(0);
    });
}

test('group import keeps completed libraries once and skips a declined channel conflict', async ({ page }) => {
    const calls: { id: string; override: string | null; startEdit: string | null }[] = [];
    const writes = await setup(page, {
        'GET /channels/c-started': latestChannel(2),
        'PUT /channels/*': (request: any) => {
            const id = new URL(request.url()).pathname.split('/').at(-1)!;
            const { override, startEdit } = channelWrite(request);
            calls.push({ id, override, startEdit });
            return id !== 'c-started';
        }
    });
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('c-started', 'Demo Started', importedLibrary) + channelXml('good', 'Good')));
    await acceptChannelOverwrite(page);
    await page.getByRole('dialog', { name: 'Import Group', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
    await expect(conflict).toBeVisible();
    expect(writes.filter(write => write.path.includes('codeTemplateLibraries'))).toHaveLength(1);
    expect(writes.filter(write => write.path.includes('channelgroups'))).toHaveLength(0);
    await conflict.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Warning', exact: true })).toContainText('Imported 1 group(s) from parity.xml; 1 channel(s) were skipped or failed.');
    expect(calls).toEqual([
        { id: 'c-started', override: 'false', startEdit: null },
        { id: 'good', override: 'false', startEdit: null }
    ]);
    const libraries = writes.filter(write => write.path.includes('codeTemplateLibraries'));
    expect(libraries).toHaveLength(1);
    expect(libraries[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['c-started']);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: 'good' }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels.channel).toEqual([{ id: 'c-started' }]);
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toHaveCount(0);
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

for (const stage of ['lookup', 'prompt', 'retry'] as const) {
    test(`group channel conflict stops further writes when the session expires during ${stage}`, async ({ page }) => {
        const calls: ChannelWrite[] = [];
        const writes = await setup(page, {
            'GET /session-expiry-probe': { __status: 401 },
            'GET /channels/c-started': stage === 'lookup' ? { __status: 401 } : latestChannel(stage === 'prompt' ? 2 : 1),
            'PUT /channels/*': (request: any) => {
                calls.push(channelWrite(request));
                return calls.length > 1 ? { __status: 401 } : false;
            }
        });
        await importFile(page, groupXml('new-group', 'Imported Group', channelXml('c-started', 'Demo Started') + channelXml('good', 'Good')));
        await acceptChannelOverwrite(page);
        if (stage === 'prompt') {
            await expect(page.getByRole('dialog', { name: 'Channel Modified', exact: true })).toBeVisible();
            await page.evaluate(async () => {
                const api = await import(String('/core/api.js'));
                await api.get('/session-expiry-probe').catch(() => {});
            });
        }
        await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(calls.map(call => call.override)).toEqual(stage === 'retry' ? ['false', 'true'] : ['false']);
        expect(writes).toHaveLength(0);
    });
}

test('a group reference preceding its channel definition does not suppress the import', async ({ page }) => {
    let channelWrites = 0;
    const writes = await setup(page, { 'PUT /channels/later-channel': () => { channelWrites++; return true; } });
    await importFile(page, `<list>${groupXml('first-group', 'First Group', '<channel><id>later-channel</id></channel>')}${groupXml('second-group', 'Second Group', channelXml('later-channel', 'Later Channel'))}</list>`);
    // A collection wrapper has no serialized object version; accept the normal
    // Swing migration confirmation before exercising membership ordering.
    await page.getByRole('dialog', { name: 'Select an Option', exact: true })
        .getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Imported 2 group(s) from parity.xml', { exact: true })).toBeVisible();
    expect(channelWrites).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'second-group').channels.channel).toEqual([{ id: 'later-channel' }]);
    expect(groups.find((group: Model) => group.id === 'first-group').channels).toBeNull();
});
