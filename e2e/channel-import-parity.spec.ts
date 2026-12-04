import { reviewBundledLibraries } from './bundled-library-review.js';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { newChannel } from '../web-administrator/client/core/oie.js';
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
                    return [key, typeof value !== 'string' && value.type === 'application/xml' ? text : JSON.parse(text)];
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
    await page.goto('/channels');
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
    const channel = { ...newChannel(name, '4.6.0'), id, revision: 1 };
    return format === 'xml' ? fixtureXml('channel', channel) : JSON.stringify({ channel });
}
const latestChannel = (userId?: number | string) => ({ channel: { id: 'c-started', name: 'Demo Started', revision: 8,
    exportData: { metadata: { userId, lastModified: { time: 1_900_000_000_000, timezone: 'UTC' } } } } });
async function acceptChannelOverwrite(page: Page) {
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
}

test('group import remaps same-ID different-name groups and preserves unrelated groups', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Imported Group'));
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(writes[0].override).toBe('false');
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.id === 'g-1').name).toBe('Demo Group');
    expect(groups.find((group: Model) => group.name === 'Imported Group').id).not.toBe('g-1');
});

test('named-group overwrite is explicit and replaces its membership without deleting unrelated groups', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Demo Group'));
    const dialog = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(dialog).toContainText('overwrite the existing group');
    expect(writes).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    expect(writes[0].parts.channelGroups.set.channelGroup).toEqual([expect.objectContaining({ id: 'g-1', revision: 7, channels: { channel: [{ id: 'c-stopped' }] } })]);
});

test('named-group create-new keeps the existing group', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('g-1', 'Demo Group'));
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'No', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Input' });
    await dialog.getByRole('textbox').fill('Imported Copy');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups).toHaveLength(2);
    expect(groups.find((group: Model) => group.name === 'Demo Group').id).toBe('g-1');
    expect(groups.find((group: Model) => group.name === 'Imported Copy').id).not.toBe('g-1');
});

test('channel import stops at the Swing authorization error when the other saver cannot be looked up', async ({ page }) => {
    const writes: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/c-started': latestChannel(2),
        'GET /users/2': { __status: 403, body: 'Forbidden' },
        'PUT /channels/c-started': (request: any) => { writes.push(channelWrite(request)); return false; }
    });
    await importFile(page, channelXml('c-started', 'Demo Started'), 'Import Channel');
    await acceptChannelOverwrite(page);
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('You are not authorized to perform this action.');
    await expect(error).toContainText('Forbidden');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(writes.map(write => write.override)).toEqual(['false']);
});

test('group changes made while the conflict dialog is open are not overwritten', async ({ page }) => {
    let groups = existingGroups();
    const writes = await setup(page, { 'GET /channelgroups': () => ({ list: { channelGroup: groups } }) });
    await importFile(page, groupXml('g-1', 'Demo Group'));
    const dialog = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(dialog).toBeVisible();
    groups = [{ ...groups[0], revision: 8 }];
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(dialog).toContainText('One or more channel groups have been modified since you last refreshed.');
    await dialog.getByRole('button', { name: 'No' }).click();
    expect(writes).toHaveLength(0);
});

test('shared group library exports contain each template only once', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary) + channelXml('second', 'Second', importedLibrary)));
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].codeTemplates.codeTemplate).toEqual([{ '@version': '4.6.0', id: 'tpl' }]);
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toHaveLength(1);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['first', 'second']);
});

test('a 3.4 channel migrates its top-level bundled library and dependencies before opening a draft with its original metadata', async ({ page }) => {
    let edges: Model[] = [];
    let channelWrites = 0;
    const writes = await setup(page, {
        'GET /server/channelDependencies': () => ({ set: { channelDependency: edges } }),
        'PUT /server/channelDependencies': (request: any) => { edges = request.postDataJSON().set.channelDependency; return true; },
        'POST /channels': () => { channelWrites++; return true; }
    });
    const legacyLibrary = readFileSync(new URL('./fixtures/code-template-library-3.4.2.xml', import.meta.url), 'utf8')
        .replace(/<\/?list>/g, '');
    const old = `<channel version="3.4.2"><id>test-channel</id><name>Test Channel</name><revision>1</revision>
        <enabled>false</enabled><lastModified><time>123</time><timezone>UTC</timezone></lastModified>
        <sourceConnector version="3.4.2"><name>sourceConnector</name></sourceConnector>
        <properties version="3.4.2"><pruneMetaDataDays>14</pruneMetaDataDays><pruneContentDays>7</pruneContentDays>
        <archiveEnabled>true</archiveEnabled><tags><string>Old &amp; Tag</string></tags></properties>
        <dependencyIds><string>c-started</string></dependencyIds><codeTemplateLibraries>${legacyLibrary}</codeTemplateLibraries></channel>`;
    await importFile(page, old, 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect(page).toHaveURL(/\/edit\?new=1/);
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.override).toBe('false');
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toEqual([expect.objectContaining({
        id: '10000000-0000-4000-8000-000000000002',
        properties: expect.objectContaining({ type: 'FUNCTION', code: 'function testFunction() {\n    return 1 < 2 && 2 > 1;\n}' })
    })]);
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual(['test-channel']);
    expect(edges).toEqual([{ dependentId: 'test-channel', dependencyId: 'c-started' }]);
    expect(channelWrites).toBe(0);
    const draft = await page.evaluate(async () => (await import(String('/core/store.js'))).getState('editingChannel'));
    expect(draft.exportData.metadata).toMatchObject({
        enabled: false, lastModified: { time: 123, timezone: 'UTC' },
        pruningSettings: { pruneMetaDataDays: 14, pruneContentDays: 7, archiveEnabled: true }
    });
    expect(draft.exportData.channelTags.channelTag).toMatchObject({ name: 'Old  Tag', channelIds: { string: 'test-channel' } });
    expect(draft.properties['@version']).toBe('3.4.2');
    expect(draft).not.toHaveProperty('codeTemplateLibraries');
    expect(draft.exportData).not.toHaveProperty('dependencyIds');
});

for (const mode of ['overwrite', 'draft copy', 'group copy'] as const) {
    test(`a legacy tagged channel ${mode} assigns its migrated tag to the resolved ID`, async ({ page }) => {
        const overwrite = mode === 'overwrite';
        const group = mode === 'group copy';
        const sourceId = overwrite ? 'c-stopped' : 'c-started';
        const name = overwrite ? 'Demo Started' : 'Restored Legacy Channel';
        const legacy = makeChannel(sourceId);
        Object.assign(legacy, { '@version': '3.4.2', name, enabled: true });
        legacy.properties.tags = { string: ['Archived Tag', 'Known Tag'] };
        const xml = fixtureXml('channel', legacy);
        const saved: ChannelWrite[] = [];
        const record = (request: any) => { saved.push(channelWrite(request)); return true; };
        const knownTag = { id: 'known-tag', name: 'Known Tag', channelIds: { string: [sourceId, 'unrelated-member'] } };
        const writes = await setup(page, {
            'GET /server/channelTags': { set: { channelTag: [knownTag] } },
            'GET /channels/c-started': () => overwrite ? saved[0]?.body || importChannelContent('xml') : importChannelContent('xml'),
            'GET /channels/*': () => saved[0]?.body || { __status: 204 },
            'PUT /channels/c-started': record,
            'POST /channels': record
        });

        const groupChannel = xml.replace('</channel>', `<codeTemplateLibraries>${importedLibrary}</codeTemplateLibraries></channel>`);
        const file = group ? groupXml('legacy-group', 'Legacy Group', groupChannel).replace('version="4.6.0"', 'version="3.4.2"') : xml;
        await importFile(page, file, group ? 'Import Group' : 'Import Channel');
        await page.getByRole('dialog', { name: 'Select an Option', exact: true })
            .getByRole('button', { name: 'Yes', exact: true }).click();
        if (overwrite) {
            await acceptChannelOverwrite(page);
            await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
        } else if (group) {
            await page.getByRole('dialog', { name: 'Select an Option', exact: true })
                .getByRole('button', { name: 'Yes', exact: true }).click();
            await reviewBundledLibraries(page);
        } else {
            await expect(page).toHaveURL(/\/edit\?new=1$/);
            expect(saved).toHaveLength(0);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        }
        await expect.poll(() => saved.length).toBe(1);
        const submitted = await page.evaluate(body => {
            const doc = new DOMParser().parseFromString(body!, 'application/xml');
            return {
                id: doc.querySelector('channel > id')?.textContent,
                tags: [...doc.querySelectorAll('exportData > channelTags > channelTag')].map(tag => ({
                    id: tag.querySelector('id')?.textContent,
                    name: tag.querySelector('name')?.textContent,
                    members: [...tag.querySelectorAll('channelIds > string')].map(id => id.textContent)
                }))
            };
        }, saved[0].body);
        expect(submitted.id).toBeTruthy();
        expect(submitted.id).not.toBe(sourceId);
        if (overwrite) {
            expect(submitted.id).toBe('c-started');
            expect(saved[0]).toMatchObject({ override: 'false', startEdit: null });
        }
        expect(submitted.tags.find(tag => tag.name === 'Archived Tag')?.members).toEqual([submitted.id]);
        if (!overwrite && !group) {
            expect(submitted.tags.find(tag => tag.name === 'Known Tag')).toEqual({
                id: knownTag.id, name: knownTag.name, members: [sourceId, 'unrelated-member', submitted.id]
            });
        }
        if (group) {
            await expect.poll(() => writes.length).toBe(2);
            expect(writes[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual([submitted.id]);
            const groups = writes[1].parts.channelGroups.set.channelGroup;
            expect(groups.find((entry: Model) => entry.id === 'legacy-group').channels.channel).toEqual([{ id: submitted.id }]);
            expect(groups.find((entry: Model) => entry.id === 'g-1').channels.channel).toEqual([{ id: sourceId }]);
        }
    });
}

test('a 3.4.2 filter and transformer remain editable and save only their migrated elements', async ({ page }) => {
    const id = 'legacy-step', name = 'Archived logic';
    const channel: Model = { ...newChannel(name, '4.6.0'), id, enabled: true };
    delete channel.exportData;
    const xml = fixtureXml('channel', channel)
        .replace('<channel version="4.6.0">', '<channel version="3.4.2">')
        .replace('<transformer version="4.6.0"><elements/>', `<transformer version="3.4.2"><steps><step><sequenceNumber>0</sequenceNumber><name>Archive step</name>
            <script>return;</script><type>JavaScript</type><data><entry><string>Script</string><string>return 5;</string></entry></data></step></steps>`)
        .replace('<filter version="4.6.0"><elements/>', `<filter version="3.4.2"><rules><rule><sequenceNumber>0</sequenceNumber>
            <operator>NONE</operator><name>Archive rule</name><type>JavaScript</type><script>return true;</script><data/></rule></rules>`);
    const scriptPath = '<data><entry><string>Variable</string><string>scripts/legacy.js</string></entry></data>';
    const mapping = '<data><entry><string>Variable</string><string>key</string></entry><entry><string>Mapping</string><string>value</string></entry>'
        + '<entry><string>DefaultValue</string><string>fallback</string></entry><entry><string>isGlobal</string><string>globalChannel</string></entry>'
        + '<entry><string>RegularExpressions</string><list><pair><string>A</string><string>B</string></pair></list></entry></data>';
    const xslt = '<data><entry><string>Source</string><string>xml</string></entry><entry><string>Result</string><string>result</string></entry>'
        + '<entry><string>XsltTemplate</string><string>stylesheet</string></entry></data>';
    const builder = '<data><entry><string>Field</string><string>field</string></entry><entry><string>Equals</string><string>1</string></entry>'
        + '<entry><string>Values</string><list><string>A</string><string>B</string></list></entry></data>';
    const steps = [['Mapper', mapping], ['Message Builder', mapping], ['External Script', scriptPath], ['XSLT Step', xslt]];
    const rules = [['External Script', scriptPath], ['Rule Builder', builder]];
    const archived = xml.replace('</steps>', steps.map(([type, data], i) =>
        `<step><type>${type}</type><sequenceNumber>${i + 1}</sequenceNumber>${data}</step>`).join('') + '</steps>')
        .replace('</rules>', rules.map(([type, data], i) =>
            `<rule><type>${type}</type><sequenceNumber>${i + 1}</sequenceNumber><operator>AND</operator>${data}</rule>`).join('') + '</rules>');
    let body = '';
    await setup(page, {
        [`GET /channels/${id}`]: () => body || { channel: null },
        'POST /channels': (req: any) => { body = req.postData(); return true; }
    });
    await importFile(page, archived, 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    for (const [label, item] of [['Transformer', 'Archive step'], ['Filter', 'Archive rule']]) {
        await page.getByRole('button', { name: new RegExp('^Edit ' + label) }).click();
        await expect(page.getByRole('cell', { name: item, exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Back to Channel' }).click();
    }
    expect(body).toBe('');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => body).toContain('<script>return 5;</script>');
    expect(body).toContain('<script>return true;</script>');
    expect(body).toContain('<archiveEnabled>false</archiveEnabled>');
    for (const expected of ['<scope>GLOBAL_CHANNEL</scope>', '<left class="string">A</left>', '<messageSegment>key</messageSegment>',
        '<scriptPath>scripts/legacy.js</scriptPath>', '<template>stylesheet</template>', '<condition>EQUALS</condition>',
        '<values><string>A</string><string>B</string></values>']) expect(body).toContain(expected);
    expect(body).not.toMatch(/<(?:steps|rules)[\s/>]/);
});

test('a 2.2.3 VM channel opens unsaved with its migrated settings and saves through the editor', async ({ page }) => {
    const xml = readFileSync(new URL('./fixtures/channel-vm-2.2.3.xml', import.meta.url), 'utf8');
    const writes: string[] = [];
    await setup(page, {
        'GET /channels/17329855-5f03-4df8-a94c-b4b1817fb79b': () => writes[0] || { channel: null },
        'POST /channels': (req: any) => { writes.push(req.postData()); return true; }
    });
    await importFile(page, xml, 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
    await expect(page).toHaveURL(/edit\?new=1/);
    const draft = await page.evaluate(async () => (await import(String('/core/store.js'))).getState('editingChannel'));
    const source = draft.sourceConnector;
    expect(source.properties.sourceConnectorProperties.responseVariable).toBe('d1');
    expect(source.transformer.inboundProperties.serializationProperties.handleRepetitions).toBe(false);
    expect(source.transformer.inboundProperties.responseGenerationProperties.dateFormat).toBe('yyyyMMddHHmmss');
    expect(draft.destinationConnectors.connector.properties.destinationConnectorProperties.queueEnabled).toBe(true);
    expect(draft.exportData.metadata.pruningSettings.pruneMetaDataDays).toBe(30);
    expect(writes).toHaveLength(0);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0]).toContain('com.mirth.connect.connectors.vm.VmReceiverProperties');
    expect(writes[0]).toContain('<pruneMetaDataDays>30</pruneMetaDataDays>');
});

for (const version of ['3.5.0', '3.6.2']) {
    test(`a ${version} draft migrates unversioned iterator children and creates current steps`, async ({ page }) => {
        const id = 'legacy-iterator';
        const channel: Model = { ...newChannel('Archived iterator', version), id };
        const javascript = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
        const iterator = 'com.mirth.connect.model.IteratorStep';
        channel.sourceConnector.transformer.elements = { [iterator]: {
            name: 'Loop', sequenceNumber: '0', properties: { target: 'msg', indexVariable: 'i', prefixSubstitutions: '',
                children: { [javascript]: { name: 'Old child', sequenceNumber: '0', script: 'return 7;' } } }
        } };
        const xml = fixtureXml('channel', channel);
        let body = '';
        await setup(page, {
            [`GET /channels/${id}`]: () => body || { channel: null },
            'POST /channels': (req: any) => { body = req.postData(); return true; }
        });
        await importFile(page, xml, 'Import Channel');
        await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
        await page.getByRole('tab', { name: 'Source', exact: true }).click();
        await page.getByRole('button', { name: /^Edit Transformer/ }).click();
        const row = page.getByRole('row', { name: /Old child/ });
        await row.getByRole('checkbox').uncheck();
        await row.click();
        await page.getByRole('button', { name: 'Add New Step', exact: true }).first().click();
        await page.getByRole('dialog', { name: 'Add Step' }).getByText('JavaScript', { exact: true }).click();
        await page.getByRole('button', { name: 'Back to Channel' }).click();
        expect(body).toBe('');
        await page.getByRole('button', { name: 'Save Changes' }).click();
        await expect.poll(() => body).toContain('<script>return 7;</script>');
        const saved = await page.evaluate(({ xml, javascript, iterator }) => {
            const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
            const loop = root.getElementsByTagName(iterator)[0];
            return [loop, ...loop.getElementsByTagName(javascript)].map(field => ({
                version: field.getAttribute('version'), enabled: field.querySelector(':scope > enabled')?.textContent
            }));
        }, { xml: body, javascript, iterator });
        expect(saved).toEqual([
            { version: '3.7.0', enabled: 'true' },
            { version: '3.7.0', enabled: 'false' },
            { version: '4.6.0', enabled: 'true' }
        ]);
    });
}

test('native-only legacy conversion keeps the channel unsaved until Save and Open', async ({ page }) => {
    const xml = readFileSync(new URL('./fixtures/channel-vm-2.2.3.xml', import.meta.url), 'utf8').replaceAll('HL7V2', 'HL7V3');
    const id = '17329855-5f03-4df8-a94c-b4b1817fb79b';
    const writes: string[] = [];
    await setup(page, {
        [`GET /channels/${id}`]: () => writes.length ? fixtureXml('channel', { ...newChannel('Legacy Channel', '4.6.0'), id }) : { channel: null },
        'POST /channels': (req: any) => { writes.push(req.postData()); return true; }
    });
    for (const choice of ['Cancel', 'Save and Open']) {
        await importFile(page, xml, 'Import Channel');
        await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
        const prompt = page.getByRole('dialog', { name: 'Convert Legacy Channel' });
        await expect(prompt).toBeVisible();
        expect(writes).toHaveLength(0);
        await prompt.getByRole('button', { name: choice }).click();
    }
    await expect(page).toHaveURL(new RegExp(id + '/edit$'));
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('<version>2.2.3</version>');
    expect(writes[0]).toContain('<inboundProtocol>HL7V3</inboundProtocol>');
});

test('an accepted import that the engine reports as invalid returns to Channels without saving its diagnostic clone', async ({ page }) => {
    let creates = 0;
    let updates = 0;
    const id = 'missing-connector', name = 'Unavailable Connector';
    const placeholder = `<channel version="4.6.0"><id>${id}</id><name>${name}</name><revision>1</revision>
        <nextMetaDataId>1</nextMetaDataId><description>This channel is invalid. Verify all required extensions are loaded correctly.</description>
        <sourceConnector><metaDataId>0</metaDataId><transformer><elements/></transformer><filter><elements/></filter></sourceConnector>
        <destinationConnectors/></channel>`;
    await setup(page, {
        [`GET /channels/${id}`]: () => creates ? placeholder : { channel: null },
        'POST /channels': () => { creates++; return true; },
        [`PUT /channels/${id}`]: () => { updates++; return true; }
    });
    await importFile(page, importChannelContent('xml', id, name), 'Import Channel');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await expect(save).toBeVisible();
    expect(creates).toBe(0);
    await save.click();
    const notice = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(notice).toContainText('Channel "Unavailable Connector" is invalid. Verify all required extensions are loaded correctly.');
    await notice.locator('.modal-foot').getByRole('button', { name: 'Close' }).click();
    await expect(page).toHaveURL(/\/channels$/);
    expect(creates).toBe(1);
    expect(updates).toBe(0);
});

for (const scope of ['Channel', 'Group']) {
    test(`${scope} backup restores XStream control characters through the import dialog`, async ({ page }) => {
        const senderText = 'FIELD1\u001fFIELD2\rLiteral &#31;';
        const code = '// Separator: \u001f\r\n// Literal &#31;';
        const bundledTemplate = template('tpl');
        bundledTemplate.properties.code = code;
        const source = {
            ...newChannel('Demo Started', '4.6.0'),
            '@version': '4.6.0', id: 'c-started', name: 'Demo Started', revision: 1,
            destinationConnectors: { connector: { name: 'JMS', metaDataId: 1, enabled: true, transportName: 'JMS Sender', properties: {
                '@class': 'com.mirth.connect.connectors.jms.JmsDispatcherProperties', useJndi: false, connectionFactoryClass: 'org.apache.activemq.ActiveMQConnectionFactory', destinationName: 'queue', template: senderText
            } } },
            exportData: { codeTemplateLibraries: { codeTemplateLibrary: {
                ...library('lib', [bundledTemplate]), enabledChannelIds: { string: ['c-started'] }
            } } }
        };
        let restoring = false;
        const channels: ChannelWrite[] = [];
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        const writes = await setup(page, {
            'GET /channels': () => ({ list: { channel: restoring ? [] : [source] } }),
            'GET /channelgroups': () => restoring ? '<list/>' : '<list>' + groupXml('g-1', 'Demo Group', '<channel><id>c-started</id></channel>') + '</list>',
            'GET /channels/c-started': () => channels.length ? channels[0].body : { channel: null },
            'POST /channels': (request: any) => { channels.push(channelWrite(request)); return true; }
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
        const bundlePrompt = page.getByRole('dialog', { name: 'Select an Option', exact: true });
        await expect(bundlePrompt).toBeVisible();
        await bundlePrompt.getByRole('button', { name: 'Yes', exact: true }).click();
        await reviewBundledLibraries(page);
        if (scope === 'Channel') {
            const save = page.getByRole('button', { name: 'Save Changes', exact: true });
            await expect(save).toBeVisible();
            expect(channels).toHaveLength(0);
            await save.click();
            await expect.poll(() => channels.length).toBe(1);
        } else await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
        expect(channels).toHaveLength(1);
        expect(channels[0].body).toContain('<template>FIELD1&#31;FIELD2&#13;Literal &amp;#31;</template>');
        expect(writes[0].parts.updatedCodeTemplates).toContain('<code>// Separator: &#31;&#13;&#10;// Literal &amp;#31;</code>');
        if (scope === 'Group') {
            expect(writes[1].parts.channelGroups.set.channelGroup).toMatchObject([
                { id: 'g-1', channels: { channel: [{ id: 'c-started' }] } }
            ]);
        }
    });
}

test('the next channel ZIP entry can restore a library with previously saved separators', async ({ page }) => {
    let savedTemplate = '';
    const libraries = importedLibrary.replace('imported code', 'FIELD1&#31;FIELD2&#13;&#10;');
    const channelWrites: string[] = [];
    const writes = await setup(page, {
        'GET /codeTemplateLibraries': (request: any) => {
            if (!savedTemplate) return '<list/>';
            // Stock 4.7.0 cannot serialize this persisted library as JSON.
            expect(request.headers().accept).toContain('application/xml');
            return '<list>' + importedLibrary.replace(/<codeTemplate .*?<\/codeTemplate>/, savedTemplate) + '</list>';
        },
        'POST /channels': (request: any) => { channelWrites.push(new URL(request.url()).pathname); return true; }
    });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
    await (await chooser).setFiles(['first', 'second'].map(id => ({
        name: id + '.xml', mimeType: 'application/xml', buffer: Buffer.from(channelXml(id, id, libraries))
    })));
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect.poll(() => channelWrites.length).toBe(1);
    const xml: string = writes[0].parts.updatedCodeTemplates;
    expect(xml).toContain('<code>FIELD1&#31;FIELD2&#13;&#10;</code>');
    savedTemplate = xml.slice('<list>'.length, -'</list>'.length);
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page, 'templates');
    await expect.poll(() => channelWrites.length).toBe(2);
    expect(writes[1].parts.updatedCodeTemplates).toContain('<code>FIELD1&#31;FIELD2&#13;&#10;</code>');
});

test('bundled review keeps the selections on No and skips libraries only after Yes', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, channelXml('new-channel', 'New Channel', importedLibrary), 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes' }).click();
    const review = page.getByRole('dialog', { name: 'Import Code Templates / Libraries', exact: true });
    await review.getByRole('button', { name: 'Select None', exact: true }).click();
    await expect(review.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    await review.getByRole('button', { name: 'Cancel', exact: true }).click();
    const skip = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(skip).toContainText('Are you sure you wish to continue without importing any code templates / libraries?');
    await skip.getByRole('button', { name: 'No', exact: true }).click();
    await expect(review.getByRole('checkbox', { name: 'Select lib', exact: true })).not.toBeChecked();
    await review.getByRole('button', { name: 'Cancel', exact: true }).click();
    await skip.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page).toHaveURL(/edit\?new=1/);
    expect(writes).toHaveLength(0);
});

test('copying a bundled library clears child overwrite and preserves the original template', async ({ page }) => {
    const writes = await setup(page, { 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [library('lib', [template('tpl')])] } } });
    await importFile(page, channelXml('new-channel', 'New Channel', importedLibrary), 'Import Channel');
    const option = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Import Code Templates / Libraries', exact: true });
    const parent = review.getByRole('checkbox', { name: 'Overwrite lib', exact: true });
    const child = review.getByRole('checkbox', { name: 'Overwrite tpl', exact: true });
    await parent.check();
    await child.check();
    await parent.uncheck();
    await expect(child).toBeHidden();
    await parent.check();
    await expect(child).not.toBeChecked();
    await parent.uncheck();
    await review.getByRole('textbox', { name: 'Name for lib', exact: true }).fill('Copied library');
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page).toHaveURL(/\/edit\?new=1/);
    const { libraries, updatedCodeTemplates } = writes[0].parts;
    const [original, copy] = libraries.list.codeTemplateLibrary;
    const [saved] = updatedCodeTemplates.list.codeTemplate;
    expect(updatedCodeTemplates.list.codeTemplate).toHaveLength(1);
    expect(original).toMatchObject({ id: 'lib', name: 'lib', codeTemplates: { codeTemplate: [{ id: 'tpl' }] } });
    expect(copy.id).not.toBe('lib');
    expect(saved.id).toBeTruthy();
    expect(saved.id).not.toBe('tpl');
    expect(saved).toMatchObject({ revision: 0, properties: { code: 'imported code' } });
    expect(copy).toMatchObject({ name: 'Copied library', codeTemplates: { codeTemplate: [{ id: saved.id }] } });
});

test('bundled library overwrite asks separately before replacing existing template code', async ({ page }) => {
    const writes = await setup(page, { 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [library('lib', [template('tpl'), template('keep')]), library('untouched')] } } });
    await importFile(page, channelXml('new-channel', 'New Channel', importedLibrary), 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page, 'templates');
    await expect(page).toHaveURL(/\/edit\?new=1/);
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
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    if (result.overrideNeeded) {
        const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
        await expect(conflict).toContainText('One or more code templates or libraries have been modified since you last refreshed.');
        await conflict.getByRole('button', { name: 'No', exact: true }).click();
    } else {
        await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('1 code templates failed to be updated or removed. First cause: template rejected');
    }
    expect(bulkWrites).toBe(1);
    expect(channelWrites).toBe(0);
});

test('skipping a renewed library review continues the channel import without a forced write', async ({ page }) => {
    const overrides: (string | null)[] = [];
    let channelWrites = 0;
    const writes = await setup(page, {
        'POST /codeTemplateLibraries/_bulkUpdate': (request: any) => {
            overrides.push(new URL(request.url()).searchParams.get('override'));
            return { codeTemplateLibrarySaveResult: { overrideNeeded: true, librariesSuccess: false } };
        },
        'POST /channels': () => { channelWrites++; return true; }
    });
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary)));
    const option = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect(option).toContainText('Do you want to overwrite the changes?');
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Import Code Templates / Libraries', exact: true });
    await review.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(option).toContainText('Are you sure you wish to continue without importing any code templates / libraries?');
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => channelWrites).toBe(1);
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    expect(overrides).toEqual(['false']);
});

test('each library conflict reopens the review against current libraries and keeps later writes guarded', async ({ page }) => {
    const attempts: { override: string | null; libraryIds: string[] }[] = [];
    let channelWrites = 0;
    const writes = await setup(page, {
        'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: attempts.map((_, index) => library('concurrent-' + index)) } }),
        'POST /codeTemplateLibraries/_bulkUpdate': async (request: any) => {
            const form = await page.evaluate(() => (window as any).__importForms.shift());
            attempts.push({
                override: new URL(request.url()).searchParams.get('override'),
                libraryIds: form.libraries.list.codeTemplateLibrary.map((entry: Model) => entry.id).sort()
            });
            const conflict = attempts.length < 3;
            return { codeTemplateLibrarySaveResult: { overrideNeeded: conflict, librariesSuccess: !conflict, codeTemplateResults: {} } };
        },
        'POST /channels': () => { channelWrites++; return true; }
    });
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('first', 'First', importedLibrary)));
    const option = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await option.getByRole('button', { name: 'Yes', exact: true }).click();
    for (let index = 0; index < 2; index++) {
        await reviewBundledLibraries(page);
        await expect(option).toContainText('Do you want to overwrite the changes?');
        expect(channelWrites).toBe(0);
        expect(writes).toHaveLength(0);
        await option.getByRole('button', { name: 'Yes', exact: true }).click();
    }
    await reviewBundledLibraries(page);
    await expect.poll(() => channelWrites).toBe(1);
    expect(attempts).toEqual([
        { override: 'false', libraryIds: ['lib'] },
        { override: 'false', libraryIds: ['concurrent-0', 'lib'] },
        { override: 'false', libraryIds: ['concurrent-0', 'concurrent-1', 'lib'] }
    ]);
    await expect.poll(() => writes.length).toBe(1);
    const groupWrite = writes[0];
    expect(groupWrite).toMatchObject({ path: '/api/channelgroups/_bulkUpdate', override: 'false' });
    expect(groupWrite.parts.channelGroups.set.channelGroup.find((group: Model) => group.id === 'new-group')
        .channels.channel).toEqual([{ id: 'first' }]);
});

test('a failed embedded channel is excluded while successful channels remain imported', async ({ page }) => {
    const writes = await setup(page, { 'POST /channels': (request: any) => request.postData().includes('<id>bad</id>')
        ? { __status: 500, body: 'channel rejected' } : true });
    await importFile(page, groupXml('new', 'Imported Group', channelXml('good', 'Good') + channelXml('bad', 'Bad')));
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('channel rejected');
    expect(writes).toHaveLength(0);
    await error.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new').channels.channel).toEqual([{ id: 'good' }]);
});

test('an unreadable group baseline prevents library and channel writes', async ({ page }) => {
    let failRead = false, channelWrites = 0;
    const writes = await setup(page, {
        'GET /channelgroups': () => failRead ? { __status: 500, body: 'group read rejected' } : { list: { channelGroup: existingGroups() } },
        'POST /channels': () => { channelWrites++; return true; }
    });
    failRead = true;
    await importFile(page, groupXml('new', 'Imported Group', channelXml('new-channel', 'New Channel', importedLibrary)));
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('group read rejected');
    expect(writes).toHaveLength(0);
    expect(channelWrites).toBe(0);
});

test('cancelling a group rename keeps completed channels and sends no group write', async ({ page }) => {
    let channelWrites = 0;
    const writes = await setup(page, { 'POST /channels': () => { channelWrites++; return true; } });
    await importFile(page, groupXml('g-1', 'Demo Group', channelXml('new-channel', 'New Channel')));
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'No', exact: true }).click();
    await page.getByRole('dialog', { name: 'Input' }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(channelWrites).toBe(1);
    expect(writes).toHaveLength(0);
});


test('group libraries bind to the final copied channel ID instead of a colliding server channel', async ({ page }) => {
    let created = '';
    const writes = await setup(page, { 'POST /channels': (request: any) => { created = request.postData(); return true; } });
    const bundled = importedLibrary.replace('<enabledChannelIds/>', '<enabledChannelIds><string>c-started</string></enabledChannelIds>');
    await importFile(page, groupXml('new-group', 'Imported Group', channelXml('c-started', 'Different Channel', bundled)));
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    const finalId = created.match(/<id>([^<]+)<\/id>/)?.[1];
    expect(finalId).toBeTruthy();
    expect(finalId).not.toBe('c-started');
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    expect(bulk.parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string).toEqual([finalId]);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel).toEqual([{ id: finalId }]);
    expect(groups.find((group: Model) => group.id === 'g-1').channels.channel).toEqual([{ id: 'c-started' }]);
});

test('group library exclusions follow copied members and preserve existing associations', async ({ page }) => {
    const created = new Map<string, string>();
    const existing = {
        ...library('lib'), includeNewChannels: true,
        enabledChannelIds: { string: ['target-enabled'] },
        disabledChannelIds: { string: ['target-excluded'] }
    };
    const writes = await setup(page, {
        'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [existing] } },
        'POST /channels': (request: any) => {
            const xml = request.postData();
            const id = xml.match(/<id>([^<]+)<\/id>/)![1];
            const name = xml.match(/<name>([^<]+)<\/name>/)![1];
            created.set(name, id);
            return true;
        }
    });
    const bundled = importedLibrary.replace('<includeNewChannels>false', '<includeNewChannels>true')
        .replace('<enabledChannelIds/>', '<enabledChannelIds><string>source-enabled</string></enabledChannelIds>')
        .replace('<disabledChannelIds/>',
            '<disabledChannelIds><string>c-started</string><string>kept-exclusion</string><string>source-excluded</string></disabledChannelIds>');
    // Swing exports a default-enabled library on the included members, with
    // exclusions for both the members that omit the library and other channels.
    await importFile(page, groupXml('new-group', 'Imported Group',
        channelXml('included', 'Included', bundled) + channelXml('c-started', 'Copied Exclusion')
        + channelXml('also-included', 'Also Included', bundled) + channelXml('kept-exclusion', 'Kept Exclusion')));
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page, 'libraries');
    await expect.poll(() => writes.length).toBe(2);
    const finalId = created.get('Copied Exclusion');
    expect(finalId).toBeTruthy();
    expect(finalId).not.toBe('c-started');
    expect(created).toEqual(new Map([
        ['Included', 'included'], ['Copied Exclusion', finalId!],
        ['Also Included', 'also-included'], ['Kept Exclusion', 'kept-exclusion']
    ]));
    const bulk = writes.find(write => write.path.includes('codeTemplateLibraries'))!;
    const [saved] = bulk.parts.libraries.list.codeTemplateLibrary;
    expect(bulk.parts.libraries.list.codeTemplateLibrary).toHaveLength(1);
    expect(saved).toMatchObject({ id: 'lib', includeNewChannels: true });
    expect(new Set(saved.enabledChannelIds.string)).toEqual(new Set(['included', 'also-included', 'source-enabled', 'target-enabled']));
    expect(new Set(saved.disabledChannelIds.string)).toEqual(new Set([finalId, 'kept-exclusion', 'source-excluded', 'target-excluded']));
    expect(bulk.parts.updatedCodeTemplates.list.codeTemplate).toMatchObject([{ id: 'tpl' }]);
    const groups = writes.find(write => write.path.includes('channelgroups'))!.parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'new-group').channels.channel)
        .toEqual([...created.values()].map(id => ({ id })));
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
        await expect(page.getByRole('dialog', { name: 'Select an Option', exact: true })).toBeVisible();
        if (stage === 'rename') await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'No', exact: true }).click();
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
            await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
            expect(calls).toEqual([{ override: 'false', startEdit: null, body: expect.any(String) }]);
            expect(latestReads).toBe(1);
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
        await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
        expect(events).toEqual(['write:false', 'read', 'write:true', 'read']);
        expect(calls).toEqual([
            { override: 'false', startEdit: null, body: expect.any(String) },
            { override: 'true', startEdit: null, body: calls[0].body }
        ]);
        await expect(page.getByRole('dialog', { name: 'Select an Option', exact: true })).toHaveCount(0);
    });

    for (const saver of ['another user', 'unknown user'] as const) {
        for (const choice of ['Yes', 'No'] as const) {
            test(`${format} import lets the user ${choice.toLowerCase()} a conflict saved by ${saver}`, async ({ page }) => {
                const calls: ChannelWrite[] = [];
                let latestReads = 0;
                await setup(page, {
                    'GET /users/2': { user: { id: 2, username: 'second-admin' } },
                    'GET /channels/c-started': () => { latestReads++; return latestChannel(saver === 'another user' ? 2 : undefined); },
                    'PUT /channels/c-started': (request: any) => { calls.push(channelWrite(request)); return calls.length > 1; }
                });
                await importFile(page, importChannelContent(format), 'Import Channel');
                await acceptChannelOverwrite(page);
                const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
                await expect(conflict).toContainText(`Another user (${saver === 'another user' ? 'second-admin' : 'unknown'}) has made changes to this channel since you started editing and your changes will overwrite theirs. Are you sure you want to save your changes?`);
                expect(calls).toHaveLength(1);
                expect(latestReads).toBe(1);
                await conflict.getByRole('button', { name: choice, exact: true }).click();
                if (choice === 'Yes') {
                    await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
                    expect(calls).toEqual([
                        { override: 'false', startEdit: null, body: expect.any(String) },
                        { override: 'true', startEdit: null, body: calls[0].body }
                    ]);
                } else {
                    await expect(conflict).toHaveCount(0);
                    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toHaveCount(0);
                    await expect(page).toHaveURL(/\/channels$/);
                    expect(calls).toHaveLength(1);
                    // Cancellation releases the import action and a fresh attempt
                    // starts guarded, rather than retaining an override decision.
                    await importFile(page, importChannelContent(format), 'Import Channel');
                    await acceptChannelOverwrite(page);
                    await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
                    expect(calls).toHaveLength(2);
                    expect(calls[1].override).toBe('false');
                }
            });
        }
    }

    test(`${format} new import opens a draft and protects an ID claimed before Save`, async ({ page }) => {
        const calls: ChannelWrite[] = [];
        await setup(page, {
            'GET /channels/new-channel': () => ({ channel: { ...latestChannel(2).channel, id: 'new-channel' } }),
            'POST /channels': (request: any) => { calls.push(channelWrite(request)); return true; }
        });
        await importFile(page, importChannelContent(format, 'new-channel', 'New Channel'), 'Import Channel');
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        await expect(save).toBeVisible();
        expect(calls).toHaveLength(0);
        await save.click();
        await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('A channel with this ID now exists');
        expect(calls).toHaveLength(0);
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
        await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
        await reviewBundledLibraries(page);
        const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
        await expect(conflict).toBeVisible();
        expect(latestReads).toBe(1);
        expect(sourceReads).toBe(0);
        expect(calls).toHaveLength(1);
        await conflict.getByRole('button', { name: 'Yes', exact: true }).click();
        await expect(page).toHaveURL(/\/channels\/c-started\/edit$/);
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
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    });
}

test('group import keeps completed libraries once and skips a declined channel conflict', async ({ page }) => {
    const calls: { id: string; override: string | null; startEdit: string | null }[] = [];
    const writes = await setup(page, {
        'POST /channels': () => { calls.push({ id: 'good', override: null, startEdit: null }); return true; },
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
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(conflict).toBeVisible();
    expect(writes.filter(write => write.path.includes('codeTemplateLibraries'))).toHaveLength(1);
    expect(writes.filter(write => write.path.includes('channelgroups'))).toHaveLength(0);
    await conflict.getByRole('button', { name: 'No', exact: true }).click();
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    expect(calls).toEqual([
        { id: 'c-started', override: 'false', startEdit: null },
        { id: 'good', override: null, startEdit: null }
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
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await reviewBundledLibraries(page);
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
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
            await expect(page.getByRole('dialog', { name: 'Select an Option', exact: true })).toBeVisible();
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
    const writes = await setup(page, { 'POST /channels': () => { channelWrites++; return true; } });
    await importFile(page, `<list>${groupXml('first-group', 'First Group', '<channel><id>later-channel</id></channel>')}${groupXml('second-group', 'Second Group', channelXml('later-channel', 'Later Channel'))}</list>`);
    // A collection wrapper has no serialized object version; accept the normal
    // Swing migration confirmation before exercising membership ordering.
    await page.getByRole('dialog', { name: 'Select an Option', exact: true })
        .getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    expect(channelWrites).toBe(1);
    const groups = writes[0].parts.channelGroups.set.channelGroup;
    expect(groups.find((group: Model) => group.id === 'second-group').channels.channel).toEqual([{ id: 'later-channel' }]);
    expect(groups.find((group: Model) => group.id === 'first-group').channels).toBeNull();
});

test('Swing group import resolves references before writing each member', async ({ page }) => {
    const channels: ChannelWrite[] = [];
    const writes = await setup(page, {
        'POST /channels': (request: any) => { channels.push(channelWrite(request)); return true; }
    });
    const tag = '<channelTag><id>tag</id><name>Shared Tag</name></channelTag>';
    const owner = channelXml('owner', 'Owner').replace('</channel>',
        `<exportData><codeTemplateLibraries>${importedLibrary}</codeTemplateLibraries><channelTags>${tag}</channelTags></exportData></channel>`);
    // Swing copies each library for a group member, but attaches the same cached
    // template and tag. A cyclic JMS map enables XStream's reference mode.
    const templateRef = '../../../../../../channel/exportData/codeTemplateLibraries/codeTemplateLibrary/codeTemplates/codeTemplate';
    const sharedLibrary = importedLibrary.replace(/<codeTemplate version=.*?<\/codeTemplate>/,
        `<codeTemplate reference="${templateRef}"/>`);
    const localMap = '<connectionProperties class="java.util.Collections$SynchronizedMap" serialization="custom">'
        + '<java.util.Collections_-SynchronizedMap><default><m class="linked-hash-map"/>'
        + '<mutex class="java.util.Collections$SynchronizedMap" reference="../../.."/></default>'
        + '</java.util.Collections_-SynchronizedMap></connectionProperties>';
    const dependent = channelXml('dependent', 'Dependent').replace('</channel>',
        `<destinationConnectors><connector><properties>${localMap}<template>a&#31;b</template></properties></connector></destinationConnectors>`
        + `<exportData><codeTemplateLibraries>${sharedLibrary}</codeTemplateLibraries><channelTags>`
        + '<channelTag reference="../../../../channel/exportData/channelTags/channelTag"/></channelTags></exportData></channel>');
    await importFile(page, groupXml('swing', 'Swing Group', owner + dependent));
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes' }).click();
    await reviewBundledLibraries(page);
    await expect.poll(() => writes.filter(write => write.path.includes('channelgroups')).length).toBe(1);
    expect(channels).toHaveLength(2);
    expect(channels[1].body).toContain(tag);
    expect(channels[1].body).toContain('<template>a&#31;b</template>');
    expect(channels[1].body).toContain('reference="../../.."');
    expect(channels[1].body).not.toContain('codeTemplateLibraries');
    expect(writes[0].parts.libraries.list.codeTemplateLibrary[0].enabledChannelIds.string.sort()).toEqual(['dependent', 'owner']);
    expect(writes[0].parts.updatedCodeTemplates.list.codeTemplate[0].properties.code).toBe('imported code');
});

test('a dangling reference in the last Swing group member aborts before any writes', async ({ page }) => {
    const channels: ChannelWrite[] = [];
    const writes = await setup(page, {
        'POST /channels': (request: any) => { channels.push(channelWrite(request)); return true; }
    });
    const broken = channelXml('last', 'Last').replace('</channel>',
        '<exportData><channelTags><channelTag reference="../../../../channel/exportData/channelTags/channelTag"/>'
        + '</channelTags></exportData></channel>');
    await importFile(page, groupXml('swing', 'Swing Group', channelXml('first', 'First', importedLibrary) + broken));
    await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('unresolved or unsupported XStream reference');
    expect(channels).toHaveLength(0);
    expect(writes).toHaveLength(0);
});

test('channel import expands shared template properties before the library save', async ({ page }) => {
    const writes = await setup(page, { 'PUT /channels/*': true });
    const second = '<codeTemplate version="4.6.0"><id>tpl-two</id><name>tpl-two</name><revision>0</revision>'
        + '<properties class="com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties" reference="../../codeTemplate/properties"/></codeTemplate>';
    const lib = importedLibrary.replace('</codeTemplates>', second + '</codeTemplates>');
    await importFile(page, channelXml('shared', 'Shared settings', lib), 'Import Channel');
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes' }).click();
    await reviewBundledLibraries(page);
    await expect(page).toHaveURL(/\/edit\?new=1/);
    const templates = writes[0].parts.updatedCodeTemplates.list.codeTemplate;
    expect(templates.map((template: Model) => [template.id, template.properties.code])).toEqual([
        ['tpl', 'imported code'], ['tpl-two', 'imported code']
    ]);
});

test('an unreadable local channel file shows the Swing read error and can be retried', async ({ page }) => {
    await setup(page);
    await page.evaluate(() => {
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = async function () {
            File.prototype.arrayBuffer = original;
            throw new DOMException('The file could not be read.', 'NotReadableError');
        };
    });
    const xml = channelXml('retry-read', 'Retry read');
    await importFile(page, xml, 'Import Channel');
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Unable to read file.');
    await error.getByRole('button', { name: 'OK', exact: true }).click();
    await importFile(page, xml, 'Import Channel');
    await expect(page).toHaveURL(/retry-read\/edit\?new=1/);
});

for (const [entry, heading] of [
    ['Import Channel', 'Invalid channel file:'],
    ['Import Group', 'Invalid channel group file:'],
    ['drop', 'Invalid channel or group file:']
]) test(`Swing-encrypted backups show the decryption guidance through ${entry} before any writes`, async ({ page }) => {
    await setup(page);
    const mutations: string[] = [];
    page.on('request', request => {
        if (['POST', 'PUT', 'DELETE'].includes(request.method()) && /\/api\/(channels|channelgroups|codeTemplateLibraries|channelDependencies)/.test(new URL(request.url()).pathname)) {
            mutations.push(request.url());
        }
    });
    const encrypted = '{enc}b3BhcXVl';
    if (entry === 'drop') {
        await page.locator('.oie-tablecard').evaluate((grid, content) => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([content], 'backup.xml', { type: 'application/xml' }));
            grid.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
        }, encrypted);
    } else {
        const picker = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: entry, exact: true }).click();
        await (await picker).setFiles({ name: 'backup.xml', mimeType: 'application/xml', buffer: Buffer.from(encrypted) });
    }
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText(heading + '\nThe web client cannot decrypt this backup. Import it with the Swing Administrator connected to the engine that encrypted it.');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page).toHaveURL(/\/channels$/);
    expect(mutations).toEqual([]);
});

test('single-file drop names channel or group and normalizes the version in the Swing migration dialog', async ({ page }) => {
    const writes = await setup(page);
    await page.locator('.oie-tablecard').evaluate(grid => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(['<channel><version>9.1</version><id>future</id><name>Future</name></channel>'], 'future.xml'));
        grid.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    const info = page.getByRole('dialog', { name: 'Information', exact: true });
    await expect(info).toContainText('The channel or group being imported originated from Open Integration Engine version 9.1.0.');
    await expect(info).toContainText('The channel or group cannot be imported, because it originated from a newer version of Open Integration Engine.');
    await info.getByRole('button', { name: 'OK', exact: true }).click();
    expect(writes).toEqual([]);
});

test('channel XML import explains UTF-16 and preserves the template BOM on a UTF-8 retry', async ({ page }) => {
    const writes: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/import-encoding': { __status: 204 },
        'POST /channels': (request: any) => { writes.push(channelWrite(request)); return true; }
    });
    const channel = newChannel('Imported encoding', '4.6.0') as Model;
    channel.id = 'import-encoding';
    const template = Buffer.from('\uFEFFPatientID,Name', 'utf8').toString('base64');
    channel.sourceConnector.transformer.outboundTemplate = { '@encoding': 'base64', '$': template };
    const xml = '\uFEFF' + fixtureXml('channel', channel);
    async function pick(buffer: Buffer, name: string) {
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
        await (await chooser).setFiles({ name, mimeType: 'application/xml', buffer });
    }
    const utf16 = Buffer.from(xml, 'utf16le');
    for (const [name, content] of [['le.xml', utf16], ['be.xml', Buffer.from(utf16).swap16()]] as const) {
        await pick(content, name);
        const migration = page.getByRole('dialog', { name: 'Select an Option' });
        await expect(migration).toContainText('The channel being imported is from an older or unknown version');
        await migration.getByRole('button', { name: 'Yes', exact: true }).click();
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toContainText('An unexpected error has occurred. Check the server log and client console output for further details.');
        await expect(error).toContainText('Invalid channel file:\nThis XML backup is encoded as UTF-16. Save it as UTF-8 and import it again.');
        await expect(page).toHaveURL(/channels$/);
        expect(writes).toEqual([]);
        await page.getByRole('dialog', { name: 'Error' }).getByRole('button', { name: 'Close', exact: true }).last().click();
    }
    await pick(Buffer.from(xml, 'utf8'), 'encoded.xml');
    await expect(page).toHaveURL(/import-encoding\/edit/);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toContain('<outboundTemplate encoding="base64">' + template + '</outboundTemplate>');
});

test('leaving Channels while import reads the inventory cancels the pending editor handoff', async ({ page }) => {
    const writes = await setup(page);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
        await page.route('**/api/channels', async route => { await gate; await route.fallback(); }, { times: 1 });
        const inventory = page.waitForRequest(request => new URL(request.url()).pathname === '/api/channels');
        await importFile(page, channelXml('late-channel', 'Late channel', importedLibrary), 'Import Channel');
        await inventory;
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page).toHaveURL(/dashboard$/);
        const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/channels');
        release();
        await (await response).finished();
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        await expect(page).toHaveURL(/dashboard$/);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        const draft = await page.evaluate(async () => (await import(String('/core/store.js'))).getState('editingChannel'));
        expect(draft?.id).not.toBe('late-channel');
        expect(writes).toEqual([]);
    } finally { release(); }
});

for (const entry of [
    { format: 'json', authType: 'BASIC', className: 'basic.BasicHttpAuthProperties', field: 'realm', value: 2026 },
    { format: 'json', authType: 'DIGEST', className: 'digest.DigestHttpAuthProperties', field: 'realm', value: false },
    { format: 'json', authType: 'OAUTH2_VERIFICATION', className: 'oauth2.OAuth2HttpAuthProperties', field: 'locationKey', value: 123 },
    { format: 'xml', authType: 'BASIC', className: 'basic.BasicHttpAuthProperties', field: 'realm', value: '2026' }
] as const) {
    test(`${entry.format} ${entry.authType} import preserves ${entry.field} "${entry.value}" on first Export → Save`, async ({ page }) => {
        const id = 'imported-http-auth';
        const http = CASES.find(connector => connector.name === 'HTTP Listener')!;
        const propertiesClass = 'com.mirth.connect.plugins.httpauth.' + entry.className;
        const settings = entry.authType === 'OAUTH2_VERIFICATION'
            ? { tokenLocation: 'HEADER', verificationURL: 'https://auth.example.test/verify' }
            : entry.authType === 'DIGEST' ? {
                algorithms: { '@class': 'linked-hash-set', [propertiesClass + '_-Algorithm']: ['MD5', 'MD5_SESS'] },
                qopModes: { '@class': 'linked-hash-set', [propertiesClass + '_-QOPMode']: ['AUTH', 'AUTH_INT'] },
                opaque: '${UUID}', credentials: { '@class': 'linked-hash-map' },
                isUseCredentialsVariable: true, credentialsVariable: false
            } : {
                credentials: { '@class': 'linked-hash-map', entry: { string: ['fixture-user', 'fixture-value'] } },
                isUseCredentialsVariable: false, credentialsVariable: null
            };
        const channel = makeChannel(id, { source: { transportName: http.name, properties: { ...http.properties(),
            pluginProperties: { '@class': 'linked-hash-set', [propertiesClass]: {
                '@version': '4.6.0', authType: entry.authType, ...settings, [entry.field]: entry.value
            } }
        } } });
        channel.exportData = { metadata: { enabled: true } };
        // A native JSON backup can still require XML on save, for example
        // to preserve the carriage return in this description.
        const expectXmlWrite = entry.format === 'xml' || entry.authType === 'BASIC';
        if (entry.format === 'json' && expectXmlWrite) channel.description = 'Line one\rLine two';
        let submitted = '', contentType = '', readbacks = 0;
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        await setup(page, {
            [`GET /channels/${id}`]: () => {
                if (!submitted) return { __status: 204 };
                readbacks++;
                return submitted;
            },
            'POST /channels': (request: any) => {
                contentType = request.headers()['content-type'].split(';')[0];
                submitted = contentType === 'application/xml' ? request.postData() : fixtureXml('channel', request.postDataJSON().channel);
                return true;
            }
        });
        await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
        await importFile(page, entry.format === 'json' ? JSON.stringify({ channel }) : fixtureXml('channel', channel), 'Import Channel');
        await expect(page).toHaveURL(new RegExp(`/channels/${id}/edit\\?new=1$`));
        expect(submitted).toBe('');
        await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
        const download = page.waitForEvent('download');
        await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
        const enabled = (xml: string) => /<metadata>[^]*?<enabled>(true|false)<\/enabled>[^]*?<\/metadata>/.exec(xml)?.[1];
        await expect.poll(() => submitted.length).toBeGreaterThan(0);
        expect(contentType).toBe(expectXmlWrite ? 'application/xml' : 'application/json');
        expect(enabled(submitted)).toBe('true');
        const expectedText = `<${entry.field}>${entry.value}</${entry.field}>`;
        expect(submitted).toContain(expectedText);
        const downloaded = await download;
        expect(readbacks).toBeGreaterThan(0);
        const xml = readFileSync(await downloaded.path(), 'utf8');
        expect(enabled(xml)).toBe('true');
        expect(xml).toContain(expectedText);
        await expect(page.getByRole('dialog', { name: 'Error(s)', exact: true })).toHaveCount(0);
    });
}

test('saving an imported draft rebases shared connector settings after moving a destination', async ({ page }) => {
    const calls: ChannelWrite[] = [];
    await setup(page, {
        'GET /channels/graph-draft': { __status: 204 },
        'POST /channels': (request: any) => { calls.push(channelWrite(request)); return true; }
    });
    const source = newChannel('Graph draft', '4.6.0') as Model;
    source.id = 'graph-draft';
    const original = source.destinationConnectors.connector[0];
    original.name = 'Owner';
    original.properties.channelTemplate = 'preserved\u001fvalue';
    const alias = structuredClone(original);
    alias.metaDataId = 2;
    alias.name = 'Alias';
    alias.properties = { '@class': original.properties['@class'], '@reference': '../../connector/properties' };
    source.destinationConnectors.connector.push(alias);
    source.nextMetaDataId = 3;
    await importFile(page, fixtureXml('channel', source), 'Import Channel');
    await expect(page).toHaveURL(/graph-draft\/edit/);
    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('cell', { name: 'Channel Writer', exact: true }).nth(1).click();
    await page.getByRole('button', { name: 'Move Dest. Up', exact: true }).click();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => calls.length).toBe(1);
    const dests = await page.evaluate(xml => {
        const doc = new DOMParser().parseFromString(xml!.replaceAll('&#31;', '_separator_'), 'application/xml');
        return [...doc.querySelectorAll('destinationConnectors > connector')].map(dest => ({
            name: dest.querySelector(':scope > name')?.textContent,
            template: dest.querySelector(':scope > properties > channelTemplate')?.textContent,
            reference: dest.querySelector(':scope > properties')?.getAttribute('reference')
        }));
    }, calls[0].body);
    expect(dests).toEqual([
        { name: 'Alias', template: 'preserved_separator_value', reference: null },
        { name: 'Owner', template: undefined, reference: '../../connector/properties' }
    ]);
});

for (const overwrite of [false, true]) {
    test(`editing a JMS sender ${overwrite ? 'after an import overwrite' : 'in an unsaved import'} leaves its original peer intact`, async ({ page }) => {
        const calls: ChannelWrite[] = [];
        const id = overwrite ? 'c-started' : 'imported-jms';
        let persisted = overwrite ? importChannelContent('xml') : '';
        const save = (request: any) => {
            const write = channelWrite(request);
            calls.push(write);
            persisted = write.body!;
            return true;
        };
        await setup(page, {
            [`GET /channels/${id}`]: () => persisted || { __status: 204 },
            [`PUT /channels/${id}`]: save,
            'POST /channels': save
        });
        const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
        const channel = makeChannel(id, { destination: { transportName: sender.name, properties: sender.properties() } });
        if (overwrite) channel.name = 'Demo Started';
        const [owner] = channel.destinationConnectors.connector;
        owner.name = 'Shared Sender';
        channel.destinationConnectors.connector.push({
            ...structuredClone(owner), name: 'Aliased Sender', metaDataId: 2,
            properties: { '@class': sender.class, '@reference': '../../connector/properties' }
        });
        channel.nextMetaDataId = 3;

        await importFile(page, fixtureXml('channel', channel), 'Import Channel');
        if (overwrite) await acceptChannelOverwrite(page);
        await expect(page).toHaveURL(new RegExp(`/channels/${id}/edit${overwrite ? '$' : '\\?new=1$'}`));
        expect(calls).toHaveLength(overwrite ? 1 : 0);
        if (overwrite) expect(calls[0].body).toContain('reference="../../connector/properties"');

        await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
        await page.getByRole('row', { name: /Aliased Sender/ }).getByRole('cell', { name: sender.name, exact: true }).click();
        const queue = page.locator('[data-fkey="destinationName"]');
        await expect(queue).toHaveValue(owner.properties.destinationName);
        await queue.fill('queue.edited');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => calls.length).toBe(overwrite ? 2 : 1);
        if (overwrite) expect(calls[1]).toMatchObject({ override: 'false', startEdit: expect.any(String) });

        const saved = await page.evaluate(xml => {
            const doc = new DOMParser().parseFromString(xml, 'application/xml');
            return [...doc.querySelectorAll('destinationConnectors > connector > properties')].map(properties => ({
                queue: properties.querySelector('destinationName')?.textContent,
                factory: properties.querySelector('connectionFactoryClass')?.textContent,
                reference: properties.getAttribute('reference')
            }));
        }, persisted);
        expect(saved).toEqual([
            { queue: owner.properties.destinationName, factory: owner.properties.connectionFactoryClass, reference: null },
            { queue: 'queue.edited', factory: owner.properties.connectionFactoryClass, reference: null }
        ]);
    });
}

test('group import retries a named overwrite with the approved revision and keeps the inventory guard', async ({ page }) => {
    const groups = existingGroups();
    let addAfterRead = false;
    const attempts: { override: string | null; group: Model }[] = [];
    await setup(page, {
        'GET /channelgroups': () => {
            const snapshot = structuredClone(groups);
            if (addAfterRead) {
                groups.push({ ...groups[0], id: 'concurrent', name: 'Created after read' });
                addAfterRead = false;
            }
            return { list: { channelGroup: snapshot } };
        },
        'POST /channelgroups/_bulkUpdate': async (req: any) => {
            const form = await page.evaluate(() => (window as any).__importForms.shift());
            attempts.push({ override: new URL(req.url()).searchParams.get('override'), group: form.channelGroups.set.channelGroup[0] });
            return false;
        }
    });
    await importFile(page, groupXml('g-1', 'Demo Group'));
    const dialog = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(dialog).toContainText('overwrite the existing group');
    groups[0].revision++;
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(dialog).toContainText('modified since you last refreshed');
    addAfterRead = true;
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Unable to save channel groups');
    expect(attempts).toEqual([{ override: 'false', group: expect.objectContaining({ id: 'g-1', revision: groups[0].revision }) }]);
    expect(groups.map(g => g.id)).toContain('concurrent');
});

test('a batch import skips a newly claimed ID and continues with the next file', async ({ page }) => {
    const created: string[] = [];
    await setup(page, {
        'GET /channels/claimed': { channel: { id: 'claimed', name: 'Created elsewhere' } },
        'POST /channels': (req: any) => { created.push(req.postData()); return true; }
    });
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
    await (await chooser).setFiles(['claimed', 'available'].map(id => ({
        name: id + '.xml', mimeType: 'application/xml', buffer: Buffer.from(importChannelContent('xml', id, id))
    })));
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('A channel with this ID now exists');
    expect(created).toHaveLength(0);
    await error.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => created.length).toBe(1);
    expect(created[0]).toContain('<id>available</id>');
});

test('membership-only group import identifies missing channels after saving the remaining members', async ({ page }) => {
    const writes = await setup(page);
    await importFile(page, groupXml('partial', 'Partial', '<channel><id>missing</id></channel><channel><id>c-stopped</id></channel>'));
    await expect(page.getByText('Group import skipped missing channel IDs: missing', { exact: true })).toBeVisible();
    const group = writes[0].parts.channelGroups.set.channelGroup.find((g: Model) => g.id === 'partial');
    expect(group.channels.channel).toEqual([{ id: 'c-stopped' }]);
});

test('a rejected group import retries against the latest inventory while preserving a new group', async ({ page }) => {
    const groups = existingGroups();
    const attempts: { override: string | null; ids: string[] }[] = [];
    await setup(page, {
        'GET /channelgroups': () => ({ list: { channelGroup: groups } }),
        'POST /channelgroups/_bulkUpdate': async (req: any) => {
            const form = await page.evaluate(() => (window as any).__importForms.shift());
            const ids = form.channelGroups.set.channelGroup.map((g: Model) => g.id);
            attempts.push({ override: new URL(req.url()).searchParams.get('override'), ids });
            if (attempts.length > 1) return true;
            groups.push({ ...groups[0], id: 'concurrent', name: 'Created elsewhere' });
            return false;
        }
    });
    await importFile(page, groupXml('backup', 'Restored'));
    const dialog = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(dialog).toContainText('modified since you last refreshed');
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => attempts).toEqual([
        { override: 'false', ids: ['g-1', 'backup'] },
        { override: 'false', ids: ['g-1', 'concurrent', 'backup'] }
    ]);
});
