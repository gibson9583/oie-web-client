import { test, expect } from './base.js';
import { readFile } from 'node:fs/promises';
import { mockEngine } from './mock.js';
import { SAMPLE_STATUSES } from './fixtures.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

/*
 * Focused coverage for the React Channels view (the grouped channel tree). The
 * legacy-parity guardrails (lists Demo Started/Demo Stopped, New Channel present,
 * column header menu hides/restores Description while Name is never offered) live
 * in channels.spec.js and must keep passing; this spec exercises the tree-grid
 * structure, the counts bar, twisty collapse, selection-gated task buttons across
 * BOTH task panes, the group selection path, and click-empty-to-clear.
 *
 * Channel groups are added via the 'GET /channelgroups' override so the grouped
 * tree shows a real group with one member channel plus the synthetic Default
 * Group for the ungrouped channel. The bulkUpdate endpoint is a multipart POST to
 * /channelgroups/_bulkUpdate (no-op in the mock; we only assert UI behavior).
 */

// A real group ("Demo Group") owning c-started; c-stopped falls into [Default Group].
const GROUPS_FIXTURE = {
    'GET /channelgroups': {
        list: {
            channelGroup: [
                {
                    '@version': '4.6.0', id: 'g-1', name: 'Demo Group', revision: 1,
                    description: 'A demo channel group',
                    channels: { channel: [{ id: 'c-started' }] }
                }
            ]
        }
    },
    // bulkUpdate target (New Group / Assign To Group / Delete Group) — accept + no-op.
    'POST /channelgroups/_bulkUpdate': true
};

// The stock channels with Demo Stopped disabled (Demo Started stays enabled).
const STOPPED_DISABLED_CHANNELS = { list: { channel: [
    { '@version': '4.6.0', id: 'c-started', name: 'Demo Started', revision: 1,
        exportData: { metadata: { enabled: true } } },
    { '@version': '4.6.0', id: 'c-stopped', name: 'Demo Stopped', revision: 1,
        exportData: { metadata: { enabled: false } } }
] } };

async function gotoChannels(page: any) {
    await page.goto('/');
    await page.getByRole('button', { name: 'Channels', exact: true }).click();
    await expect(page).toHaveURL(/\/channels/);
}

test.describe('Channels React view', () => {
    test.beforeEach(async ({ page }) => {
        await mockEngine(page, GROUPS_FIXTURE);
    });

    test('renders the grouped channel tree with a real group and the Default Group', async ({ page }) => {
        await gotoChannels(page);

        // Both groups render as bracketed group rows (the tree, not a flat list).
        await expect(page.getByRole('gridcell', { name: '[Demo Group]', exact: true })).toBeVisible();
        await expect(page.getByRole('gridcell', { name: '[Default Group]', exact: true })).toBeVisible();

        // The member channels are listed under their groups.
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await expect(page.getByText('Demo Stopped', { exact: true })).toBeVisible();

        // The bottom counts bar reports groups / channels / enabled.
        await expect(page.locator('.filterbar .counts')).toHaveText('2 Groups, 2 Channels, 2 Enabled');
    });

    test('keeps successfully loaded channels visible when an auxiliary load fails', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /channels/statuses': { __status: 500, body: { error: 'status service unavailable' } }
        });
        await gotoChannels(page);

        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await expect(page.getByText('Demo Stopped', { exact: true })).toBeVisible();
        await expect(page.locator('.view-body [role="alert"]')).toContainText('status service unavailable');
    });

    test('twisty collapses a group, hiding its channel rows', async ({ page }) => {
        await gotoChannels(page);
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();

        // The group rows each carry an expand/collapse twisty (expanded = ▾).
        const demoGroupRow = page.getByRole('row', { name: /\[Demo Group\]/ });
        await demoGroupRow.locator('.twisty').click();

        // Collapsing [Demo Group] removes its member channel from the tree, but the
        // ungrouped channel under [Default Group] stays.
        await expect(page.getByText('Demo Started', { exact: true })).toHaveCount(0);
        await expect(page.getByText('Demo Stopped', { exact: true })).toBeVisible();
    });

    test('selecting a channel reveals the selection-gated Channel Tasks', async ({ page }) => {
        await gotoChannels(page);

        // Nothing selected: the always-on tasks are present, the gated ones are not.
        await expect(page.getByRole('button', { name: 'New Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Delete Channel', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'View Messages', exact: true })).toHaveCount(0);

        // Click the channel row → single-selection tasks appear.
        await page.getByText('Demo Stopped', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Delete Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Clone Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Export Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'View Messages', exact: true })).toBeVisible();
        // Demo Stopped is enabled by default (metadata defaults true) → Disable shows.
        await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toBeVisible();
        // Assign To Group (Group Tasks pane) appears once a channel is selected.
        await expect(page.getByRole('button', { name: 'Assign To Group', exact: true })).toBeVisible();
    });

    test('selecting a real group reveals Group Tasks and the group-deploy buttons', async ({ page }) => {
        await gotoChannels(page);

        // New Group is always present; the real-group tasks are gated.
        await expect(page.getByRole('button', { name: 'New Group', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Edit Group Details', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Delete Group', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toHaveCount(0);

        // Click the [Demo Group] row (not its twisty) → real-group tasks appear.
        await page.getByRole('gridcell', { name: '[Demo Group]', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Edit Group Details', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Delete Group', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toBeVisible();
        // A group selection makes Deploy Channel deployable (acts on the group's channels).
        await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toBeVisible();
    });

    test('imports the full channels embedded in a Swing channel-group export', async ({ page }) => {
        await gotoChannels(page);

        const channelRequest = page.waitForRequest((request: any) => {
            const url = new URL(request.url());
            return request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(url.pathname);
        });
        const groupRequest = page.waitForRequest((request: any) => {
            const url = new URL(request.url());
            return request.method() === 'POST' && url.pathname === '/api/channelgroups/_bulkUpdate';
        });
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Group', exact: true }).click();
        await (await chooser).setFiles({
            name: 'imported-group.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`
                <channelGroup version="4.6.0">
                  <id>g-imported</id>
                  <name>Imported Group</name>
                  <revision>1</revision>
                  <description>Swing export</description>
                  <channels>
                    <channel version="4.6.0">
                      <id>c-imported</id>
                      <name>Imported Channel</name>
                      <revision>1</revision>
                    </channel>
                  </channels>
                </channelGroup>`)
        });

        const importedChannel = await channelRequest;
        expect(importedChannel.postData()).toContain('<id>c-imported</id>');
        expect(importedChannel.postData()).toContain('<name>Imported Channel</name>');

        const importedGroup = await groupRequest;
        expect(importedGroup.postData()).toContain('g-imported');
        expect(importedGroup.postData()).toContain('c-imported');
        await expect(page.getByText('Imported 1 group(s) from imported-group.xml', { exact: true })).toBeVisible();
    });

    test('consolidates a group\'s bundled libraries before importing any channel like Swing', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
            'POST /codeTemplateLibraries/_bulkUpdate': {
                codeTemplateLibrarySaveResult: { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} }
            }
        });
        const order: string[] = [];
        const bulkBodies: string[] = [];
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (request.method() === 'POST' && path === '/api/codeTemplateLibraries/_bulkUpdate') {
                order.push('libraries');
                bulkBodies.push(request.postData() || '');
            }
            if (request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(path)) order.push('channel');
        });
        await gotoChannels(page);

        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Group', exact: true }).click();
        await (await chooser).setFiles({
            name: 'libraries-group.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channelGroup version="4.6.0">
                <id>group-with-libraries</id><name>Group With Libraries</name><revision>1</revision>
                <channels>
                    <channel version="4.6.0"><id>group-channel-a</id><name>Group Channel A</name><revision>1</revision>
                        <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                            <id>group-library</id><name>Group Library</name><revision>1</revision>
                            <codeTemplates><codeTemplate version="4.6.0"><id>group-template-a</id><name>Template A</name><revision>0</revision>
                                <properties version="4.6.0"><type>FUNCTION</type><code>function a() {}</code></properties>
                            </codeTemplate></codeTemplates><includeNewChannels>false</includeNewChannels>
                            <enabledChannelIds/><disabledChannelIds/>
                        </codeTemplateLibrary></codeTemplateLibraries></exportData>
                    </channel>
                    <channel version="4.6.0"><id>group-channel-b</id><name>Group Channel B</name><revision>1</revision>
                        <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                            <id>group-library</id><name>Group Library</name><revision>1</revision>
                            <codeTemplates><codeTemplate version="4.6.0"><id>group-template-b</id><name>Template B</name><revision>0</revision>
                                <properties version="4.6.0"><type>FUNCTION</type><code>function b() {}</code></properties>
                            </codeTemplate></codeTemplates><includeNewChannels>false</includeNewChannels>
                            <enabledChannelIds/><disabledChannelIds/>
                        </codeTemplateLibrary></codeTemplateLibraries></exportData>
                    </channel>
                </channels>
            </channelGroup>`)
        });

        const dialog = page.getByRole('dialog', { name: 'Import Group' });
        await expect(dialog).toContainText('Group With Libraries');
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        await expect(page.getByText('Imported 1 group(s) from libraries-group.xml', { exact: true })).toBeVisible();

        expect(bulkBodies).toHaveLength(1);
        expect(order).toEqual(['libraries', 'channel', 'channel']);
        expect(bulkBodies[0]).toContain('group-channel-a');
        expect(bulkBodies[0]).toContain('group-channel-b');
        expect(bulkBodies[0]).toContain('group-template-a');
        expect(bulkBodies[0]).toContain('group-template-b');
    });

    test('does not import group channels when the consolidated library save fails', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
            'POST /codeTemplateLibraries/_bulkUpdate': {
                codeTemplateLibrarySaveResult: {
                    overrideNeeded: false,
                    librariesSuccess: false,
                    librariesCause: { detailMessage: 'library set rejected' },
                    codeTemplateResults: {}
                }
            }
        });
        let channelWrites = 0;
        let groupWrites = 0;
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(path)) channelWrites++;
            if (request.method() === 'POST' && path === '/api/channelgroups/_bulkUpdate') groupWrites++;
        });
        await gotoChannels(page);

        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Group', exact: true }).click();
        await (await chooser).setFiles({
            name: 'rejected-libraries-group.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channelGroup version="4.6.0"><id>rejected-group</id><name>Rejected Group</name>
                <channels><channel version="4.6.0"><id>rejected-channel</id><name>Rejected Channel</name><revision>1</revision>
                    <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                        <id>rejected-library</id><name>Rejected Library</name><revision>0</revision>
                        <codeTemplates/><includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/>
                    </codeTemplateLibrary></codeTemplateLibraries></exportData>
                </channel></channels></channelGroup>`)
        });

        const dialog = page.getByRole('dialog', { name: 'Import Group' });
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('library set rejected');
        expect(channelWrites).toBe(0);
        expect(groupWrites).toBe(0);
    });

    test('channel and group backups keep each channel’s shared tag and exact XML text', async ({ page }) => {
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        const tag = '<channelTag><id>tag-id</id><name>Shared</name></channelTag>';
        const external = '<channelTag reference="../../../../channel/exportData/channelTags/channelTag"/>';
        const local = '<connectionProperties class="java.util.Collections$SynchronizedMap" serialization="custom">'
            + '<java.util.Collections_-SynchronizedMap><default><m class="linked-hash-map"/>'
            + '<mutex class="java.util.Collections$SynchronizedMap" reference="../../.."/>'
            + '</default></java.util.Collections_-SynchronizedMap></connectionProperties>';
        const channel = (id: string, name: string, settings: string, channelTag: string, revision = 1) =>
            `<channel version="4.6.0"><id>${id}</id><name>${name}</name><revision>${revision}</revision><description>one&#13;two&amp;#31;</description>`
            + `<sourceConnector><properties>${settings}</properties></sourceConnector><exportData><channelTags>${channelTag}</channelTags></exportData></channel>`;
        const owner = channel('c-started', 'Demo Started', local, tag);
        const dependent = channel('c-stopped', 'Demo Stopped', '', external);
        const detailRequests: string[] = [];
        let ownerReads = 0;
        let detail: string | { __status: number; body: { message: string } } = '';
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /channelgroups': (request: { headers(): Record<string, string> }) => request.headers().accept?.includes('application/xml')
                ? '<list><channelGroup version="4.6.0"><id>g-1</id><name>Demo Group</name><channels><channel><id>c-started</id></channel></channels></channelGroup></list>'
                : GROUPS_FIXTURE['GET /channelgroups'],
            'GET /channels': '<list><channel>|__>==INVALID==<__|' + `<list>${owner}${dependent}</list>`,
            'GET /channels/c-started': () => { ownerReads++; return owner; },
            'GET /channels/c-stopped': (request: { url(): string }) => {
                detailRequests.push(new URL(request.url()).search);
                return detail;
            }
        });
        await gotoChannels(page);
        await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'yes' }));
        await page.getByRole('gridcell', { name: '[Default Group]', exact: true }).click();
        const exportGroup = page.getByRole('button', { name: 'Export Group', exact: true });
        const downloads: string[] = [];
        page.on('download', file => downloads.push(file.suggestedFilename()));
        const error = page.getByRole('dialog', { name: 'Error' });
        for (const [reply, message] of [
            [{ __status: 403, body: { message: 'Channel access denied' } }, 'Channel access denied'],
            [owner, 'The engine did not return a standalone copy of channel c-stopped.'],
            [channel('c-stopped', 'Demo Stopped', '', tag, 2), 'Channel c-stopped changed during export.']
        ] as const) {
            detail = reply;
            await exportGroup.click();
            await expect(error).toContainText(message);
            await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            expect(downloads).toEqual([]);
        }
        detail = channel('c-stopped', 'Demo Stopped', '', tag);

        const checkDependent = (xml: string) => {
            expect(xml).toContain('<id>c-stopped</id>');
            expect(xml).toContain(tag);
            expect(xml).not.toContain(external);
            expect(xml).toContain('one&#13;two&amp;#31;');
        };
        const single = page.waitForEvent('download');
        await exportGroup.click();
        const groupFile = await (await single).path();
        checkDependent(await readFile(groupFile, 'utf8'));

        for (const scope of ['groups', 'channels']) {
            const download = page.waitForEvent('download');
            if (scope === 'groups') {
                await page.getByRole('button', { name: 'Export All Groups', exact: true }).click();
            } else {
                await page.getByRole('gridcell', { name: 'Demo Stopped', exact: true }).click({ button: 'right' });
                await page.getByRole('menuitem', { name: 'Export All Channels', exact: true }).click();
            }
            const file = await (await download).path();
            const reader = new zipjs.ZipReader(new zipjs.BlobReader(new Blob([await readFile(file)])));
            const entries: any[] = await reader.getEntries();
            const data = await Promise.all(entries.map(entry => entry.getData(new zipjs.TextWriter()) as Promise<string>));
            checkDependent(data.find(xml => xml.includes('<id>c-stopped</id>'))!);
            expect(data.find(xml => xml.includes('<id>c-started</id>'))).toContain('reference="../../.."');
            await reader.close();
        }
        expect(detailRequests).toEqual(Array(6).fill('?includeCodeTemplateLibraries=true'));
        expect(ownerReads).toBe(0);

        // Import the downloaded group into an empty inventory using the public action.
        await mockEngine(page, { ...GROUPS_FIXTURE, 'GET /channels': '<list/>', 'PUT /channels/c-stopped': true });
        const save = page.waitForRequest(request => request.method() === 'PUT' && new URL(request.url()).pathname === '/api/channels/c-stopped');
        const picker = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Group', exact: true }).click();
        await (await picker).setFiles({ name: 'restored-group.xml', mimeType: 'application/xml', buffer: await readFile(groupFile) });
        checkDependent((await save).postData()!);
    });

    test('exports full associated channels for one group and all groups', async ({ page }) => {
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        let invalidTag = 'channel';
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /channelgroups': (request: any) => request.headers()['accept']?.includes('application/xml')
                ? `<list><channelGroup version="4.6.0"><id>g-1</id><name>Demo Group</name><revision>1</revision><description>A demo channel group</description><channels><channel version="4.6.0"><id>c-started</id><revision>1</revision></channel></channels></channelGroup></list>`
                : GROUPS_FIXTURE['GET /channelgroups'],
            'GET /channels': `<list>
                    <channel version="4.6.0"><id>c-started</id><nextMetaDataId>2</nextMetaDataId><name>Demo Started</name><revision>1</revision><sourceConnector><name>Source</name></sourceConnector><exportData><metadata><enabled>true</enabled></metadata></exportData></channel>
                    <channel version="4.6.0"><id>c-stopped</id><nextMetaDataId>2</nextMetaDataId><name>Demo Stopped</name><revision>1</revision><sourceConnector><name>Source</name></sourceConnector><exportData><metadata><enabled>true</enabled></metadata></exportData></channel>
                    <${invalidTag} version="4.6.0"><id>c-invalid</id><name>Broken Channel</name><revision>1</revision><missingExtension>custom-connector</missingExtension></${invalidTag}>
                  </list>`,
        });
        await gotoChannels(page);
        await page.getByRole('gridcell', { name: '[Demo Group]', exact: true }).click();

        const assertFullChannelExport = async (buttonName: string) => {
            const downloadPromise = page.waitForEvent('download');
            await page.getByRole('button', { name: buttonName, exact: true }).click();
            const download = await downloadPromise;
            const file = await download.path();
            let xml: string;
            if (buttonName === 'Export All Groups') {
                expect(download.suggestedFilename()).toBe('channel-groups.zip');
                const reader = new zipjs.ZipReader(new zipjs.BlobReader(new Blob([await readFile(file)])));
                const entries: any[] = await reader.getEntries();
                expect(entries).toHaveLength(2);
                const exported = await Promise.all(entries.map(entry => entry.getData(new zipjs.TextWriter())));
                xml = exported.find(value => value.includes('<id>g-1</id>')) || '';
                const defaultXml = exported.find(value => value.includes('<id>Default Group</id>')) || '';
                expect(defaultXml).toContain('<name>[Default Group]</name>');
                expect(defaultXml).toMatch(/<channels><channel[^>]*>[\s\S]*<id>c-stopped<\/id>/);
                expect(defaultXml).toContain('<id>c-invalid</id>');
                expect(defaultXml).toContain('<missingExtension>custom-connector</missingExtension>');
                expect(defaultXml).not.toContain('<id>c-started</id>');
                await reader.close();
            } else {
                xml = await readFile(file, 'utf8');
            }
            expect(xml).toContain('<id>g-1</id>');
            expect(xml).toMatch(/<channels><channel[^>]*>[\s\S]*<id>c-started<\/id>[\s\S]*<name>Demo Started<\/name>/);
            expect(xml).toContain('<sourceConnector><name>Source</name></sourceConnector>');
        };

        await assertFullChannelExport('Export Group');
        await assertFullChannelExport('Export All Groups');

        // Stock channel reads use the channel alias. The raw export path also
        // normalizes older XML carrying the fully qualified InvalidChannel tag.
        invalidTag = 'com.mirth.connect.model.InvalidChannel';
        const allChannelsDownload = page.waitForEvent('download');
        await page.getByRole('gridcell', { name: 'Demo Started', exact: true }).click({ button: 'right' });
        await page.getByRole('menu').getByText('Export All Channels', { exact: true }).click();
        const channelZip = await allChannelsDownload;
        expect(channelZip.suggestedFilename()).toBe('channels.zip');
        const channelReader = new zipjs.ZipReader(new zipjs.BlobReader(new Blob([await readFile(await channelZip.path())])));
        const channelEntries: any[] = await channelReader.getEntries();
        expect(channelEntries).toHaveLength(3);
        const exportedChannels = await Promise.all(channelEntries.map(entry => entry.getData(new zipjs.TextWriter())));
        const channelXml = exportedChannels[0];
        const invalidXml = exportedChannels.find(value => value.includes('<id>c-invalid</id>')) || '';
        await channelReader.close();
        expect(channelXml).toMatch(/^<channel[^>]*>/);
        expect(channelXml).not.toContain('<list>');
        expect(invalidXml).toMatch(/^<channel[^>]*>/);
        expect(invalidXml).toContain('<missingExtension>custom-connector</missingExtension>');
    });

    test('group export offers and includes linked code-template libraries like Swing', async ({ page }) => {
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [{
                id: 'linked-library', name: 'Linked Library', includeNewChannels: false,
                enabledChannelIds: { string: ['c-started'] }, disabledChannelIds: ''
            }] } },
            'GET /channelgroups': (request: any) => request.headers()['accept']?.includes('application/xml')
                ? '<list><channelGroup version="4.6.0"><id>g-1</id><name>Demo Group</name><channels><channel><id>c-started</id></channel></channels></channelGroup></list>'
                : GROUPS_FIXTURE['GET /channelgroups'],
            'GET /channels': { list: { channel: [
                { id: 'c-started', name: 'Demo Started', exportData: { codeTemplateLibraries: '' } },
                { id: 'c-stopped', name: 'Demo Stopped' }
            ] } },
            'GET /channels?channelId=c-started&includeCodeTemplateLibraries=true':
                '<list><channel version="4.6.0"><id>c-started</id><name>Demo Started</name><exportData><codeTemplateLibraries/></exportData></channel></list>'
        });
        await gotoChannels(page);
        await page.getByRole('gridcell', { name: '[Demo Group]', exact: true }).click();
        await page.getByRole('button', { name: 'Export Group', exact: true }).click();

        const dialog = page.getByRole('dialog', { name: 'Export Channel' });
        await expect(dialog.getByText('Linked Library', { exact: true })).toBeVisible();
        const channelRequest = page.waitForRequest(request => {
            const url = new URL(request.url());
            return request.method() === 'GET' && url.pathname === '/api/channels'
                && url.searchParams.get('includeCodeTemplateLibraries') === 'true';
        });
        const download = page.waitForEvent('download');
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        await channelRequest;
        await download;
    });

    test('exports without libraries when linked-library discovery is forbidden', async ({ page }) => {
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /codeTemplateLibraries': { __status: 403, body: { error: 'library view forbidden' } },
            'GET /channels/c-stopped': '<channel version="4.6.0"><id>c-stopped</id><name>Demo Stopped</name></channel>'
        });
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();

        const channelRequest = page.waitForRequest(request =>
            request.method() === 'GET' && new URL(request.url()).pathname === '/api/channels/c-stopped');
        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
        const request = await channelRequest;
        await download;

        expect(new URL(request.url()).searchParams.has('includeCodeTemplateLibraries')).toBe(false);
        await expect(page.getByText(/Could not check linked code template libraries\. Exporting without them\.\s+HTTP 403\. library view forbidden/)).toBeVisible();
    });

    test('imports Swing Default Group channels without persisting the reserved group', async ({ page }) => {
        await gotoChannels(page);
        let groupUpdate = false;
        page.on('request', request => {
            if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/channelgroups/_bulkUpdate') groupUpdate = true;
        });
        const channelRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(new URL(request.url()).pathname));
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Group', exact: true }).click();
        await (await chooser).setFiles({
            name: 'default-group.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channelGroup version="4.6.0">
                <id>Default Group</id><name>[Default Group]</name>
                <channels><channel version="4.6.0"><id>default-import</id><name>Default Import</name><revision>1</revision></channel></channels>
            </channelGroup>`)
        });

        expect((await channelRequest).postData() || '').toContain('<id>default-import</id>');
        await expect(page.getByText('Imported 1 group(s) from default-group.xml', { exact: true })).toBeVisible();
        expect(groupUpdate).toBe(false);
    });

    test('channel import preserves dependency links and remaps server-specific resource ids by name', async ({ page }) => {
        let graph = [{ dependentId: 'existing-dependent', dependencyId: 'existing-prerequisite' }];
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
            'PUT /server/channelDependencies': (req: any) => { graph = req.postDataJSON().set.channelDependency; return ''; },
            'GET /server/resources': { list: { directoryResourceProperties: [
                { id: 'resource-new', name: 'Shared Resource', type: 'Directory' },
                { id: 'resource-existing', name: 'Current Resource Name', type: 'Directory' }
            ] } }
        });
        await gotoChannels(page);

        const dependencyRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && new URL(request.url()).pathname === '/api/server/channelDependencies');
        const channelRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(new URL(request.url()).pathname));
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
        await (await chooser).setFiles({
            name: 'dependency-channel.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channel version="4.6.0">
                <id>imported-channel</id><name>Imported Dependency Channel</name><revision>4</revision>
                <properties><resourceIds class="linked-hash-map"><entry><string>resource-old</string><string>Shared Resource</string></entry></resourceIds></properties>
                <sourceConnector><properties><sourceConnectorProperties><resourceIds class="linked-hash-map"><entry><string>resource-existing</string><string>Stale Resource Name</string></entry></resourceIds></sourceConnectorProperties></properties></sourceConnector>
                <destinationConnectors><connector><properties><destinationConnectorProperties><resourceIds class="linked-hash-map"><entry><string>destination-resource-old</string><string>Shared Resource</string></entry></resourceIds></destinationConnectorProperties></properties></connector></destinationConnectors>
                <exportData><dependentIds><string>downstream</string></dependentIds><dependencyIds><string>upstream</string></dependencyIds></exportData>
            </channel>`)
        });

        expect((await dependencyRequest).postDataJSON()).toEqual({
            set: { channelDependency: [
                { dependentId: 'existing-dependent', dependencyId: 'existing-prerequisite' },
                { dependentId: 'downstream', dependencyId: 'imported-channel' },
                { dependentId: 'imported-channel', dependencyId: 'upstream' }
            ] }
        });
        const channelBody = (await channelRequest).postData() || '';
        expect(channelBody).toContain('<string>resource-new</string><string>Shared Resource</string>');
        expect(channelBody).toContain('<string>resource-existing</string><string>Current Resource Name</string>');
        expect(channelBody).not.toContain('resource-old');
        expect(channelBody).not.toContain('destination-resource-old');
        expect(channelBody).not.toContain('Stale Resource Name');
        expect(channelBody).not.toContain('<dependentIds>');
        expect(channelBody).not.toContain('<dependencyIds>');
    });

    test('channel import reports a dependency-save failure but still imports like Swing', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'PUT /server/channelDependencies': { __status: 500, body: { error: 'dependency write failed' } }
        });
        await gotoChannels(page);

        const channelRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(new URL(request.url()).pathname));
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
        await (await chooser).setFiles({
            name: 'dependency-failure.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channel version="4.6.0">
                <id>dependency-failure</id><name>Dependency Failure</name><revision>1</revision>
                <exportData><dependencyIds><string>upstream</string></dependencyIds></exportData>
            </channel>`)
        });

        const body = (await channelRequest).postData() || '';
        expect(body).toContain('<id>dependency-failure</id>');
        expect(body).not.toContain('<dependencyIds>');
        await expect(page.getByRole('dialog', { name: 'Error' })).toContainText('dependency write failed');
    });

    test('JSON channel bundles import libraries and templates in one bulk request', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'POST /codeTemplateLibraries/_bulkUpdate': {
                codeTemplateLibrarySaveResult: { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} }
            }
        });
        await gotoChannels(page);

        let legacyLibraryPut = false;
        page.on('request', request => {
            if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/codeTemplateLibraries') {
                legacyLibraryPut = true;
            }
        });
        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
        await (await chooser).setFiles({
            name: 'bundled-channel.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify({
                id: 'json-channel', name: 'JSON Channel', revision: 3,
                exportData: { codeTemplateLibraries: { codeTemplateLibrary: [{
                    '@version': '4.6.0', id: 'json-library', name: 'JSON Library', revision: 7,
                    codeTemplates: { codeTemplate: [{
                        '@version': '4.6.0', id: 'json-template', name: 'JSON Template', revision: 9,
                        properties: { '@version': '4.6.0', type: 'FUNCTION', code: 'return true;' }
                    }] }
                }] } }
            }))
        });

        const dialog = page.getByRole('dialog', { name: 'Import Channel' });
        await expect(dialog.getByRole('button', { name: 'Yes', exact: true })).toBeVisible();
        const bulkRequest = page.waitForRequest(request =>
            request.method() === 'POST' && new URL(request.url()).pathname === '/api/codeTemplateLibraries/_bulkUpdate');
        const channelRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(new URL(request.url()).pathname));
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        const body = (await bulkRequest).postData() || '';
        await channelRequest;
        expect(body).toContain('name="libraries"');
        expect(body).toContain('name="updatedCodeTemplates"');
        expect(body).toContain('"id":"json-template"');
        expect(body).toContain('"revision":0');
        expect(legacyLibraryPut).toBe(false);
    });

    test('XML channel bundles merge an existing library association in one bulk request like Swing', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'POST /codeTemplateLibraries/_bulkUpdate': {
                codeTemplateLibrarySaveResult: { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} }
            }
        });
        await gotoChannels(page);

        const chooser = page.waitForEvent('filechooser');
        await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
        await (await chooser).setFiles({
            name: 'library-channel.xml',
            mimeType: 'application/xml',
            buffer: Buffer.from(`<channel version="4.6.0">
                <id>xml-library-channel</id><name>XML Library Channel</name><revision>1</revision>
                <exportData><codeTemplateLibraries><codeTemplateLibrary version="4.6.0">
                    <id>lib-1</id><name>Demo Library</name><revision>1</revision>
                    <codeTemplates><codeTemplate version="4.6.0"><id>tpl-1</id></codeTemplate></codeTemplates>
                    <includeNewChannels>false</includeNewChannels><enabledChannelIds/><disabledChannelIds/>
                </codeTemplateLibrary></codeTemplateLibraries></exportData>
            </channel>`)
        });

        const dialog = page.getByRole('dialog', { name: 'Import Channel' });
        const bulkRequest = page.waitForRequest(request =>
            request.method() === 'POST' && new URL(request.url()).pathname === '/api/codeTemplateLibraries/_bulkUpdate');
        const channelRequest = page.waitForRequest(request =>
            request.method() === 'PUT' && /^\/api\/channels\/[^/]+$/.test(new URL(request.url()).pathname));
        await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
        await page.getByRole('dialog', { name: 'Import Library Conflict' })
            .getByRole('button', { name: 'Overwrite', exact: true }).click();

        const body = (await bulkRequest).postData() || '';
        await channelRequest;
        expect(body).toContain('"id":"lib-1"');
        expect(body).toContain('"enabledChannelIds":{"string":["xml-library-channel"]}');
        expect(body).toContain('name="updatedCodeTemplates"');
        expect(body).toContain('{"list":{"codeTemplate":[]}}');
    });

    test('Deploy Channel moves to the dashboard on success', async ({ page }) => {
        await mockEngine(page, { ...GROUPS_FIXTURE, 'POST /channels/_deploy': '' });
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard/);
    });

    test('Deploy Channel shows the new state on the dashboard without waiting for a poll (#77)', async ({ page }) => {
        let deployed = false;
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'POST /channels/_deploy?returnErrors=true': () => { deployed = true; return ''; },
            'GET /channels/statuses': () => ({ list: { dashboardStatus: SAMPLE_STATUSES.map((s: any) =>
                (deployed && s.channelId === 'c-stopped' ? { ...s, state: 'STARTED' } : s)) } }),
        });
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard/);
        await expect(page.getByRole('row').filter({ hasText: 'Demo Stopped' }).first()).toContainText('Started', { timeout: 3000 });
    });

    test('Deploy Channel warns and skips the disabled part of a mixed selection like Swing', async ({ page }) => {
        await mockEngine(page, { ...GROUPS_FIXTURE, 'GET /channels': STOPPED_DISABLED_CHANNELS, 'POST /channels/_deploy': '' });
        await gotoChannels(page);
        await page.getByText('Demo Started', { exact: true }).click();
        await page.getByText('Demo Stopped', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
        const deployRequest = page.waitForRequest(request =>
            request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_deploy');
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();

        await expect(page.getByText('Disabled channels will not be deployed.', { exact: true })).toBeVisible();
        const ids = (await deployRequest).postDataJSON()?.set?.string;
        expect(Array.isArray(ids) ? ids : [ids]).toEqual(['c-started']);
    });

    test('hides Deploy Channel when every selected channel is disabled, like Swing', async ({ page }) => {
        await mockEngine(page, { ...GROUPS_FIXTURE, 'GET /channels': STOPPED_DISABLED_CHANNELS });
        await gotoChannels(page);

        // Task pane: a disabled channel offers Enable, but neither Deploy nor Disable.
        await page.getByText('Demo Stopped', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Enable Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toHaveCount(0);

        // The row's context menu follows the same rule.
        await page.getByText('Demo Stopped', { exact: true }).click({ button: 'right' });
        const menu = page.getByRole('menu');
        await expect(menu.getByRole('menuitem', { name: 'Enable Channel', exact: true })).toBeVisible();
        await expect(menu.getByRole('menuitem', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
        await expect(menu.getByRole('menuitem', { name: 'Disable Channel', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);

        // A group whose only channel is disabled cannot deploy; one holding an
        // enabled channel can.
        await page.getByRole('gridcell', { name: '[Default Group]', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Enable Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
        await page.getByRole('gridcell', { name: '[Demo Group]', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toBeVisible();

        // An enabled channel keeps Deploy (and Disable, not Enable) in its menu.
        await page.getByText('Demo Started', { exact: true }).click({ button: 'right' });
        await expect(menu.getByRole('menuitem', { name: 'Deploy Channel', exact: true })).toBeVisible();
        await expect(menu.getByRole('menuitem', { name: 'Disable Channel', exact: true })).toBeVisible();
        await expect(menu.getByRole('menuitem', { name: 'Enable Channel', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
    });

    test('Channel view flattens the tree and drops Group Tasks; the Tags toggle hides or iconizes chips', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /server/channelTags': { set: { channelTag: [
                { id: 'tag-1', name: 'Inbound', channelIds: { string: ['c-started'] }, backgroundColor: { red: 200, green: 150, blue: 120, alpha: 255 } }
            ] } }
        });
        await gotoChannels(page);
        const startedRow = page.getByRole('row', { name: /Demo Started/ });
        const grouping = page.getByRole('radiogroup', { name: 'Row grouping' });
        const tagDisplay = page.getByRole('radiogroup', { name: 'Tag display' });

        // Group view by default: group rows, the Group Tasks pane, the tag as a named chip.
        await expect(page.getByRole('gridcell', { name: '[Demo Group]', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'New Group', exact: true })).toBeVisible();
        await expect(startedRow.locator('.tag', { hasText: 'Inbound' })).toBeVisible();
        await expect(page.locator('.filterbar .counts')).toHaveText('2 Groups, 2 Channels, 2 Enabled');

        // Channel view: a flat channel list — no group rows, no Group Tasks pane, no group count.
        await grouping.getByRole('radio', { name: 'Channel view' }).click();
        await expect(page.getByRole('gridcell', { name: '[Demo Group]', exact: true })).toHaveCount(0);
        await expect(page.getByRole('gridcell', { name: '[Default Group]', exact: true })).toHaveCount(0);
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await expect(page.getByText('Demo Stopped', { exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'New Group', exact: true })).toHaveCount(0);
        await expect(page.locator('.filterbar .counts')).toHaveText('2 Channels, 2 Enabled');

        // A selected channel keeps its channel tasks but has no group to be assigned to.
        await page.getByText('Demo Stopped', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Assign To Group', exact: true })).toHaveCount(0);
        await page.getByText('Demo Stopped', { exact: true }).click({ button: 'right' });
        const menu = page.getByRole('menu');
        await expect(menu.getByRole('menuitem', { name: 'Deploy Channel', exact: true })).toBeVisible();
        await expect(menu.getByRole('menuitem', { name: 'Move to Group…', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');

        // Tags: icons replace the named chip; Off removes it.
        await tagDisplay.getByRole('radio', { name: 'Icons' }).click();
        await expect(startedRow.locator('.tag', { hasText: 'Inbound' })).toHaveCount(0);
        await expect(startedRow.locator('[title="Inbound"]')).toBeVisible();
        await tagDisplay.getByRole('radio', { name: 'Off' }).click();
        await expect(startedRow.locator('[title="Inbound"]')).toHaveCount(0);
        await expect(startedRow.locator('.tag')).toHaveCount(0);

        // Both choices persist when the view is left and reopened.
        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard/);
        await page.getByRole('button', { name: 'Channels', exact: true }).click();
        await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
        await expect(page.getByRole('gridcell', { name: '[Demo Group]', exact: true })).toHaveCount(0);
        await expect(grouping.getByRole('radio', { name: 'Channel view' })).toHaveAttribute('aria-checked', 'true');
        await expect(tagDisplay.getByRole('radio', { name: 'Off' })).toHaveAttribute('aria-checked', 'true');
        await expect(startedRow.locator('.tag')).toHaveCount(0);

        // Group view restores the tree and its tasks.
        await grouping.getByRole('radio', { name: 'Group view' }).click();
        await expect(page.getByRole('gridcell', { name: '[Demo Group]', exact: true })).toBeVisible();
        await expect(page.getByRole('button', { name: 'New Group', exact: true })).toBeVisible();
    });

    test('Deploy Channel can include an enabled prerequisite through Swing\'s deploy dependency path', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'GET /server/channelDependencies': { set: { channelDependency: [
                { dependentId: 'c-stopped', dependencyId: 'c-started' }
            ] } },
            'POST /channels/_deploy': ''
        });
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();

        const dialog = page.getByRole('dialog', { name: 'Channel dependencies' });
        await expect(dialog.getByText('Demo Started', { exact: true })).toBeVisible();
        const deployRequest = page.waitForRequest(request =>
            request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/_deploy');
        await dialog.getByRole('button', { name: 'Include and deploy', exact: true }).click();
        const ids = ((await deployRequest).postDataJSON()?.set?.string || []).sort();
        expect(ids).toEqual(['c-started', 'c-stopped']);
    });

    test('a deploy failure shows the error detail modal and stays on Channels', async ({ page }) => {
        await mockEngine(page, {
            ...GROUPS_FIXTURE,
            'POST /channels/_deploy?returnErrors=true': { __status: 500, body: { error: 'compile failed' } },
        });
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();

        await expect(page.getByText('Channel Deployment Failed', { exact: true })).toBeVisible();
        await expect(page).toHaveURL(/\/channels/);
    });

    test('clicking empty space clears the selection and hides contextual tasks', async ({ page }) => {
        await gotoChannels(page);
        await page.getByText('Demo Stopped', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toBeVisible();

        // Click the empty grid area below the (short) tree → selection clears.
        const wrap = page.locator('.dt-wrap');
        const box = await wrap.boundingBox();
        await wrap.click({ position: { x: 8, y: box!.height - 8 } });
        await expect(page.getByRole('button', { name: 'Edit Channel', exact: true })).toHaveCount(0);
    });
});
