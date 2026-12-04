import { readFile } from 'node:fs/promises';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import { DEFAULT_FIXTURES } from './fixtures.js';

const surfaces = [
    { name: 'alert list', path: '/alerts', select: 'Error Alert', task: 'Export Alert' },
    { name: 'all alerts', path: '/alerts', task: 'Export All Alerts' },
    { name: 'classic alert', path: '/alerts/al-1/edit', task: 'Export Alert' },
    { name: 'guided alert', path: '/alerts/al-1/guided', task: 'Export Alert' },
    { name: 'code template', path: '/code-templates', select: 'Trim Whitespace', task: 'Export Code Template' },
    { name: 'library', path: '/code-templates', select: 'Demo Library', task: 'Export Library' },
    { name: 'all libraries', path: '/code-templates', select: 'Demo Library', task: 'Export All Libraries', menu: true },
    { name: 'channel list', path: '/channels', select: 'Demo Started', task: 'Export Channel', written: 'Channel was written to chosen.xml.' },
    { name: 'all channels', path: '/channels', select: 'Demo Started', task: 'Export All Channels', menu: true, written: '2 files were written successfully to chosen.zip.' },
    { name: 'group', path: '/channels', select: '[Demo Group]', task: 'Export Group', written: 'Channel group was written to chosen.xml.' },
    { name: 'all groups', path: '/channels', select: '[Demo Group]', task: 'Export All Groups', written: '2 files were written successfully to chosen.zip.' },
    { name: 'classic channel XML', path: '/channels/c-started/edit', task: 'Export Channel', xml: 'channel', written: 'Channel was written to chosen.xml.' },
    { name: 'connector JSON', path: '/channels/c-started/edit', task: 'Export Connector', json: 'connector', destination: true },
    { name: 'transformer JSON', path: '/channels/c-started/transformer/0', task: 'Export Transformer', json: 'elements' },
];

for (const surface of surfaces) for (const outcome of ['success', 'failure', 'expiry']) {
    test(`${surface.name} export ${outcome === 'expiry' ? 'stops quietly after logout during the picker' : `preserves ${outcome} handling`}`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(outcome => {
            const probe: any = (window as any).editorExportProbe = { pickers: 0, writes: 0, closes: 0 };
            (window as any).showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => {
                probe.pickers++;
                await new Promise<void>(resolve => { probe.release = resolve; });
                return { name: 'chosen.' + suggestedName.split('.').at(-1), createWritable: async () => {
                    if (outcome === 'failure') throw new Error('synthetic file failure');
                    return {
                        write: async (blob: Blob) => { probe.writes++; probe.bytes = blob.size; probe.text = await blob.text(); },
                        close: async () => { probe.closes++; },
                        abort: async () => {},
                    };
                } };
            };
        }, outcome);
        const channel = makeChannel('c-started');
        channel.name = 'Demo Started';
        const alert = { '@version': '4.6.0', id: 'al-1', name: 'Error Alert', enabled: true,
            trigger: { '@class': 'defaultTrigger', regex: '', errorEventTypes: { errorEventType: ['ANY'] }, alertChannels: { newChannelSource: false, newChannelDestination: false } },
            actionGroups: { alertActionGroup: [{ actions: null, subject: '', template: '' }] }, properties: null };
        const group = { id: 'g-1', name: 'Demo Group', revision: 1, channels: { channel: [{ id: 'c-started' }] } };
        let xmlReads = 0;
        const xml = (request: any, value: string, otherwise: any) => {
            if (!request.headers().accept?.includes('application/xml')) return otherwise;
            xmlReads++;
            return value;
        };
        await mockEngine(page, {
            'GET /session-expiry-probe': { __status: 401 },
            'GET /alerts/al-1': (request: any) => xml(request, '<alertModel><id>al-1</id><name>Error Alert</name></alertModel>', { alertModel: alert }),
            'GET /alerts/al-2': (request: any) => xml(request, '<alertModel><id>al-2</id></alertModel>', { alertModel: { ...alert, id: 'al-2' } }),
            'GET /channels/c-started': (request: any) => xml(request, fixtureXml('channel', channel), { channel }),
            'GET /channels': (request: any) => xml(request, '<list><channel><id>c-started</id><name>Demo Started</name></channel><channel><id>c-stopped</id><name>Demo Stopped</name></channel></list>', DEFAULT_FIXTURES['GET /channels']),
            'GET /channelgroups': (request: any) => xml(request, '<list><channelGroup><id>g-1</id><name>Demo Group</name><channels><channel><id>c-started</id></channel></channels></channelGroup></list>', { list: { channelGroup: [group] } }),
            'GET /codeTemplateLibraries': (request: any) => xml(request, fixtureXml('list', DEFAULT_FIXTURES['GET /codeTemplateLibraries'].list), DEFAULT_FIXTURES['GET /codeTemplateLibraries']),
            'GET /codeTemplateLibraries/lib-1': (request: any) => xml(request, '<codeTemplateLibrary><id>lib-1</id></codeTemplateLibrary>', {}),
            'GET /codeTemplates/tpl-1': (request: any) => xml(request, '<codeTemplate><id>tpl-1</id></codeTemplate>', {}),
        });
        await page.goto(surface.path);
        if (surface.select) await page.getByText(surface.select, { exact: true }).first().click({ button: surface.menu ? 'right' : 'left' });
        if (surface.destination) {
            await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
            await page.getByRole('cell', { name: 'Channel Writer', exact: true }).click();
        }
        if (surface.menu) await page.getByRole('menu').getByText(surface.task, { exact: true }).click();
        else await page.getByRole('button', { name: surface.task, exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as any).editorExportProbe.pickers)).toBe(1);
        const readsBefore = xmlReads;
        if (outcome === 'expiry') {
            await page.evaluate(async () => {
                const api = await import(String('/core/api.js'));
                await api.get('/session-expiry-probe').catch(() => {});
            });
            await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
        }
        await page.evaluate(() => (window as any).editorExportProbe.release());
        if (outcome === 'success') {
            await expect.poll(() => page.evaluate(() => (window as any).editorExportProbe.closes)).toBe(1);
            const saved = await page.evaluate(() => (window as any).editorExportProbe);
            expect(saved.writes).toBe(1);
            expect(saved.bytes).toBeGreaterThan(0);
            if (surface.json) expect(JSON.parse(saved.text)).toHaveProperty(surface.json);
            if (surface.xml) expect(saved.text).toContain('<channel');
            if (surface.written) {
                const information = page.getByRole('dialog', { name: 'Information', exact: true });
                await expect(information.getByText(surface.written, { exact: true })).toBeVisible();
                await information.getByRole('button', { name: 'OK', exact: true }).click();
            }
        } else if (outcome === 'failure') {
            const error = page.getByRole('dialog', { name: 'Error', exact: true });
            await expect(error).toContainText(surface.written ? 'File could not be written.' : 'synthetic file failure');
            if (surface.written) await error.getByRole('button', { name: 'OK', exact: true }).click();
        } else {
            await page.waitForTimeout(150);
            expect(xmlReads).toBe(readsBefore);
            expect(await page.evaluate(() => (window as any).editorExportProbe.writes)).toBe(0);
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect(page.locator('.toast-msg')).toHaveCount(0);
        }
        expect(errors).toEqual([]);
    });
}

for (const expired of [false, true]) {
    test(`channel export library lookup ${expired ? 'cannot start a picker after logout' : 'waits for explicit consent to omit libraries'}`, async ({ page }) => {
        await page.addInitScript(() => {
            const probe: any = (window as any).libraryExportProbe = { pickers: 0, writes: 0 };
            (window as any).showSaveFilePicker = async () => {
                probe.pickers++;
                return { createWritable: async () => ({
                    write: async () => { probe.writes++; }, close: async () => {}, abort: async () => {},
                }) };
            };
        });
        let held = false, released = false, reads = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        await mockEngine(page, {
            'GET /session-expiry-probe': { __status: 401 },
            'GET /codeTemplateLibraries': async () => {
                held = true; await gate; released = true;
                return { __status: 503, body: 'linked libraries unavailable' };
            },
            'GET /channels/c-started': () => { reads++; return '<channel><id>c-started</id></channel>'; },
        });
        try {
            await page.goto('/channels');
            await page.getByText('Demo Started', { exact: true }).click();
            await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
            await expect.poll(() => held).toBe(true);
            if (expired) {
                await page.evaluate(async () => {
                    const api = await import(String('/core/api.js'));
                    await api.get('/session-expiry-probe').catch(() => {});
                });
                await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
            }
            release();
            await expect.poll(() => released).toBe(true);
            if (expired) {
                await page.waitForTimeout(150);
                expect(await page.evaluate(() => (window as any).libraryExportProbe.pickers)).toBe(0);
                expect(reads).toBe(0);
                await expect(page.getByRole('dialog')).toHaveCount(0);
            } else {
                const dialog = page.getByRole('dialog', { name: 'Code template libraries unavailable' });
                await expect(dialog).toContainText(/HTTP 503\. "?linked libraries unavailable/);
                expect(await page.evaluate(() => (window as any).libraryExportProbe.pickers)).toBe(0);
                expect(reads).toBe(0);
                await dialog.getByRole('button', { name: 'Export without libraries' }).click();
                await expect.poll(() => page.evaluate(() => (window as any).libraryExportProbe.writes)).toBe(1);
                expect(reads).toBe(1);
            }
        } finally { release(); }
    });
}

test('classic editor exports its saved XML when another admin edits during the file chooser', async ({ page }) => {
    const writes: string[] = [];
    const saved = makeChannel('edited');
    let fail = true;
    await page.addInitScript(() => {
        const files: { name: string; text: string }[] = (window as any).exportedFiles = [];
        (window as any).showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => {
            await new Promise<void>(resolve => { (window as any).finishPicker = resolve; });
            return {
                createWritable: async () => ({
                    write: async (blob: Blob) => files.push({ name: suggestedName, text: await blob.text() }),
                    close: async () => {}
                })
            };
        };
    });
    await mockEngine(page, {
        'GET /channels/edited': () => fixtureXml('channel', saved),
        'PUT /channels/edited': (request: any) => {
            writes.push(request.postData());
            if (fail) return { __status: 503, body: 'temporary save failure' };
            Object.assign(saved, request.postDataJSON().channel);
            saved.description = 'Persisted channel XML';
            return true;
        }
    });
    await page.goto('/channels/edited/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    const name = page.locator('.view-body input[type=text]').first();
    await name.fill('New Name');
    const exportChannel = page.getByRole('button', { name: 'Export Channel', exact: true });
    const confirmation = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    const files = () => page.evaluate(() => (window as any).exportedFiles);
    await exportChannel.click();
    await expect(confirmation).toContainText('This channel has been modified. You must save the channel changes before you can export. Would you like to save them now?');
    await confirmation.getByRole('button', { name: 'No', exact: true }).click();
    expect(writes).toHaveLength(0);
    expect(await files()).toHaveLength(0);
    await exportChannel.click();
    await confirmation.getByRole('button', { name: 'Yes', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('temporary save failure');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(await files()).toHaveLength(0);
    fail = false;
    await exportChannel.click();
    await confirmation.getByRole('button', { name: 'Yes', exact: true }).click();
    await page.waitForFunction(() => typeof (window as any).finishPicker === 'function');
    saved.name = 'Other Admin';
    saved.description = 'Later changes';
    saved.revision++;
    await page.evaluate(() => (window as any).finishPicker());
    await expect.poll(files).toHaveLength(1);
    const [result] = await files();
    expect(result.name).toBe('New Name.xml');
    expect(result.text).toContain('<name>New Name</name>');
    expect(result.text).toContain('<description>Persisted channel XML</description>');
    expect(result.text).toContain('<revision>4</revision>');
    expect(result.text).not.toContain('Later changes');
    expect(writes).toHaveLength(2);
});

test('a different save receipt cannot replace the configuration the editor submitted', async ({ page }) => {
    const saved = makeChannel('overlap');
    await mockEngine(page, {
        'GET /channels/overlap': () => fixtureXml('channel', saved),
        'PUT /channels/overlap': () => {
            saved.name = 'Another save';
            saved.revision = 5;
            saved.exportData = { metadata: { userId: 8, lastModified: { time: 1 } } };
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/overlap/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.locator('.view-body input[type=text]').first().fill('My save');
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    const file = page.waitForEvent('download');
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    const downloaded = await file;
    expect(downloaded.suggestedFilename()).toBe('My save.xml');
    const xml = await readFile((await downloaded.path())!, 'utf8');
    expect(xml).toContain('<name>My save</name>');
    expect(xml).toContain('<revision>4</revision>');
    expect(xml).not.toContain('Another save');
});

test('export from a reopened channel preserves its enabled JMS sender aliases', async ({ page }) => {
    const sender = CASES.find(connector => connector.name === 'JMS Sender')!;
    const saved = makeChannel('aliased-jms', { destination: { transportName: sender.name, properties: sender.properties() } });
    const [first] = saved.destinationConnectors.connector;
    first.name = 'Independent Sender';
    const owner = { ...structuredClone(first), name: 'Shared Sender', metaDataId: 2 };
    owner.properties.destinationName = 'queue.shared';
    saved.destinationConnectors.connector.push(owner, {
        ...structuredClone(owner), name: 'Aliased Sender', metaDataId: 3,
        properties: { '@class': sender.class, '@reference': '../../connector[2]/properties' }
    });
    saved.nextMetaDataId = 4;
    saved.exportData = { metadata: { enabled: true } };
    let persisted = fixtureXml('channel', saved);
    const writes: { body: string; mediaType: string; override: string | null }[] = [];
    await mockEngine(page, {
        'GET /channels/aliased-jms': () => persisted,
        'PUT /channels/aliased-jms': (request: any) => {
            const body = request.postData();
            const mediaType = request.headers()['content-type'];
            writes.push({ body, mediaType, override: new URL(request.url()).searchParams.get('override') });
            persisted = mediaType === 'application/xml' ? body : fixtureXml('channel', request.postDataJSON().channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/aliased-jms/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByPlaceholder('Describe what this channel does…').fill('Updated description');
    const exportButton = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    const inspect = (xml: string) => page.evaluate(xml => {
        const doc = new DOMParser().parseFromString(xml, 'application/xml');
        const senders = [...doc.querySelectorAll('destinationConnectors > connector')];
        return {
            description: doc.querySelector('channel > description')?.textContent,
            enabled: doc.querySelector('exportData > metadata > enabled')?.textContent,
            senderEnabled: senders.map(connector => connector.querySelector('enabled')?.textContent),
            ownerQueue: senders[1]?.querySelector('properties > destinationName')?.textContent,
            ownerFactory: senders[1]?.querySelector('properties > connectionFactoryClass')?.textContent,
            aliasQueue: senders[2]?.querySelector('properties > destinationName')?.textContent,
            alias: senders[2]?.querySelector('properties')?.getAttribute('reference')
        };
    }, xml);
    await exportButton.click();
    const download = page.waitForEvent('download');
    await yes.click();
    await expect.poll(() => writes.length).toBe(1);
    const expected = {
        description: 'Updated description', enabled: 'true', senderEnabled: ['true', 'true', 'true'],
        ownerQueue: 'queue.shared', ownerFactory: owner.properties.connectionFactoryClass,
        aliasQueue: undefined, alias: '../../connector[2]/properties'
    };
    expect(await inspect(persisted)).toEqual(expected);
    expect(writes[0]).toMatchObject({ mediaType: 'application/xml', override: 'false' });
    expect(await inspect(await readFile((await (await download).path())!, 'utf8'))).toEqual(expected);

    await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
    await page.getByRole('row', { name: /Aliased Sender/ }).getByRole('cell', { name: sender.name, exact: true }).click();
    const destination = page.locator('[data-fkey="destinationName"]');
    await expect(destination).toHaveValue('queue.shared');
    await destination.fill('');
    await exportButton.click();
    await yes.click();
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('Error in the form for connector "JMS Sender".');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ mediaType: 'application/xml', override: 'false' });
    const disabled = { ...expected, enabled: 'false', aliasQueue: '', alias: null };
    expect(await inspect(persisted)).toEqual(disabled);
    const disabledDownload = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(await inspect(await readFile((await (await disabledDownload).path())!, 'utf8'))).toEqual(disabled);
});

test('export saves an invalid connector configuration disabled before reporting it', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'Database Reader')!;
    const saved = makeChannel('invalid-form', {
        source: { transportName: reader.name, properties: { ...reader.properties(), url: '' } }
    });
    let reject = true;
    const enabledWrites: boolean[] = [];
    await mockEngine(page, {
        'GET /channels/invalid-form': () => fixtureXml('channel', saved),
        'PUT /channels/invalid-form': (request: any) => {
            const submitted = request.postDataJSON().channel;
            enabledWrites.push(submitted.exportData.metadata.enabled);
            if (reject) return { __status: 503, body: 'write failed' };
            Object.assign(saved, submitted);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/invalid-form/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.locator('.view-body input[type=text]').first().fill('Needs repair');
    const exportButton = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await exportButton.click();
    await expect(yes).toBeVisible();
    await page.evaluate(async () => {
        const { platform } = await import(String('@oie/web-shell'));
        platform.setAuthorizationController({ checkTask: (group: string, task: string) => group !== 'channelEdit' || task !== 'doSaveChannel' });
    });
    await yes.click();
    const denied = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(denied).toContainText('You are not authorized to perform this action.');
    expect(enabledWrites).toEqual([]);
    await denied.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.evaluate(async () => (await import(String('@oie/web-shell'))).platform.setAuthorizationController(null));
    await exportButton.click();
    await yes.click();
    const failure = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(failure).toContainText('write failed');
    await expect(validation).toHaveCount(0);
    await failure.getByRole('button', { name: 'Close', exact: true }).last().click();
    reject = false;
    await exportButton.click();
    await yes.click();
    await expect(validation.getByText('There was an error in the validation of your channel.  It has been DISABLED and saved.  Before you can deploy you must fix the following error(s):', { exact: true })).toBeVisible();
    await expect(validation).toContainText('Error in the form for connector "Database Reader".');
    expect(enabledWrites).toEqual([false, false]);
    const download = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(xml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);
});

test('a clean editor exports its opened channel with the chosen library definitions', async ({ page }) => {
    const opened = makeChannel('opened');
    opened.exportData = { dependencyIds: { string: 'upstream' } };
    let catalogBodies = 0;
    const lib = { id: 'lib', name: 'Explicit library', enabledChannelIds: { string: 'opened' } };
    await mockEngine(page, {
        'GET /channels/opened': () => fixtureXml('channel', opened),
        'GET /codeTemplateLibraries': (request: any) => {
            if (new URL(request.url()).searchParams.get('includeCodeTemplates') !== 'true') return { list: { codeTemplateLibrary: lib } };
            catalogBodies++;
            return { list: { codeTemplateLibrary: { ...lib, codeTemplates: { codeTemplate: { id: 't', properties: { code: 'return 17;' } } } } } };
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/opened/edit');
    await expect(page.getByRole('button', { name: 'Export Channel', exact: true })).toBeVisible();
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'yes' }));
    opened.name = 'Subsequently renamed';
    const file = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    const downloaded = await file;
    expect(downloaded.suggestedFilename()).toBe('RT opened.xml');
    const xml = await readFile((await downloaded.path())!, 'utf8');
    expect(xml).toContain('<name>RT opened</name>');
    expect(xml).toContain('<dependencyIds><string>upstream</string></dependencyIds>');
    expect(xml).toContain('<code>return 17;</code>');
    expect(catalogBodies).toBe(1);
});

test('export saves a channel disabled when its only form error is a blank mapper variable', async ({ page }) => {
    const saved = makeChannel('blank-mapper');
    saved.sourceConnector.transformer.elements = {
        'com.mirth.connect.plugins.mapper.MapperStep': { name: 'Map field', sequenceNumber: 0, enabled: true, variable: '', mapping: 'msg' }
    };
    const enabled: boolean[] = [];
    await mockEngine(page, {
        'GET /channels/blank-mapper': () => fixtureXml('channel', saved),
        'PUT /channels/blank-mapper': (req: any) => {
            const channel = req.postDataJSON().channel;
            enabled.push(channel.exportData.metadata.enabled);
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/blank-mapper/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.locator('.view-body input[type=text]').first().fill('Missing mapping variable');
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('The variable name cannot be blank.');
    expect(enabled).toEqual([false]);
    const download = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(await readFile((await (await download).path())!, 'utf8')).toContain('<enabled>false</enabled>');
});

test('Export → Save disables a polling channel after its last Cron Job is removed without Web Support', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const saved = makeChannel('last-cron', { source: { transportName: reader.name, properties: reader.properties() } });
    const poll = saved.sourceConnector.properties.pollConnectorProperties;
    poll.pollingType = 'CRON';
    poll.cronJobs = { cronProperty: { expression: '0 0 12 ? * MON-FRI' } };
    saved.exportData = { metadata: { enabled: true } };
    const writes: { enabled: boolean; cronJobs: unknown }[] = [];
    await mockEngine(page, {
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 },
        'GET /channels/last-cron': () => fixtureXml('channel', saved),
        'PUT /channels/last-cron': (request: any) => {
            const channel = request.postDataJSON().channel;
            writes.push({
                enabled: channel.exportData.metadata.enabled,
                cronJobs: channel.sourceConnector.properties.pollConnectorProperties.cronJobs
            });
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/last-cron/edit');
    const warning = page.getByRole('dialog').filter({ hasText: 'The Web Support plugin is not installed' });
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const expression = page.getByPlaceholder('Cron expression (e.g. 0 */5 * ? * *)');
    await expect(expression).toHaveValue('0 0 12 ? * MON-FRI');
    await page.locator('.field').filter({ has: expression }).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(expression).toHaveCount(0);
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => writes).toEqual([{ enabled: false, cronJobs: null }]);
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('Add at least one Cron Job.');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(xml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);
});

test('Export → Save and Save Changes keep unrepresentable processing threads in the draft', async ({ page }) => {
    const saved = makeChannel('thread-range');
    saved.exportData = { metadata: { enabled: true } };
    const writes: number[] = [];
    await mockEngine(page, {
        'GET /channels/thread-range': () => fixtureXml('channel', saved),
        'PUT /channels/thread-range': (request: any) => {
            const channel = request.postDataJSON().channel;
            writes.push(channel.sourceConnector.properties.sourceConnectorProperties.processingThreads);
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/thread-range/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const threads = page.locator('.field:has(> label:text-is("Max Processing Threads")) input');
    const exportButton = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    const blocked = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
    let downloads = 0;
    page.on('download', () => { downloads++; });

    await threads.fill('1.5');
    await exportButton.click();
    await yes.click();
    await expect.poll(async () => ({ writes, blocked: await blocked.isVisible() })).toEqual({ writes: [], blocked: true });
    await expect(blocked).toContainText('Max Processing Threads must be a whole number');
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(threads).toHaveValue('1.5');

    await threads.fill('2147483648');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(blocked).toContainText('Max Processing Threads must be a whole number');
    expect(writes).toEqual([]);
    expect(downloads).toBe(0);
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(threads).toHaveValue('2147483648');

    await threads.fill('2147483647');
    await exportButton.click();
    const download = page.waitForEvent('download');
    await yes.click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(writes).toEqual([2147483647]);
    expect(xml).toContain('<processingThreads>2147483647</processingThreads>');
    expect(xml).toMatch(/<metadata>[^]*?<enabled>true<\/enabled>[^]*?<\/metadata>/);
});

test('Export → Save blocks oversized polling intervals while retaining the 24-hour warning', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const saved = makeChannel('poll-range', { source: { transportName: reader.name, properties: reader.properties() } });
    saved.exportData = { metadata: { enabled: true } };
    const writes: { enabled: boolean; frequency: number }[] = [];
    await mockEngine(page, {
        'GET /channels/poll-range': () => fixtureXml('channel', saved),
        'PUT /channels/poll-range': (request: any) => {
            const channel = request.postDataJSON().channel;
            writes.push({
                enabled: channel.exportData.metadata.enabled,
                frequency: channel.sourceConnector.properties.pollConnectorProperties.pollingFrequency
            });
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/poll-range/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const mode = page.locator('.field:has(> label:text-is("Schedule Type")) select');
    const frequency = page.locator('.field:has(> label:text-is("Polling Frequency"))');
    const interval = frequency.getByRole('spinbutton');
    const exportButton = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    const blocked = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await frequency.getByRole('combobox').selectOption('h');

    await interval.fill('720');
    await exportButton.click();
    await yes.click();
    await expect.poll(async () => ({ writes, blocked: await blocked.isVisible() })).toEqual({ writes: [], blocked: true });
    await expect(blocked).toContainText('Polling Frequency must be a whole number');
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(interval).toHaveValue('720');

    await interval.fill('1200');
    await mode.selectOption('TIME');
    await expect(interval).toHaveCount(0);
    await exportButton.click();
    await yes.click();
    await expect(blocked).toContainText('Polling Frequency must be a whole number');
    expect(writes).toEqual([]);
    expect(downloads).toBe(0);
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await mode.selectOption('INTERVAL');
    await expect(interval).toHaveValue('1200');

    await interval.fill('24');
    await exportButton.click();
    await yes.click();
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('Polling Frequency must be greater than zero and less than 24 hours.');
    expect(writes).toEqual([{ enabled: false, frequency: 86_400_000 }]);
    const download = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(xml).toContain('<pollingFrequency>86400000</pollingFrequency>');
    expect(xml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);
});

test('Export → Save preserves unrepresentable TIME fields and saves invalid clock times disabled', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const saved = makeChannel('time-range', { source: { transportName: reader.name, properties: reader.properties() } });
    saved.exportData = { metadata: { enabled: true } };
    const writes: { enabled: boolean; hour: number; minute: number }[] = [];
    await mockEngine(page, {
        'GET /channels/time-range': () => fixtureXml('channel', saved),
        'PUT /channels/time-range': (request: any) => {
            const channel = request.postDataJSON().channel;
            const poll = channel.sourceConnector.properties.pollConnectorProperties;
            writes.push({ enabled: channel.exportData.metadata.enabled, hour: poll.pollingHour, minute: poll.pollingMinute });
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/time-range/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    const mode = page.locator('.field:has(> label:text-is("Schedule Type")) select');
    const hour = page.locator('.field:has(> label:text-is("Hour (0-23)")) input');
    const minute = page.locator('.field:has(> label:text-is("Minute (0-59)")) input');
    const exportButton = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    const blocked = page.getByRole('dialog', { name: 'Cannot Save Channel', exact: true });
    let downloads = 0;
    page.on('download', () => { downloads++; });
    await mode.selectOption('TIME');
    await hour.fill('1.5');
    await exportButton.click();
    await yes.click();
    await expect.poll(async () => ({ writes, blocked: await blocked.isVisible() })).toEqual({ writes: [], blocked: true });
    await expect(blocked).toContainText('Polling Hour must be a whole number');
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(hour).toHaveValue('1.5');

    await hour.fill('25');
    await minute.fill('2147483648');
    await mode.selectOption('INTERVAL');
    await expect(minute).toHaveCount(0);
    await exportButton.click();
    await yes.click();
    await expect(blocked).toContainText('Polling Minute must be a whole number');
    expect(writes).toEqual([]);
    expect(downloads).toBe(0);
    await blocked.getByRole('button', { name: 'OK', exact: true }).click();
    await mode.selectOption('TIME');
    await expect(minute).toHaveValue('2147483648');

    await minute.fill('59');
    await exportButton.click();
    await yes.click();
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('Polling Time must use an hour from 0 to 23 and a minute from 0 to 59.');
    expect(writes).toEqual([{ enabled: false, hour: 25, minute: 59 }]);
    const disabledDownload = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const disabledXml = await readFile((await (await disabledDownload).path())!, 'utf8');
    expect(disabledXml).toContain('<pollingHour>25</pollingHour>');
    expect(disabledXml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);

    await hour.fill('23');
    await exportButton.click();
    const corrected = page.waitForEvent('download');
    await yes.click();
    expect(await readFile((await (await corrected).path())!, 'utf8')).toContain('<pollingHour>23</pollingHour>');
    expect(writes[1]).toEqual({ enabled: false, hour: 23, minute: 59 });
    await expect(validation).toHaveCount(0);
});

test('Export → Save validates the Active Time and weekly days configured in the source form', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const saved = makeChannel('advanced-poll', { source: { transportName: reader.name, properties: reader.properties() } });
    saved.exportData = { metadata: { enabled: true } };
    const writes: boolean[] = [];
    await mockEngine(page, {
        'GET /channels/advanced-poll': () => fixtureXml('channel', saved),
        'PUT /channels/advanced-poll': (request: any) => {
            const channel = request.postDataJSON().channel;
            writes.push(channel.exportData.metadata.enabled);
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/advanced-poll/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('button', { name: 'Advanced Settings', exact: true }).click();
    await page.getByRole('radio', { name: 'Range', exact: true }).check();
    const range = page.locator('.field:has(> label:text-is("Time Range (Start - End, H:M 24h)")) input');
    await expect(range.nth(0)).toHaveValue('8');
    await range.nth(2).fill('8');
    for (const day of ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']) {
        await page.getByTitle(day, { exact: true }).getByRole('checkbox').uncheck();
    }
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => writes).toEqual([false]);
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText('Select at least one active day of the week.');
    await expect(validation).toContainText('Within the same hour, Active Time must end after it starts.');
    const download = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(xml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);
});

test('Export → Save validates the active HTTP Authentication form and accepts a corrected mode', async ({ page }) => {
    const http = CASES.find(connector => connector.name === 'HTTP Listener')!;
    const saved = makeChannel('http-auth', { source: { transportName: http.name, properties: http.properties() } });
    saved.exportData = { metadata: { enabled: true } };
    for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) saved[key] = '';
    const writes: any[] = [];
    await mockEngine(page, {
        'GET /channels/http-auth': () => fixtureXml('channel', saved),
        'PUT /channels/http-auth': (request: any) => {
            const channel = request.postDataJSON().channel;
            writes.push(channel);
            Object.assign(saved, channel);
            return true;
        }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels/http-auth/edit');
    await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
    const source = page.getByRole('tab', { name: 'Source', exact: true });
    await source.click();
    const authType = page.locator('.field:has(> label:text-is("Authentication Type")) select');
    await authType.selectOption('OAUTH2_VERIFICATION');
    await page.locator('.cform-label:text-is("Token Field Name:") + .cform-control input').fill('');
    const exportChannel = page.getByRole('button', { name: 'Export Channel', exact: true });
    const yes = page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true });
    await exportChannel.click();
    await yes.click();
    const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(validation).toContainText(/HTTP Listener[^]*Authentication[^]*Token Field Name/);
    await expect(validation).toContainText('Verification URL');
    expect(writes.map(channel => channel.exportData.metadata.enabled)).toEqual([false]);
    const oauthClass = 'com.mirth.connect.plugins.httpauth.oauth2.OAuth2HttpAuthProperties';
    expect(writes[0].sourceConnector.properties.pluginProperties[oauthClass]).toMatchObject({
        authType: 'OAUTH2_VERIFICATION', locationKey: '', verificationURL: ''
    });
    const disabled = page.waitForEvent('download');
    await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
    const disabledXml = await readFile((await (await disabled).path())!, 'utf8');
    expect(disabledXml).toContain('<authType>OAUTH2_VERIFICATION</authType>');
    expect(disabledXml).toMatch(/<metadata>[^]*?<enabled>false<\/enabled>[^]*?<\/metadata>/);

    await authType.selectOption('BASIC');
    await page.getByRole('radio', { name: 'Variable', exact: true }).check();
    await page.locator('.cform-label:text-is("Credentials Variable:") + .cform-control input').fill('authCredentials');
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
    await exportChannel.click();
    const corrected = page.waitForEvent('download');
    await yes.click();
    const correctedXml = await readFile((await (await corrected).path())!, 'utf8');
    await expect(validation).toHaveCount(0);
    expect(writes.map(channel => channel.exportData.metadata.enabled)).toEqual([false, true]);
    expect(writes[1].sourceConnector.properties.pluginProperties).not.toHaveProperty([oauthClass]);
    expect(correctedXml).toContain('<authType>BASIC</authType>');
    expect(correctedXml).toContain('<credentialsVariable>authCredentials</credentialsVariable>');
    expect(correctedXml).toMatch(/<metadata>[^]*?<enabled>true<\/enabled>[^]*?<\/metadata>/);
});

for (const settings of [
    { label: 'active', readerScript: true, updateMode: 3, writerScript: true, compiled: ['readRows(', 'afterUpdate(', 'writeRows('] },
    { label: 'inactive update and SQL', readerScript: true, updateMode: 1, writerScript: false, compiled: ['return [];'] },
    { label: 'inactive reader and writer SQL', readerScript: false, updateMode: 3, writerScript: false, compiled: [] }
]) {
    test(`Export → Save validates JDBC transport fields in ${settings.label} mode`, async ({ page }) => {
        const reader = CASES.find(connector => connector.name === 'Database Reader')!;
        const writer = CASES.find(connector => connector.name === 'Database Writer')!;
        const invalid = settings.label === 'active';
        const saved = makeChannel('jdbc-scripts', {
            source: { transportName: reader.name, properties: {
                ...reader.properties(), useScript: settings.readerScript, updateMode: settings.updateMode,
                select: invalid ? 'readRows(' : settings.readerScript ? 'return [];' : 'SELECT id FROM inbound',
                update: settings.readerScript ? 'afterUpdate(' : 'UPDATE inbound SET processed = 1'
            } },
            destination: { transportName: writer.name, properties: {
                ...writer.properties(), useScript: settings.writerScript,
                query: settings.writerScript ? 'writeRows(' : 'INSERT INTO outbound VALUES (1)'
            } }
        });
        saved.exportData = { metadata: { enabled: true } };
        for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) saved[key] = '';
        const scripts: string[] = [];
        const writes: boolean[] = [];
        await mockEngine(page, {
            'GET /channels/jdbc-scripts': () => fixtureXml('channel', saved),
            'POST /javascript/_validate': (request: any) => {
                const script = request.postData();
                scripts.push(script);
                return { error: script === 'return [];' ? null : `Invalid script: ${script}` };
            },
            'PUT /channels/jdbc-scripts': (request: any) => {
                const channel = request.postDataJSON().channel;
                writes.push(channel.exportData.metadata.enabled);
                Object.assign(saved, channel);
                return true;
            }
        });
        await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
        await page.goto('/channels/jdbc-scripts/edit');
        await page.evaluate(async () => (await import(String('/core/prefs.js'))).setPrefs({ exportLibrariesWithChannels: 'no' }));
        await page.getByPlaceholder('Describe what this channel does…').fill('Edited description');
        await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
        const download = page.waitForEvent('download');
        await page.getByRole('dialog', { name: 'Select an Option' }).getByRole('button', { name: 'Yes', exact: true }).click();
        await expect.poll(() => writes).toEqual([!invalid]);
        expect(scripts).toEqual(settings.compiled);
        const validation = page.getByRole('dialog', { name: 'Error(s)', exact: true });
        if (invalid) {
            await expect(validation).toContainText(/Database Reader[^]*Invalid script: readRows\(/);
            await expect(validation).toContainText(/On-Update JavaScript[^]*Invalid script: afterUpdate\(/);
            await expect(validation).toContainText(/Database Writer[^]*Invalid script: writeRows\(/);
            await validation.getByRole('button', { name: 'Close', exact: true }).last().click();
        } else {
            await expect(validation).toHaveCount(0);
        }
        const xml = await readFile((await (await download).path())!, 'utf8');
        expect(xml).toMatch(new RegExp(`<metadata>[^]*?<enabled>${!invalid}</enabled>[^]*?</metadata>`));
    });
}
