import { readFile } from 'node:fs/promises';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

test('filtered group actions target only matching channels and group export keeps hidden members', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    const groups = [
        { id: 'a', name: 'Group A', channels: { channel: [{ id: 'c-started' }, { id: 'hidden' }] } },
        { id: 'b', name: 'Group B', channels: { channel: { id: 'c-stopped' } } }
    ];
    let enabled = true;
    const channels = () => ['c-started', 'c-stopped', 'hidden'].map((id, i) => ({
        id, name: ['Demo Started', 'Demo Stopped', 'Unmatched'][i],
        revision: 1, exportData: { metadata: { enabled: id === 'hidden' || enabled } }
    }));
    const writes: string[][] = [];
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: groups } },
        'GET /channels': () => ({ list: { channel: channels() } }),
        'GET /channels/idsAndNames': { map: { entry: channels().map(c => ({ string: [c.id, c.name] })) } },
        'GET /codeTemplateLibraries': { list: null },
        'POST /channels/_deploy': '',
        'POST /channels/_setEnabled': (req: any) => {
            const form = new URLSearchParams(req.postData());
            writes.push([form.get('enabled')!, ...form.getAll('channelId').sort()]);
            return '';
        }
    });
    await page.goto('/channels');
    const first = page.getByRole('gridcell', { name: '[Group A]', exact: true });
    const second = page.getByRole('gridcell', { name: '[Group B]', exact: true });
    await first.click();
    await second.click({ modifiers: ['ControlOrMeta'] });
    await page.getByPlaceholder('Enter channel tag or name').fill('Demo');
    await expect(page.getByRole('gridcell', { name: 'Unmatched', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete Group', exact: true })).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Group', exact: true }).click();
    const reader = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(await readFile((await (await download).path())!)));
    try {
        const entries: any[] = await reader.getEntries();
        const xml = await entries.find(entry => entry.filename === 'Group A.xml').getData(new zipjs.TextWriter());
        expect(xml).toContain('<id>hidden</id>');
    } finally { await reader.close(); }
    const refresh = () => page.waitForResponse(response => new URL(response.url()).pathname === '/api/channelgroups');
    enabled = false;
    const disabled = refresh();
    await page.getByRole('button', { name: 'Disable Channel', exact: true }).click();
    await disabled;
    expect(writes).toEqual([['false', 'c-started', 'c-stopped']]);
    await expect(page.getByRole('button', { name: 'Deploy Channel', exact: true })).toHaveCount(0);
    await page.getByRole('gridcell', { name: 'Demo Started', exact: true }).click({ modifiers: ['ControlOrMeta'] });
    enabled = true;
    const reenabled = refresh();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await reenabled;
    expect(writes[1]).toEqual(['true', 'c-started', 'c-stopped']);
    const deployed = page.waitForRequest(request => new URL(request.url()).pathname === '/api/channels/_deploy');
    await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
    expect((await deployed).postDataJSON().set.string.sort()).toEqual(['c-started', 'c-stopped']);
});

test('multi-group deletion stages member moves and saves both removals once after a retry', async ({ page }) => {
    let groups: any[] = [
        { id: 'a', name: 'Group A', revision: 1, channels: { channel: { id: 'c-started' } } },
        { id: 'b', name: 'Group B', revision: 1, channels: { channel: { id: 'c-stopped' } } }
    ];
    let writes = 0;
    // Playwright's WebKit request body omits Blob parts. Read those same parts
    // in the page before fetch transmits the original, unchanged FormData.
    await page.addInitScript(() => {
        const send = window.fetch;
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const form = args[1]?.body;
            if (String(args[0]).includes('/channelgroups/_bulkUpdate') && form instanceof FormData) {
                const read = async (key: string) => JSON.parse(await (form.get(key) as Blob).text()).set;
                (window as any).__submittedGroupChanges = { kept: (await read('channelGroups')).channelGroup,
                    removed: (await read('removedChannelGroupIds')).string };
            }
            return send(...args);
        };
    });
    await mockEngine(page, {
        'GET /channelgroups': () => ({ list: { channelGroup: groups } }),
        'POST /channelgroups/_bulkUpdate': async (request: any) => {
            writes++;
            expect(new URL(request.url()).searchParams.get('override')).toBe('false');
            const { kept, removed } = await page.evaluate(() => (window as any).__submittedGroupChanges);
            expect(removed.sort()).toEqual(['a', 'b']);
            expect(kept.map((group: any) => group.id)).toEqual(['new']);
            if (writes === 1) return false;
            groups = kept;
            return true;
        }
    });
    await page.goto('/channels');
    const first = page.getByRole('gridcell', { name: '[Group A]', exact: true });
    const second = page.getByRole('gridcell', { name: '[Group B]', exact: true });
    const def = page.getByRole('gridcell', { name: '[Default Group]', exact: true });
    const del = page.getByRole('button', { name: 'Delete Group', exact: true });
    await first.click();
    await def.click({ modifiers: ['ControlOrMeta'] });
    await expect(del).toHaveCount(0);
    await def.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Delete Group', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await first.click();
    await page.getByText('Demo Started', { exact: true }).click({ modifiers: ['ControlOrMeta'] });
    await expect(del).toHaveCount(0);
    await first.click();
    await second.click({ modifiers: ['ControlOrMeta'] });
    await expect(del).toBeVisible();
    await second.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete Group', exact: true }).click();
    await expect(first).toHaveCount(0);
    await expect(second).toHaveCount(0);
    await expect(def).toBeVisible();
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    await expect(page.getByText('Demo Stopped', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export All Groups', exact: true })).toHaveCount(0);
    expect(writes).toBe(0);
    const save = page.getByRole('button', { name: 'Save Group Changes', exact: true });
    const unsaved = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await expect(unsaved.getByText('Would you like to save the channel groups?', { exact: true })).toBeVisible();
    await expect(unsaved.getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/channels$/);
    groups.push({ id: 'new', name: 'Added elsewhere', revision: 1 });
    await save.click();
    await expect(unsaved.getByText(/One or more channel groups have been modified/)).toHaveText(
        'One or more channel groups have been modified since you last refreshed.\nDo you want to overwrite the changes?');
    await unsaved.getByRole('button', { name: 'No', exact: true }).click();
    await expect(save).toBeVisible();
    expect(writes).toBe(1);
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(page.getByRole('gridcell', { name: '[Added elsewhere]', exact: true })).toBeVisible();
    expect(writes).toBe(2);
    await page.getByRole('gridcell', { name: '[Added elsewhere]', exact: true }).click();
    await del.click();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await unsaved.getByRole('button', { name: 'No', exact: true }).click();
    await expect(page.getByRole('gridcell', { name: '[Added elsewhere]', exact: true })).toBeVisible();
    await expect(save).toHaveCount(0);
    expect(writes).toBe(2);
});

test('Enable reports a bad connector form and enables only valid members of the group', async ({ page }) => {
    const writes: string[][] = [];
    let forbidden = true;
    const channels = [
        { id: 'valid', name: 'Valid', sourceConnector: { transportName: 'Channel Reader', properties: {} } },
        { id: 'invalid', name: 'Invalid', sourceConnector: { transportName: 'Database Reader', properties: { driver: '', url: '', select: '' } } }
    ].map(channel => ({ ...channel, revision: 1, exportData: { metadata: { enabled: false } } }));
    await mockEngine(page, {
        'GET /channels': { list: { channel: channels } },
        'GET /channelgroups': { list: { channelGroup: { id: 'both', name: 'Both', channels: { channel: channels.map(({ id }) => ({ id })) } } } },
        'POST /channels/_setEnabled': (request: any) => {
            writes.push(new URLSearchParams(request.postData()).getAll('channelId'));
            return forbidden ? { __status: 403, body: 'Forbidden' } : '';
        }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[Both]', exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(error).toContainText('The channel was not configured properly.');
    await expect(error).toContainText('Error in the form for connector "Database Reader".');
    expect(writes).toEqual([['valid']]);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    const writeError = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(writeError).toContainText('You are not authorized to perform this action.');
    await writeError.getByRole('button', { name: 'Close', exact: true }).last().click();
    forbidden = false;
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect(error).toContainText('Error in the form for connector "Database Reader".');
    expect(writes).toEqual([['valid'], ['valid']]);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
});

test('group delete and its pending save respect live task permissions', async ({ page }) => {
    let writes = 0;
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: { id: 'group', name: 'Restricted', revision: 1 } } },
        'POST /channelgroups/_bulkUpdate': () => { writes++; return true; }
    });
    await page.goto('/channels');
    const group = page.getByRole('gridcell', { name: '[Restricted]', exact: true });
    await expect(group).toBeVisible();
    await page.evaluate(async () => {
        const { platform } = await import(String('@oie/web-shell'));
        (window as any).deniedGroupTask = 'doDeleteGroup';
        platform.setAuthorizationController({ checkTask: (scope: string, task: string) =>
            scope !== 'channelGroup' || task !== (window as any).deniedGroupTask });
    });
    await group.click();
    await expect(page.getByRole('button', { name: 'Delete Group', exact: true })).toHaveCount(0);
    await group.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Delete Group', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { (window as any).deniedGroupTask = ''; });
    await group.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Delete Group', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save Group Changes', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(prompt.getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
    await page.evaluate(() => { (window as any).deniedGroupTask = 'doSaveGroups'; });
    await prompt.getByRole('button', { name: 'Yes', exact: true }).click();
    const denied = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(denied).toContainText('You are not authorized to perform this action.');
    await expect(denied).toContainText('Unable to save channel groups: Forbidden');
    await denied.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page).toHaveURL(/\/channels$/);
    await expect(group).toHaveCount(0);
    expect(writes).toBe(0);
    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
    await prompt.getByRole('button', { name: 'No' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(writes).toBe(0);
});

test('refused group overwrite shows Swing’s error and preserves the staged removal', async ({ page }) => {
    let writes = 0;
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: { id: 'one', name: 'One group', revision: 1 } } },
        'POST /channelgroups/_bulkUpdate': () => { writes++; return false; }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[One group]', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Group', exact: true }).click();
    const save = page.getByRole('button', { name: 'Save Group Changes', exact: true });
    await save.click();
    const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(conflict.getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error.getByText('Unable to save channel groups.', { exact: true })).toBeVisible();
    await error.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(save).toBeVisible();
    expect(writes).toBe(2);
});

test('a pending removal is saved before switching to the flat channel view', async ({ page }) => {
    let saved = false;
    await mockEngine(page, {
        'GET /channelgroups': () => ({ list: { channelGroup: saved ? [] : [{ id: 'one', name: 'One group', revision: 1 }] } }),
        'POST /channelgroups/_bulkUpdate': () => { saved = true; return true; }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[One group]', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Group', exact: true }).click();
    const flat = page.getByRole('radio', { name: 'Channel view' });
    await flat.click();
    const dialog = page.getByRole('dialog', { name: 'Select an Option' });
    await expect(dialog.getByText('You must save the channel group changes before continuing. Would you like to save now?', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'No', exact: true }).click();
    await expect(flat).not.toBeChecked();
    expect(saved).toBe(false);
    await flat.click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(saved).toBe(false);
    await expect(page.getByRole('button', { name: 'Save Group Changes', exact: true })).toBeVisible();
    await flat.click();
    await expect(dialog.getByRole('button', { name: 'Yes', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(flat).toBeChecked();
    expect(saved).toBe(true);
});

test('Enable resolves shared JMS settings and ignores a disabled destination’s invalid response transformer', async ({ page }) => {
    const saved: string[][] = [];
    const xml = `<list><channel><id>shared</id><name>Shared settings</name>
        <exportData><metadata><enabled>false</enabled></metadata></exportData><destinationConnectors>
        <connector><name>First</name><transportName>JMS Sender</transportName><enabled>true</enabled>
        <properties><useJndi>false</useJndi><connectionFactoryClass>Factory</connectionFactoryClass>
        <destinationName>queue</destinationName><template>message</template></properties></connector>
        <connector><name>Second</name><transportName>JMS Sender</transportName><enabled>true</enabled>
        <properties reference="../../connector/properties"/></connector>
        <connector><name>Disabled</name><transportName>JMS Sender</transportName><enabled>false</enabled>
        <responseTransformer><elements><com.mirth.connect.plugins.mapper.MapperStep><variable/>
        </com.mirth.connect.plugins.mapper.MapperStep></elements></responseTransformer></connector>
        </destinationConnectors></channel></list>`;
    await mockEngine(page, {
        'GET /channels': xml,
        'POST /channels/_setEnabled': (req: any) => { saved.push(new URLSearchParams(req.postData()).getAll('channelId')); return ''; }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: 'Shared settings', exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect.poll(() => saved).toEqual([['shared']]);
});

for (const webSupport of [true, false]) {
    test(`Enable ${webSupport ? 'rejects malformed active transport scripts' : 'continues when transport script validation is unavailable'}`, async ({ page }) => {
        const reader = CASES.find(connector => connector.name === 'JavaScript Reader')!;
        const writer = CASES.find(connector => connector.name === 'JavaScript Writer')!;
        const channel = makeChannel('script-enable', {
            source: { transportName: reader.name, properties: { ...reader.properties(), script: 'readSomething(' } },
            destination: { transportName: writer.name, properties: { ...writer.properties(), script: 'writeSomething(' } }
        });
        const [first] = channel.destinationConnectors.connector;
        channel.destinationConnectors.connector.push({
            ...structuredClone(first), name: 'Disabled Writer', metaDataId: 2, enabled: false,
            properties: { ...structuredClone(first.properties), script: 'disabledWriter(' }
        });
        channel.nextMetaDataId = 3;
        channel.exportData = { metadata: { enabled: false } };
        for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) channel[key] = '';
        const scripts: string[] = [];
        const writes: string[][] = [];
        await mockEngine(page, {
            'GET /webplugins': { __status: 404 },
            'GET /extensions/websupport/webplugins': webSupport ? [] : { __status: 404 },
            'GET /channels': { list: { channel } },
            'POST /extensions/websupport/javascript/_validate': (request: any) => {
                const script = request.postData();
                scripts.push(script);
                return { error: `Invalid script: ${script}` };
            },
            'POST /channels/_setEnabled': (request: any) => {
                writes.push(new URLSearchParams(request.postData()).getAll('channelId'));
                return '';
            }
        });
        await page.goto('/channels');
        if (!webSupport) {
            const warning = page.getByRole('dialog').filter({ hasText: 'The Web Support plugin is not installed' });
            await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
        }
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click();
        await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
        const errors = page.getByRole('dialog', { name: 'Error(s)', exact: true });
        if (webSupport) {
            await expect.poll(() => ({ scripts, writes })).toEqual({ scripts: ['readSomething(', 'writeSomething('], writes: [] });
            await expect(errors).toContainText(/JavaScript Reader[^]*Invalid script: readSomething\(/);
            await expect(errors).toContainText(/JavaScript Writer[^]*Invalid script: writeSomething\(/);
        } else {
            await expect.poll(() => writes).toEqual([[channel.id]]);
            expect(scripts).toEqual([]);
            await expect(errors).toHaveCount(0);
        }
    });
}

test('Enable validates the active settings of the registered HTTP Authentication panel', async ({ page }) => {
    const http = CASES.find(connector => connector.name === 'HTTP Listener')!;
    const authChannel = (id: string, authType: string, className: string, fields: Record<string, unknown>) => makeChannel(id, {
        source: { transportName: http.name, properties: { ...http.properties(), pluginProperties: {
            ['com.mirth.connect.plugins.httpauth.' + className]: { '@version': '4.6.0', authType, ...fields }
        } } }
    });
    const basic = (id: string, fields: Record<string, unknown>) =>
        authChannel(id, 'BASIC', 'basic.BasicHttpAuthProperties', fields);
    const digest = (id: string, fields: Record<string, unknown>) =>
        authChannel(id, 'DIGEST', 'digest.DigestHttpAuthProperties', fields);
    const custom = (id: string, authenticatorClass: string) =>
        authChannel(id, 'CUSTOM', 'custom.CustomHttpAuthProperties', { authenticatorClass });
    const oauth = (id: string, locationKey: string, verificationURL: string) =>
        authChannel(id, 'OAUTH2_VERIFICATION', 'oauth2.OAuth2HttpAuthProperties', { tokenLocation: 'HEADER', locationKey, verificationURL });
    const verificationURL = 'https://auth.example.test/verify';
    const empty = { '@class': 'linked-hash-map' };
    const singleton = { ...empty, entry: { string: ['test-user', 'synthetic-password'] } };
    const unsupported = makeChannel('unsupported-transport');
    unsupported.sourceConnector.properties.pluginProperties = oauth('unused', '', '').sourceConnector.properties.pluginProperties;
    const valid = [
        makeChannel('no-auth-entry', { source: { transportName: http.name, properties: http.properties() } }),
        authChannel('auth-none', 'NONE', 'NoneHttpAuthProperties', {}),
        authChannel('auth-javascript', 'JAVASCRIPT', 'javascript.JavaScriptHttpAuthProperties', { script: '' }),
        basic('auth-table', { realm: '\u00a0', credentials: singleton, isUseCredentialsVariable: false, credentialsVariable: '' }),
        digest('auth-variable', { realm: 'Example', credentials: empty, isUseCredentialsVariable: true, credentialsVariable: '  ' }),
        custom('auth-custom-class', 'test.Authenticator'),
        oauth('auth-oauth', 'Authorization', verificationURL),
        unsupported
    ];
    const invalid = [
        basic('missing-realm', { realm: '\u2000', credentials: singleton, isUseCredentialsVariable: false }),
        basic('missing-table', { realm: 'Example', credentials: empty, isUseCredentialsVariable: false, credentialsVariable: 'inactive' }),
        digest('missing-variable', { realm: 'Example', credentials: singleton, isUseCredentialsVariable: true, credentialsVariable: '' }),
        custom('missing-class', '  '),
        oauth('missing-token-field', '', verificationURL),
        oauth('missing-verification-url', 'Authorization', '')
    ];
    const channels = [...valid, ...invalid];
    for (const channel of channels) {
        channel.exportData = { metadata: { enabled: false } };
        for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) channel[key] = '';
    }
    const group = { id: 'auth', name: 'Authentication Cases', channels: { channel: channels.map(channel => ({ id: channel.id })) } };
    const writes: string[][] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: channels } },
        'GET /channelgroups': { list: { channelGroup: group } },
        'POST /channels/_setEnabled': (request: any) => {
            writes.push(new URLSearchParams(request.postData()).getAll('channelId').sort());
            return '';
        }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[Authentication Cases]', exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect.poll(() => writes).toEqual([valid.map(channel => channel.id).sort()]);
    const errors = page.getByRole('dialog', { name: 'Error', exact: true });
    for (const channel of invalid) await expect(errors).toContainText(channel.name);
    await expect(errors).not.toContainText('synthetic-password');
});

test('Enable remains available when the optional HTTP Authentication panel is absent', async ({ page }) => {
    const http = CASES.find(connector => connector.name === 'HTTP Listener')!;
    const channel = makeChannel('auth-panel-absent', { source: { transportName: http.name, properties: {
        ...http.properties(), pluginProperties: {
            'com.mirth.connect.plugins.httpauth.oauth2.OAuth2HttpAuthProperties': {
                '@version': '4.6.0', authType: 'OAUTH2_VERIFICATION', tokenLocation: 'HEADER', locationKey: 'Authorization', verificationURL: ''
            }
        }
    } } });
    channel.exportData = { metadata: { enabled: false } };
    for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) channel[key] = '';
    const writes: string[][] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel } },
        'POST /channels/_setEnabled': (request: any) => {
            writes.push(new URLSearchParams(request.postData()).getAll('channelId'));
            return '';
        }
    });
    await page.route('**/webadmin/plugins.json', async route => {
        const response = await route.fetch();
        const manifests = await response.json();
        await route.fulfill({ response, json: manifests.filter((plugin: { id: string }) => plugin.id !== 'httpauth') });
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: channel.name, exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect.poll(() => writes).toEqual([[channel.id]]);
    await expect(page.getByRole('dialog', { name: 'Error(s)', exact: true })).toHaveCount(0);
});

test('Enable validates source threads and the active polling schedule', async ({ page }) => {
    const reader = CASES.find(connector => connector.name === 'File Reader')!;
    const pollChannel = (id: string, poll: Record<string, unknown>) => makeChannel(id, {
        source: { transportName: reader.name, properties: { ...reader.properties(), pollConnectorProperties: poll } }
    });
    const cron = (cronProperty: { expression: string } | { expression: string }[]) =>
        ({ pollingType: 'CRON', cronJobs: { cronProperty } });
    const activeTime = (startingHour: number, startingMinute: number, endingHour: number, endingMinute: number) =>
        ({ allDay: false, startingHour, startingMinute, endingHour, endingMinute });
    const allDaysExcluded = { weekly: true, inactiveDays: { boolean: [false, true, true, true, true, true, true, true] } };
    const interval = (advanced: Record<string, unknown>) =>
        ({ pollingType: 'INTERVAL', pollingFrequency: 5000, pollConnectorPropertiesAdvanced: advanced });
    const namedCron = { expression: '0 0 12 ? NOV-FEB FRI-MON 2027' };
    const badCron = { expression: '0 * * * *' };
    const invalidThreads = makeChannel('invalid-threads');
    invalidThreads.sourceConnector.properties.sourceConnectorProperties.processingThreads = 0;
    const defaultThreads = makeChannel('default-threads');
    delete defaultThreads.sourceConnector.properties.sourceConnectorProperties.processingThreads;
    defaultThreads.sourceConnector.properties.sourceConnectorProperties.queueBufferSize = 0;
    const legacyThreads = makeChannel('legacy-threads');
    legacyThreads.sourceConnector.properties.sourceConnectorProperties.processingThreads = '+0x2';
    const valid = [
        pollChannel('interval-first', { pollingType: 'INTERVAL', pollingFrequency: 1 }),
        pollChannel('interval-last', { pollingType: 'INTERVAL', pollingFrequency: 86_399_999 }),
        pollChannel('default-poll', { '@version': '4.6.0' }),
        pollChannel('legacy-poll', { pollingType: 'INTERVAL', pollingFrequency: '#2' }),
        pollChannel('time-mode', { pollingType: 'TIME', pollingFrequency: 0, cronJobs: { cronProperty: badCron } }),
        pollChannel('last-time', {
            pollingType: 'TIME', pollingHour: 23, pollingMinute: 59, pollingFrequency: 86_400_000,
            pollConnectorPropertiesAdvanced: activeTime(13, 0, 13, 0)
        }),
        pollChannel('legacy-time', { pollingType: 'TIME', pollingHour: '#2', pollingMinute: '+0x2' }),
        pollChannel('same-hour-range', interval(activeTime(13, 0, 13, 30))),
        pollChannel('overnight-range', interval(activeTime(23, 0, 5, 0))),
        pollChannel('all-day', interval({ ...activeTime(13, 0, 13, 0), allDay: true })),
        pollChannel('monthly', interval({ ...allDaysExcluded, weekly: false, dayOfMonth: 2 })),
        pollChannel('cron-with-inactive-advanced-settings', {
            ...cron(namedCron), pollConnectorPropertiesAdvanced: { ...allDaysExcluded, ...activeTime(13, 0, 13, 0) }
        }),
        pollChannel('named-cron', cron(namedCron)),
        pollChannel('multiple-cron', cron([namedCron, { expression: '0 0 12 L-2W * ?' }])),
        defaultThreads, legacyThreads
    ];
    const invalid = [
        pollChannel('interval-zero', { pollingType: 'INTERVAL', pollingFrequency: 0 }),
        pollChannel('interval-day', { pollingType: 'INTERVAL', pollingFrequency: 86_400_000 }),
        pollChannel('invalid-hour', { pollingType: 'TIME', pollingHour: 25, pollingMinute: 0 }),
        pollChannel('invalid-minute', { pollingType: 'TIME', pollingHour: 12, pollingMinute: 60 }),
        pollChannel('negative-minute', { pollingType: 'TIME', pollingHour: 0, pollingMinute: -1 }),
        pollChannel('equal-range', interval(activeTime(13, 0, 13, 0))),
        pollChannel('reversed-range', interval(activeTime(13, 30, 13, 15))),
        pollChannel('no-interval-days', interval(allDaysExcluded)),
        pollChannel('no-time-days', { pollingType: 'TIME', pollConnectorPropertiesAdvanced: allDaysExcluded }),
        pollChannel('empty-cron', { pollingType: 'CRON' }),
        pollChannel('blank-cron', cron({ expression: '  ' })),
        pollChannel('invalid-cron', cron([namedCron, badCron])),
        invalidThreads
    ];
    const channels = [...valid, ...invalid];
    for (const channel of channels) {
        channel.exportData = { metadata: { enabled: false } };
        for (const key of ['preprocessingScript', 'postprocessingScript', 'deployScript', 'undeployScript']) channel[key] = '';
    }
    const group = { id: 'polls', name: 'Polling Cases', channels: { channel: channels.map(channel => ({ id: channel.id })) } };
    const writes: string[][] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: channels } },
        'GET /channelgroups': { list: { channelGroup: group } },
        'POST /channels/_setEnabled': (request: any) => {
            writes.push(new URLSearchParams(request.postData()).getAll('channelId').sort());
            return '';
        }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[Polling Cases]', exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect.poll(() => writes).toEqual([valid.map(channel => channel.id).sort()]);
    const errors = page.getByRole('dialog', { name: 'Error', exact: true });
    for (const channel of invalid) await expect(errors).toContainText(channel.name);
});

test('Enable validates the current source filter, nested mapper and destination response script before writing', async ({ page }) => {
    let writes = 0;
    const channel = { id: 'rules', name: 'Review forms', exportData: { metadata: { enabled: false } } };
    const stepType = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    const edited = {
        ...channel,
        sourceConnector: {
            name: 'Source',
            filter: { elements: { 'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule': { name: 'Filter', sequenceNumber: 0, field: '' } } },
            transformer: { elements: {
                'com.mirth.connect.model.IteratorStep': {
                    name: 'Iterator', properties: { indexVariable: 'i', children: {
                        'com.mirth.connect.plugins.mapper.MapperStep': { sequenceNumber: 0, name: 'Mapper', variable: '' }
                    } }
                },
                [stepType]: { sequenceNumber: 1, name: 'Compute', script: 'compute(' }
            } }
        },
        destinationConnectors: { connector: {
            name: 'Outbound', enabled: true,
            responseTransformer: { elements: { [stepType]: { sequenceNumber: 0, name: 'Response', script: 'broken(' } } }
        } }
    };
    await mockEngine(page, {
        'GET /channels': { list: { channel } },
        'GET /channels?channelId=rules': { list: { channel: edited } },
        'POST /javascript/_validate': (req: any) => ({ error: req.postData() === 'compute(' ? 'Invalid source script' : 'Invalid response script' }),
        'POST /channels/_setEnabled': () => { writes++; return ''; }
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: 'Review forms', exact: true }).click();
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    const errors = page.getByRole('dialog', { name: 'Error(s)', exact: true });
    await expect(errors).toContainText('The field cannot be blank.');
    await expect(errors).toContainText('The variable name cannot be blank.');
    await expect(errors).toContainText('response transformer step 0 ("Response")');
    await expect(errors).toContainText('Invalid source script');
    await expect(errors).toContainText('Invalid response script');
    expect(writes).toBe(0);
});
