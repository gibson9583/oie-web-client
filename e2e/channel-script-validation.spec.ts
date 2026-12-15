import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const syntaxError = 'Error on line 1: syntax error.';
const enableBeforeDeploy = 'Enable and save the channel before deploying.';
const compilerOffline = { __status: 503, body: { error: 'Compiler offline' } };
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const warning = (page: Page) => dialog(page, 'Warning');
const enabledWriteId = (request: Request) => new URL(request.url()).pathname.split('/').at(-3);
const close = (modal: Locator) => button(modal, 'Close').last().click();
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true });
const channelRow = (page: Page, name: string) => page.getByRole('row').filter({ has: cell(page, name) });
const channelNameInput = (page: Page) => page.locator('.view-body input').first();
const enabledCheckbox = (page: Page) => page.getByRole('checkbox', { name: 'Enabled', exact: true });
const validate = (request: Request) => ({ error: request.postData() === invalidScript ? syntaxError : null });

function gate() {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    let started = false;
    return {
        open,
        get started() { return started; },
        hold: () => { started = true; return wait; }
    };
}

async function withHeldResponses(gates: ReturnType<typeof gate>[], run: () => Promise<void>) {
    try {
        await run();
    } finally {
        for (const gate of gates) gate.open();
    }
}

function holdScriptValidation(script: string, pending: ReturnType<typeof gate>, error: string | null = null) {
    return async (request: Request) => {
        if (request.postData() !== script) return { error: null };
        await pending.hold();
        return { error };
    };
}

function channelFixture(id: string, enabled: boolean, userId?: number) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: userId == null ? { enabled } : { enabled, userId } };
    return channel;
}

function invalidPlaceholder(channel: ReturnType<typeof makeChannel>) {
    const { '@version': version, id, name, revision, exportData } = channel;
    return {
        '@version': version, id, name, revision, exportData,
        description: 'This channel is invalid. Verify all required extensions are loaded correctly.',
        nextMetaDataId: 1,
        sourceConnector: { filter: {}, transformer: {} },
        destinationConnectors: null
    };
}

function channelReads(channels: ReturnType<typeof makeChannel>[]) {
    const find = (id: string) => channels.find(channel => channel.id === id);
    let listReads = 0;
    return {
        find,
        get listReads() { return listReads; },
        routes: {
            'GET /channels': () => { listReads++; return { list: { channel: channels } }; },
            'GET /channels/*': (request: Request) => ({ channel: find(new URL(request.url()).pathname.split('/').at(-1)!) })
        }
    };
}

function channelList(channels: ReturnType<typeof makeChannel>[], pendingDisables: Record<string, ReturnType<typeof gate>> = {}) {
    const { find, routes } = channelReads(channels);
    const writes: string[] = [];
    const updateEnabled = async (request: Request) => {
        const id = enabledWriteId(request)!;
        const enabled = new URL(request.url()).pathname.endsWith('/true');
        find(id).exportData.metadata.enabled = enabled;
        writes.push(`${id}=${enabled}`);
        if (!enabled) await pendingDisables[id]?.hold();
        return '';
    };
    return { writes, routes: { ...routes, 'POST /channels/*/enabled/*': updateEnabled } };
}

function mockChannels(page: Page, channels: ReturnType<typeof makeChannel>[], overrides: Record<string, unknown>) {
    return mockEngine(page, { ...channelReads(channels).routes, ...overrides });
}

function holdChannelDisable(routes: ReturnType<typeof channelList>['routes'], id: string, pending: ReturnType<typeof gate>) {
    return async (request: Request) => {
        if (new URL(request.url()).pathname.endsWith(`/${id}/enabled/false`)) await pending.hold();
        return routes['POST /channels/*/enabled/*'](request);
    };
}

function editorFixture(channel: ReturnType<typeof makeChannel>) {
    const path = `/channels/${channel.id}`;
    const enabledWrites: boolean[] = [];
    let deploys = 0;
    const save = (request: Request) => {
        channel = request.postDataJSON().channel;
        enabledWrites.push(channel.exportData.metadata.enabled);
        return true;
    };
    const deploy = () => { deploys++; return ''; };
    return {
        get channel() { return channel; },
        get deploys() { return deploys; },
        enabledWrites, save, deploy,
        routes: { [`GET ${path}`]: () => ({ channel }), [`PUT ${path}`]: save, [`POST ${path}/_deploy`]: deploy }
    };
}

async function selectChannels(page: Page, ...channels: (string | { name: string })[]) {
    for (const [index, channel] of channels.entries()) {
        const name = typeof channel === 'string' ? `RT ${channel}` : channel.name;
        await cell(page, name).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
}

async function startListAction(page: Page, action: 'Enable' | 'Disable', ...channels: (string | { name: string })[]) {
    await page.goto('/channels');
    await selectChannels(page, ...channels);
    await button(page, `${action} Channel`).click();
}

async function remountChannelList(page: Page) {
    await button(page, 'Dashboard').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('row').filter({ hasText: 'Demo Started' }).first()).toBeVisible();
    await button(page, 'Channels').click();
}

async function deployChannel(page: Page, confirm: 'Deploy' | 'Save and Deploy' = 'Deploy') {
    await button(page, 'Deploy Channel').click();
    await button(dialog(page, 'Deploy Channel'), confirm).click();
}

function saveAndDeploy(page: Page, surface: 'edit' | 'guided' = 'edit') {
    return surface === 'guided' ? button(page, 'Save & Deploy').click() : deployChannel(page, 'Save and Deploy');
}

async function disableAndRefresh(page: Page, reads: () => number) {
    await page.goto('/channels');
    await selectChannels(page, 'overlap');
    const before = reads();
    await button(page, 'Disable Channel').click();
    await expect.poll(reads).toBeGreaterThan(before);
    await expect(button(page, 'Refresh')).toBeEnabled();
}

async function editOverlap(page: Page, ...peers: string[]) {
    for (const id of peers) {
        await cell(page, `RT ${id}`).click({ modifiers: ['ControlOrMeta'] });
    }
    await button(page, 'Edit Channel').click();
}

function orderedChannel(id: string, enabled: boolean) {
    return channelFixture(id, enabled, 1);
}

function holdEnablePreflight(channel: ReturnType<typeof makeChannel>, pending: ReturnType<typeof gate>) {
    let reads = 0;
    return async () => {
        const snapshot = structuredClone(channel);
        if (++reads === 2) await pending.hold();
        return { channel: snapshot };
    };
}

// Lifecycle script validation and invalid-save recovery.

for (const [surface, lostReceipt] of [['edit', false], ['guided', false], ['edit', true]] as const) {
    const title = lostReceipt
        ? 'fixing scripts after a lost invalid-save receipt requires a new Enable choice before deployment'
        : `${surface} saves a channel with an invalid script disabled and suppresses the requested deploy`;
    test(title, async ({ page }) => {
        const channel = lostReceipt ? channelFixture('lost-invalid-save', false) : makeChannel('scripts');
        channel.deployScript = invalidScript;
        const editor = editorFixture(channel);
        const validated: string[] = [];
        let competingEnable = false;
        const scripts = [channel.deployScript, channel.undeployScript, channel.preprocessingScript, channel.postprocessingScript];
        await mockEngine(page, {
            ...editor.routes,
            [`PUT /channels/${channel.id}`]: (request: Request) => {
                editor.save(request);
                return lostReceipt && editor.enabledWrites.length === 1
                    ? { __status: 502, body: { error: 'Save receipt lost' } } : true;
            },
            'POST /javascript/_validate': (request: Request) => {
                validated.push(request.postData() || '');
                if (competingEnable && request.postData() === invalidScript) editor.channel.exportData.metadata.enabled = true;
                return validate(request);
            },
        });
        if (surface === 'edit') await page.route('**/vendor/monaco/**', route => route.abort());
        await page.goto(`/channels/${channel.id}/${surface}`);
        const enabled = enabledCheckbox(page);
        if (lostReceipt) {
            await enabled.check();
            await button(page, 'Save Changes').click();
            const error = dialog(page, 'Error');
            await expect(error).toContainText('Save receipt lost');
            await close(error);
            await expect(enabled).not.toBeChecked();
        } else {
            await channelNameInput(page).fill('Scripts draft');
            await saveAndDeploy(page, surface);
            await expect(warning(page)).toContainText('Channel saved disabled');
            await expect(warning(page)).toContainText(`Deploy script: ${syntaxError}`);
        }
        expect(editor.enabledWrites).toEqual([false]);
        expect(validated.sort()).toEqual(scripts.sort());
        expect(editor.deploys).toBe(0);
        if (surface === 'guided') return;

        if (!lostReceipt) {
            await close(warning(page));
            await expect(enabled).not.toBeChecked();
            competingEnable = true;
            await enabled.check();
            const save = button(page, 'Save Changes');
            await save.click();
            const error = dialog(page, 'Error');
            await expect(error).toContainText('The saved channel changed');
            await close(error);
            await expect(save).toBeVisible();
            await expect(enabled).toBeChecked();
            expect(editor.enabledWrites).toEqual([false]);
            expect(editor.channel.exportData.metadata.enabled).toBe(true);
            return;
        }
        await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
        await page.locator('textarea.ce-area').fill('return;');
        await saveAndDeploy(page);
        await expect(warning(page)).toContainText(enableBeforeDeploy);
        expect(editor.enabledWrites).toEqual([false, false]);
        expect(editor.deploys).toBe(0);

        await close(warning(page));
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        await enabled.check();
        await saveAndDeploy(page);
        await expect.poll(() => editor.deploys).toBe(1);
        expect(editor.enabledWrites).toEqual([false, false, true]);
    });
}

test('channel save works without the optional plugin', async ({ page }) => {
    const editor = editorFixture(makeChannel('optional-validator'));
    await mockEngine(page, {
        ...editor.routes,
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 },
        'POST /javascript/_validate': compilerOffline,
    });
    await page.goto('/channels/optional-validator/edit');
    await close(warning(page).filter({ hasText: 'The Web Support plugin is not installed' }));
    await channelNameInput(page).fill('Script changes');
    await button(page, 'Save Changes').click();
    await expect.poll(() => editor.enabledWrites).toEqual([true]);
});

test('a validator outage blocks enabled saves but allows a disabled draft', async ({ page }) => {
    const editor = editorFixture(channelFixture('disabled-draft', false));
    let offline = true;
    await mockEngine(page, {
        ...editor.routes,
        'GET /extensions/websupport/webplugins': { __status: 404 },
        'POST /javascript/_validate': () => offline ? compilerOffline : { error: null },
    });
    await page.goto('/channels/disabled-draft/edit');
    await channelNameInput(page).fill('Disabled script draft');

    const enabled = enabledCheckbox(page);
    await enabled.check();
    await button(page, 'Save Changes').click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('Validation unavailable');
    expect(editor.enabledWrites).toEqual([]);
    await close(error);
    await enabled.uncheck();

    await saveAndDeploy(page);
    await expect(warning(page)).toContainText('Channel saved disabled without script validation');
    expect(editor.enabledWrites).toEqual([false]);
    expect(editor.deploys).toBe(0);
    await close(warning(page));

    offline = false;
    await button(page, 'Deploy Channel').click();
    await expect(warning(page)).toContainText(enableBeforeDeploy);
    expect(editor.deploys).toBe(0);
    await close(warning(page));

    // Debug Deploy also saves first. A working validator and an unchanged
    // disabled channel must never let that path send a deploy request.
    await button(page, 'Debug Channel').click();
    await button(page, 'Debug Deploy').click();
    await expect(warning(page)).toContainText(enableBeforeDeploy);
    expect(editor.deploys).toBe(0);
    expect(editor.enabledWrites).toEqual([false]);
    await close(warning(page));

    await enabled.check();
    await saveAndDeploy(page);
    await expect.poll(() => editor.deploys).toBe(1);
    expect(editor.enabledWrites).toEqual([false, true]);
});

test('a script validation response from a retired session cannot save the channel', async ({ page }) => {
    const editor = editorFixture(makeChannel('script-session'));
    const validation = gate();
    await mockEngine(page, {
        ...editor.routes,
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === editor.channel.preprocessingScript) {
                await validation.hold();
            }
            return { error: syntaxError };
        },
    });
    await withHeldResponses([validation], async () => {
        await page.goto('/channels/script-session/edit');
        await channelNameInput(page).fill('Unsaved script draft');
        await button(page, 'Save Changes').click();
        await expect.poll(() => validation.started).toBe(true);
        await page.evaluate(async () => {
            const session = await import(String('/core/engine-fetch.js'));
            session.discardEngineResponses();
        });
        validation.open();
        await expect(page.locator('.content-row')).not.toHaveAttribute('aria-busy', 'true');
        expect(editor.enabledWrites).toEqual([]);
        await expect(warning(page)).toHaveCount(0);
    });
});

// Bulk Enable and Disable in the Channels list.

test('mixed Enable reports skipped channels and lets an operator retry a changed channel', async ({ page }) => {
    const channels = ['good', 'invalid', 'unavailable', 'changed', 'missing', 'became-invalid', 'revised', 'disabled', 'pruned']
        .map(id => channelFixture(id, id === 'disabled'));
    const [good, invalid, unavailable, changed, missing, becameInvalid, revised, disabled, pruned] = channels;
    invalid.deployScript = invalidScript;
    unavailable.deployScript = '// unavailable';
    // A channel with no metadata is enabled by default.
    disabled.exportData = {};
    pruned.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    pruned.exportData.metadata.pruningSettings = { pruneMetaDataDays: 30 };

    function changeOnSecondRead(channel: typeof good, update: () => void) {
        let reads = 0;
        return () => {
            if (++reads === 2) update();
            return { channel };
        };
    }
    const { routes, writes } = channelList(channels);
    await mockEngine(page, {
        ...routes,
        'GET /channels/changed': changeOnSecondRead(changed, () => { changed.deployScript = invalidScript; }),
        'GET /channels/missing': { channel: invalidPlaceholder(missing) },
        'GET /channels/became-invalid': changeOnSecondRead(becameInvalid, () => {
            Object.assign(becameInvalid, invalidPlaceholder(becameInvalid));
        }),
        'GET /channels/revised': changeOnSecondRead(revised, () => {
            revised.revision++;
            revised.destinationConnectors.connector[0].properties.channelId = good.id;
        }),
        'GET /channels/disabled': changeOnSecondRead(disabled, () => { disabled.exportData.metadata = { enabled: false }; }),
        'GET /channels/pruned': changeOnSecondRead(pruned, () => { pruned.exportData.metadata.pruningSettings.pruneMetaDataDays = 15; }),
        'POST /javascript/_validate': (request: Request) =>
            request.postData() === unavailable.deployScript ? compilerOffline : validate(request),
    });
    await startListAction(page, 'Enable', ...channels);
    await expect(warning(page)).toContainText(`${invalid.name}: Deploy script`);
    await expect(warning(page)).toContainText(`${unavailable.name}: Validation unavailable for the Deploy script`);
    for (const channel of [missing, becameInvalid]) {
        await expect(warning(page)).toContainText(`${channel.name}: The saved channel is unavailable or invalid.`);
    }
    for (const channel of [changed, revised, disabled, pruned]) {
        await expect(warning(page)).toContainText(`${channel.name}: The channel changed during validation`);
    }
    expect(writes).toEqual(['good=true']);

    await close(warning(page));
    await cell(page, revised.name).click();
    await button(page, 'Enable Channel').click();
    await expect.poll(() => writes).toEqual(['good=true', 'revised=true']);
});

test('mixed Enable skips remote changes while rows are queued, including shared tag references', async ({ page }) => {
    const channels = ['first', 'disabled', 'revised', 'stamped', 'tagged', 'dependent', 'unchanged']
        .map(id => channelFixture(id, id === 'disabled'));
    const [first, disabled, revised, stamped, tagged, dependent, unchanged] = channels;
    for (const channel of channels) {
        channel.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    }
    first.exportData.dependencyIds = { string: [revised.id, stamped.id] };
    const tag = { id: 'approved', name: 'Approved', channelIds: { string: [first.id, tagged.id, unchanged.id] } };
    const tagReference = { '@reference': '../../../../channel/exportData/channelTags/channelTag' };
    first.exportData.channelTags = { channelTag: tag };
    tagged.exportData.channelTags = unchanged.exportData.channelTags = { channelTag: tagReference };
    first.deployScript = '// hold first channel validation';
    const validation = gate();
    const list = channelList(channels);
    await mockEngine(page, {
        ...list.routes,
        'GET /channels/*': (request: Request) => {
            const { channel } = list.routes['GET /channels/*'](request);
            if (channel.exportData.channelTags?.channelTag !== tagReference) return { channel };
            return { channel: { ...channel, exportData: { ...channel.exportData, channelTags: { channelTag: tag } } } };
        },
        'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation),
    });
    await withHeldResponses([validation], async () => {
        await startListAction(page, 'Enable', ...channels);
        await expect.poll(() => validation.started).toBe(true);
        disabled.exportData.metadata.enabled = false;
        revised.revision++;
        stamped.exportData.metadata.lastModified.time++;
        first.exportData.dependencyIds.string.reverse();
        tagged.exportData.channelTags = null;
        dependent.exportData.dependencyIds = { string: revised.id };
        validation.open();

        for (const channel of [disabled, revised, stamped, tagged, dependent]) {
            await expect(warning(page)).toContainText(`${channel.name}: The saved channel changed.`);
        }
        expect(list.writes).toEqual(['first=true', 'unchanged=true']);
    });
});

for (const enabled of [true, false]) {
    for (const surface of ['row menu', 'remounted task pane']) {
        const action = enabled ? 'Enable Channel' : 'Disable Channel';
        const navigates = surface === 'remounted task pane';
        test(`${action} from the ${surface} keeps its targets and reports failures after ${navigates ? 'navigation' : 'filtering'}`, async ({ page }) => {
            const channels = ['batch-first', 'batch-second', 'excluded'].map(id => channelFixture(id, !enabled));
            const [first, second, excluded] = channels;
            const list = channelList(channels);
            const message = 'Could not reach the Open Integration Engine. Check the web administrator logs for details.';
            let listReads = 0;
            const pendingWrite = gate();
            const { writes, routes } = list;
            await mockEngine(page, {
                ...routes,
                'GET /channels': () => { listReads++; return routes['GET /channels'](); },
                [`POST /channels/${first.id}/enabled/${enabled}`]: async () => {
                    writes.push(`${first.id}=${enabled}`);
                    await pendingWrite.hold();
                    return { __status: 502, body: { error: 'ENGINE_UNREACHABLE', message } };
                },
            });
            const filter = page.getByPlaceholder('Enter channel tag or name');
            await withHeldResponses([pendingWrite], async () => {
                await page.goto('/channels');
                await selectChannels(page, ...channels);
                await filter.fill('batch-');
                await expect(cell(page, excluded.name)).toHaveCount(0);
                if (surface === 'row menu') await cell(page, first.name).click({ button: 'right' });
                await page.getByRole(surface === 'row menu' ? 'menuitem' : 'button', { name: action, exact: true }).click();
                await expect.poll(() => writes).toEqual([`${first.id}=${enabled}`]);

                if (navigates) {
                    await remountChannelList(page);
                    await expect(button(page, action)).toBeVisible();
                } else {
                    await filter.fill('no matching channels');
                    await expect(cell(page, first.name).or(cell(page, second.name))).toHaveCount(0);
                }
                const readsBeforeRelease = listReads;
                pendingWrite.open();

                await expect.poll(() => listReads).toBeGreaterThan(readsBeforeRelease);
                expect(writes).toEqual([`${first.id}=${enabled}`, `${second.id}=${enabled}`]);
                const feedback = dialog(page, enabled ? 'Warning' : 'Error');
                await expect(feedback).toContainText(enabled ? `${first.name}: ${message}` : message);
                if (navigates) {
                    await close(feedback);
                    const secondRow = channelRow(page, second.name);
                    await expect(secondRow.getByText(enabled ? 'Enabled' : 'Disabled', { exact: true })).toBeVisible();
                }
            });
        });
    }
}

for (const validationError of [null, syntaxError]) {
    test(`a newer Disable supersedes an Enable batch with ${validationError ? 'failed' : 'successful'} pending validation`, async ({ page }) => {
        const channels = ['first', 'overlap', 'peer'].map(id => channelFixture(id, id === 'first'));
        const [first, overlap, peer] = channels;
        first.deployScript = '// held validation';
        const validation = gate();
        const { routes, writes } = channelList(channels);
        await mockEngine(page, {
            ...routes,
            'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation, validationError),
        });
        await withHeldResponses([validation], async () => {
            await startListAction(page, 'Enable', first, peer, overlap);
            await expect.poll(() => validation.started).toBe(true);

            await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await cell(page, first.name).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Disable Channel', exact: true }).click();
            await expect(channelRow(page, first.name).getByText('Disabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false']);

            validation.open();
            await expect(channelRow(page, peer.name).getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false', 'peer=true']);
            await expect(warning(page)).toHaveCount(0);
        });
    });
}

test('a newer Enable skips the same channel in a pending Disable batch across navigation', async ({ page }) => {
    const channels = ['first', 'overlap', 'peer'].map(id => channelFixture(id, id !== 'overlap'));
    const [first, overlap, peer] = channels;
    const disable = gate();
    const { routes, writes } = channelList(channels);
    await mockEngine(page, {
        ...routes,
        'POST /channels/*/enabled/*': holdChannelDisable(routes, first.id, disable),
    });
    await withHeldResponses([disable], async () => {
        await startListAction(page, 'Disable', ...channels);
        await expect.poll(() => disable.started).toBe(true);

        await remountChannelList(page);
        await expect(button(page, 'Disable Channel')).toBeVisible();
        await cell(page, overlap.name).click();
        await cell(page, overlap.name).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Enable Channel', exact: true }).click();
        await expect(channelRow(page, overlap.name).getByText('Enabled', { exact: true })).toBeVisible();
        expect(writes).toEqual(['overlap=true']);

        disable.open();
        await expect(channelRow(page, peer.name).getByText('Disabled', { exact: true })).toBeVisible();
        expect(writes).toEqual(['overlap=true', 'first=false', 'peer=false']);
    });
});

for (const settled of [false, true]) {
    test(`newer Enable follows a local Disable ${settled ? 'before its list refresh' : 'still in flight'}`, async ({ page }) => {
        const channels = ['first', 'target', 'peer'].map(id => channelFixture(id, id !== 'first'));
        const [first, target, peer] = channels;
        first.deployScript = '// hold first channel validation';
        const heldDisable = settled ? peer : target;
        const disable = gate();
        const validation = gate();
        const { routes, writes } = channelList(channels);
        await mockEngine(page, {
            ...routes,
            'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation),
            'POST /channels/*/enabled/*': holdChannelDisable(routes, heldDisable.id, disable),
        });
        const targetRow = channelRow(page, target.name);
        await withHeldResponses([disable, validation], async () => {
            await page.goto('/channels');
            await cell(page, target.name).click();
            if (settled) await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await button(page, 'Disable Channel').click();
            await expect.poll(() => disable.started).toBe(true);

            await cell(page, first.name).click({ modifiers: ['ControlOrMeta'] });
            await button(page, 'Enable Channel').click();
            await expect.poll(() => validation.started).toBe(true);
            disable.open();
            await expect(targetRow.getByText('Disabled', { exact: true })).toBeVisible();

            validation.open();
            await expect(targetRow.getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(settled
                ? ['target=false', 'peer=false', 'first=true', 'target=true', 'peer=true']
                : ['target=false', 'first=true', 'target=true']);
            await expect(warning(page)).toHaveCount(0);
        });
    });
}

// Deployment from the classic editor, wizard, and debugger.

test('classic deployment rechecks the saved channel after confirmation', async ({ page }) => {
    const channel = channelFixture('fresh-deploy', true);
    const editor = editorFixture(channel);
    let readback: unknown = { channel };
    await mockEngine(page, { ...editor.routes, 'GET /channels/fresh-deploy': () => readback });
    await page.goto('/channels/fresh-deploy/edit');
    const results = [
        ['Warning', enableBeforeDeploy, { channel: { ...channel, exportData: { metadata: { enabled: false } } } }],
        ['Warning', 'is invalid', { channel: invalidPlaceholder(channel) }],
        ['Channel Deployment Failed', 'The saved channel is no longer available', { channel: null }],
        ['Channel Deployment Failed', 'Channel lookup unavailable', { __status: 503, body: { error: 'Channel lookup unavailable' } }]
    ] as const;
    for (const [title, message, latest] of results) {
        await test.step(message, async () => {
            readback = { channel };
            await button(page, 'Deploy Channel').click();
            const confirmation = dialog(page, 'Deploy Channel');
            await expect(confirmation).toBeVisible();
            readback = latest;
            await button(confirmation, 'Deploy').click();
            const feedback = dialog(page, title);
            await expect(feedback).toContainText(message);
            expect(editor.deploys).toBe(0);
            await expect(page).toHaveURL(/\/channels\/fresh-deploy\/edit$/);
            await close(feedback);
        });
    }
});

test('guided Save & Deploy checks the enabled state after persisting dependencies', async ({ page }) => {
    const editor = editorFixture(makeChannel('dependency-deploy'));
    let graph: unknown[] = [];
    let graphWrites = 0;
    await mockEngine(page, {
        ...editor.routes,
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (request: Request) => {
            graphWrites++;
            graph = request.postDataJSON().set.channelDependency;
            editor.channel.exportData.metadata.enabled = false;
            return '';
        },
    });
    await page.goto('/channels/dependency-deploy/guided');
    await channelNameInput(page).fill('Saved dependencies');
    await button(page, 'Next').click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await button(page, 'Add channel').first().click();
    await page.locator('.modal').getByText('Prerequisite', { exact: true }).click();
    await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
    await button(page, 'Save & Deploy').click();
    await expect(warning(page)).toContainText(enableBeforeDeploy);
    await expect(page).toHaveURL(/\/channels\/dependency-deploy\/guided$/);
    expect(editor.enabledWrites).toEqual([true]);
    expect(graphWrites).toBe(1);
    expect(editor.deploys).toBe(0);
});

for (const disableSource of ['wizard', 'another client'] as const) {
    test(`guided deployment rechecks the enabled state after a failed deploy and a Disable from ${disableSource}`, async ({ page }) => {
        const editor = editorFixture(channelFixture('disabled-retry', true));
        await mockEngine(page, {
            ...editor.routes,
            'POST /channels/disabled-retry/_deploy': () => {
                editor.deploy();
                return editor.deploys === 1 ? { __status: 503, body: { error: 'Deployment unavailable' } } : '';
            },
        });
        await page.goto('/channels/disabled-retry/guided');
        await button(page, 'Deploy').click();
        const failure = dialog(page, 'Channel Deployment Failed');
        await expect(failure).toContainText('Deployment unavailable');
        await close(failure);

        const retry = button(page, 'Retry Deploy');
        await expect(retry).toBeVisible();
        if (disableSource === 'wizard') {
            await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
            await page.getByRole('checkbox', { name: 'Channel enabled', exact: true }).uncheck();
            await saveAndDeploy(page, 'guided');
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.enabledWrites).toEqual([false]);
            expect(editor.channel.exportData.metadata.enabled).toBe(false);
            expect(editor.deploys).toBe(1);
            await close(warning(page));

            await page.goto('/channels/disabled-retry/guided');
            await button(page, 'Deploy').click();
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.deploys).toBe(1);
        } else {
            editor.channel.exportData.metadata.enabled = false;
            await retry.click();
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.deploys).toBe(1);
            await close(warning(page));

            editor.channel.exportData.metadata.enabled = true;
            await retry.click();
            await expect(page).toHaveURL(/\/dashboard$/);
            expect(editor.enabledWrites).toEqual([]);
            expect(editor.deploys).toBe(2);
        }
    });
}

for (const disabledAfterSave of [false, true]) {
    test(`Debug Deploy ${disabledAfterSave ? 'rechecks the saved enabled state' : 'keeps the checked options'} after saving`, async ({ page }) => {
        const editor = editorFixture(makeChannel('debug-scripts'));
        let savedRead = false;
        await mockEngine(page, {
            ...editor.routes,
            'GET /channels/debug-scripts': () => {
                const channel = editor.channel;
                if (disabledAfterSave && editor.enabledWrites.length) {
                    if (savedRead) channel.exportData.metadata.enabled = false;
                    savedRead = true;
                }
                return { channel };
            },
        });
        await page.goto('/channels/debug-scripts/edit');
        await channelNameInput(page).fill('Debug scripts draft');
        await button(page, 'Debug Channel').click();
        const options = dialog(page, 'Debug Channel Deploy Options');
        await options.getByRole('checkbox', { name: 'Source connector scripts', exact: true }).check();
        await options.getByRole('checkbox', { name: 'Destination response transformer', exact: true }).check();

        if (disabledAfterSave) {
            await button(options, 'Debug Deploy').click();
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.enabledWrites).toEqual([true]);
            expect(editor.deploys).toBe(0);
        } else {
            const deploy = page.waitForRequest(request =>
                request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/debug-scripts/_deploy');
            await button(options, 'Debug Deploy').click();
            expect(new URL((await deploy).url()).searchParams.get('debugOptions')).toBe('f,f,t,f,f,f,t');
        }
    });
}

// Save, Enable, and Deploy may overlap while other requests are pending.

const saveResponse = (status: number) => ({ __status: status, body: { error: 'Save response failed' } });
const editorReceipts = {
    accepted: true,
    'lost after commit': saveResponse(502),
    'transport failure': saveResponse(502),
    'engine failure': saveResponse(500),
    rejected: saveResponse(403)
};

for (const [change, receipt, pause] of [
    ['enable', 'accepted', 'response'],
    ['enable', 'lost after commit', 'response'],
    ['enable', 'transport failure', 'response'],
    ['enable', 'engine failure', 'response'],
    ['enable', 'rejected', 'response'],
    ['reaffirm Enable', 'lost after commit', 'response'],
    ['reaffirm Enable', 'engine failure', 'response'],
    ['enable', 'accepted', 'readback'],
    ['rename', 'accepted', 'readback'],
    ['invalid scripts', 'accepted', 'readback']
] as const) {
    test(`Queued Disable during editor ${change} (${receipt}, pending ${pause})`, async ({ page }) => {
        const first = orderedChannel('first', true);
        const overlap = orderedChannel('overlap', change === 'reaffirm Enable');
        const peer = orderedChannel('peer', true);
        if (change === 'invalid scripts') overlap.deployScript = invalidScript;

        const firstWrite = gate();
        const editorPaused = gate();
        const { writes, routes } = channelList([first, overlap, peer], { first: firstWrite });
        const deploys: boolean[] = [];
        const holdReadback = pause === 'readback';
        const committed = receipt === 'accepted' || receipt === 'lost after commit';
        let saved = false;
        await mockEngine(page, {
            ...routes,
            'GET /channels/overlap': async () => {
                if (holdReadback && saved) await editorPaused.hold();
                return { channel: overlap };
            },
            'POST /javascript/_validate': validate,
            'PUT /channels/overlap': async (request: Request) => {
                const submitted = request.postDataJSON().channel;
                writes.push(`save=${submitted.exportData.metadata.enabled}`);
                if (committed) Object.assign(overlap, submitted);
                saved = committed;
                if (!holdReadback) await editorPaused.hold();
                return editorReceipts[receipt];
            },
            'POST /channels/overlap/_deploy': () => {
                deploys.push(overlap.exportData.metadata.enabled);
                return '';
            }
        });
        await withHeldResponses([firstWrite, editorPaused], async () => {
            await startListAction(page, 'Disable', 'first', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['first=false']);
            await editOverlap(page, 'first', 'peer');
            if (change === 'reaffirm Enable') await enabledCheckbox(page).uncheck();
            if (change === 'rename' || change === 'reaffirm Enable') await channelNameInput(page).fill('Renamed overlap');
            if (change !== 'rename') await enabledCheckbox(page).check();
            const saveAndDeploy = !holdReadback && receipt === 'accepted';
            if (saveAndDeploy) await deployChannel(page, 'Save and Deploy');
            else await button(page, 'Save Changes').click();

            const savedEnabled = change === 'enable' || change === 'reaffirm Enable';
            const editorWrites = ['first=false', `save=${savedEnabled}`];
            await expect.poll(() => writes).toEqual(editorWrites);
            if (holdReadback) await expect.poll(() => editorPaused.started).toBe(true);
            firstWrite.open();
            const disableOverlapBeforePeer = holdReadback && !savedEnabled ? ['overlap=false'] : [];
            const peerWrites = [...editorWrites, ...disableOverlapBeforePeer, 'peer=false'];
            await expect.poll(() => writes).toEqual(peerWrites);

            const warning = dialog(page, 'Warning');
            if (holdReadback) {
                if (savedEnabled) await expect(warning).toContainText('RT overlap: The saved channel changed.');
                else await expect(warning).toHaveCount(0);
                expect(overlap.exportData.metadata.enabled).toBe(savedEnabled);
                return;
            }
            editorPaused.open();
            if (receipt !== 'accepted') {
                const error = dialog(page, 'Error');
                await expect(error).toContainText('Save response failed');
                await close(error);
            }
            if (saveAndDeploy) await expect.poll(() => deploys).toEqual([true]);
            else if (committed) await expect(warning).toContainText('The saved channel changed. Try disabling it again.');
            else if (receipt === 'transport failure') {
                await expect(warning).toContainText('The channel save could not be verified. Try disabling it again.');
            } else {
                await expect.poll(() => writes).toEqual([...peerWrites, 'overlap=false']);
                expect(overlap.exportData.metadata.enabled).toBe(false);
                return;
            }
            expect(writes).toEqual(peerWrites);
            expect(overlap.exportData.metadata.enabled).toBe(committed);
        });
    });
}

function unchangedSaveFixture(id: string, enabled: boolean) {
    const channel = orderedChannel(id, enabled);
    channel.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    channel.exportData.metadata.pruningSettings = { archiveEnabled: true, pruneErroredMessages: false };
    Object.assign(channel.exportData, { channelTags: null, dependencyIds: null, dependentIds: null });
    return channel;
}

async function openWizardChannelOptions(page: Page) {
    await button(page, 'Open in Wizard').click();
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    return page.getByRole('checkbox', { name: 'Channel enabled', exact: true });
}

for (const saveType of ['classic Disable', 'invalid script', 'guided Disable', 'guided unchanged save']) {
    test(`an earlier verified Enable checks a later ${saveType}`, async ({ page }) => {
        const guided = saveType.startsWith('guided');
        const invalid = saveType === 'invalid script';
        const savesEnabledChoice = saveType !== 'guided unchanged save';
        const first = orderedChannel('first', false);
        const overlap = unchangedSaveFixture('overlap', saveType === 'classic Disable');
        const validation = gate();
        const { routes, writes } = channelList([first, overlap]);
        const savedEnabledStates: boolean[] = [];
        let offline = false;
        await mockEngine(page, {
            ...routes,
            'GET /channels/overlap': holdEnablePreflight(overlap, validation),
            'POST /javascript/_validate': (request: Request) => offline ? compilerOffline : validate(request),
            'PUT /channels/overlap': (request: Request) => {
                const draft = request.postDataJSON().channel;
                savedEnabledStates.push(draft.exportData.metadata.enabled);
                Object.assign(overlap, draft);
                return true;
            }
        });
        if (invalid) await page.route('**/vendor/monaco/**', route => route.abort());
        await withHeldResponses([validation], async () => {
            await startListAction(page, 'Enable', 'first', 'overlap');
            await expect.poll(() => validation.started).toBe(true);
            await editOverlap(page, 'first');
            const enabled = guided ? await openWizardChannelOptions(page) : enabledCheckbox(page);
            const save = button(page, 'Save Changes');
            if (invalid) {
                await enabled.check();
                await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
                await page.locator('textarea.ce-area').fill(invalidScript);
            } else if (saveType === 'guided Disable') {
                await enabled.check();
                offline = true;
                await save.click();
                const error = dialog(page, 'Error');
                await expect(error).toContainText('Validation unavailable');
                await close(error);
                await enabled.uncheck();
            } else if (guided) {
                const clear = page.getByRole('checkbox', { name: 'Clear global channel map on deploy', exact: true });
                await clear.uncheck();
                await clear.check();
            } else await enabled.uncheck();

            await save.click();
            if (invalid || offline) {
                await expect(warning(page)).toContainText(offline
                    ? 'Channel saved disabled without script validation.' : 'Channel saved disabled');
                await close(warning(page));
            }
            if (guided) await expect(cell(page, overlap.name)).toBeVisible();
            else await expect(save).not.toBeVisible();
            expect(savedEnabledStates).toEqual(guided ? [] : [false]);
            validation.open();

            if (savesEnabledChoice) {
                await expect(warning(page)).toContainText(guided
                    ? "A later save confirmed the channel's enabled state. Try enabling it again."
                    : 'RT overlap: The saved channel changed. Try enabling it again.');
                expect(writes).toEqual(['first=true']);
            } else await expect.poll(() => writes).toEqual(['first=true', 'overlap=true']);
            expect(overlap.exportData.metadata.enabled).toBe(!savesEnabledChoice);
        });
    });
}

for (const scenario of [
    'verified unchanged',
    'enabled save after failed disable',
    'rename only',
    'stale verification',
    'in-flight disable before save',
    'settled disable before save'
] as const) {
    test(`Channel save ordering with a queued Disable (${scenario})`, async ({ page }) => {
        const first = unchangedSaveFixture('first', true);
        const overlap = unchangedSaveFixture('overlap', scenario !== 'settled disable before save');
        const peer = unchangedSaveFixture('peer', true);
        const firstWrite = gate();
        const overlapWrite = gate();
        const verification = gate();
        const dispatchBeforeSave = scenario === 'in-flight disable before save' || scenario === 'settled disable before save';
        const gates = { first: firstWrite, ...(scenario === 'in-flight disable before save' ? { overlap: overlapWrite } : {}) };
        const { writes, routes } = channelList([first, overlap, peer], gates);
        let reads = 0;
        await mockEngine(page, {
            ...routes,
            'GET /channels/overlap': async () => {
                if (++reads === 3) {
                    if (scenario === 'verified unchanged') await verification.hold();
                    if (scenario === 'stale verification') overlap.description = 'Saved concurrently';
                }
                return { channel: overlap };
            },
            'PUT /channels/overlap': (request: Request) => {
                const submitted = request.postDataJSON().channel;
                writes.push(`save=${submitted.exportData.metadata.enabled}`);
                if (!submitted.exportData.metadata.enabled && scenario === 'enabled save after failed disable') {
                    return { __status: 503, body: { error: 'Disabled save failed' } };
                }
                Object.assign(overlap, submitted);
                return true;
            }
        });
        await withHeldResponses([firstWrite, overlapWrite, verification], async () => {
            await startListAction(page, 'Disable', 'first', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['first=false']);
            await editOverlap(page, 'first', 'peer');
            const save = button(page, 'Save Changes');
            const error = dialog(page, 'Error');
            if (scenario === 'rename only') {
                await channelNameInput(page).fill('Renamed overlap');
                await button(page, 'Open in Wizard').click();
            } else {
                const enabled = await openWizardChannelOptions(page);
                await enabled.uncheck();
                if (scenario === 'enabled save after failed disable') {
                    await save.click();
                    await expect(error).toContainText('Disabled save failed');
                    await close(error);
                }
                await enabled.check();
                if (scenario === 'enabled save after failed disable') {
                    await page.locator('.wiz-step', { hasText: 'Basics' }).click();
                    await page.getByLabel('Channel name', { exact: true }).fill('Renamed overlap');
                }
            }
            if (dispatchBeforeSave) {
                firstWrite.open();
                await expect.poll(() => writes).toContain('overlap=false');
                if (scenario === 'settled disable before save') await expect.poll(() => writes).toContain('peer=false');
            }
            await save.click();
            if (scenario === 'in-flight disable before save') {
                expect(writes).toEqual(['first=false', 'overlap=false']);
                overlapWrite.open();
            }
            if (scenario === 'verified unchanged') {
                await expect.poll(() => reads).toBe(3);
                firstWrite.open();
                // The rest of the batch can run while this row's verification is pending.
                await expect.poll(() => writes).toEqual(['first=false', 'peer=false']);
                verification.open();
                const skipped = dialog(page, 'Warning');
                await expect(skipped).toContainText("A later save confirmed the channel's enabled state. Try disabling it again.");
                await close(skipped);
            }
            if (scenario === 'stale verification') {
                await expect(error).toContainText('The saved channel changed while preparing to save.');
                expect(writes).toEqual(['first=false']);
                await close(error);
            } else {
                const savedName = scenario === 'rename only' || scenario === 'enabled save after failed disable' ? 'Renamed overlap' : 'RT overlap';
                await expect(cell(page, savedName)).toBeVisible();
            }
            firstWrite.open();
            if (scenario === 'verified unchanged') {
                expect(writes).toEqual(['first=false', 'peer=false']);
            } else if (scenario === 'enabled save after failed disable') {
                await expect(dialog(page, 'Warning')).toContainText('The saved channel changed. Try disabling it again.');
                expect(writes).toEqual(['first=false', 'save=false', 'save=true', 'peer=false']);
            } else if (dispatchBeforeSave) {
                expect(writes.filter(write => write !== 'peer=false')).toEqual(['first=false', 'overlap=false', 'save=true']);
            } else {
                const saves = scenario === 'rename only' ? ['save=true'] : [];
                await expect.poll(() => writes).toEqual(['first=false', ...saves, 'overlap=false', 'peer=false']);
            }
            expect(overlap.exportData.metadata.enabled).toBe(dispatchBeforeSave
                || scenario === 'verified unchanged' || scenario === 'enabled save after failed disable');
        });
    });
}

for (const action of ['mixed Enable', 'list Deploy'] as const) {
    test(`${action} uses the fresh list after a remote Enable supersedes a local Disable`, async ({ page }) => {
        const first = orderedChannel('first', false);
        const overlap = orderedChannel('overlap', true);
        first.deployScript = '// hold validation while overlap changes';
        const validation = gate();
        const list = channelReads([first, overlap]);
        const writes: string[] = [];
        await mockEngine(page, {
            ...list.routes,
            'POST /channels/overlap/enabled/false': () => {
                overlap.exportData.metadata.enabled = false;
                // Another operator enables it before the acknowledged Disable triggers a refresh.
                overlap.exportData.metadata.enabled = true;
                return '';
            },
            'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation),
            'POST /channels/*/enabled/true': (request: Request) => {
                const channel = enabledWriteId(request) === first.id ? first : overlap;
                channel.exportData.metadata.enabled = true;
                writes.push(channel.id);
                return '';
            },
            'POST /channels/_deploy?returnErrors=true': (request: Request) => {
                writes.push(...request.postDataJSON().set.string);
                return '';
            }
        });
        await withHeldResponses([validation], async () => {
            await disableAndRefresh(page, () => list.listReads);

            if (action === 'list Deploy') {
                await button(page, 'Deploy Channel').click();
                await expect.poll(() => writes).toEqual([overlap.id]);
                return;
            }
            await selectChannels(page, 'first', 'overlap');
            await button(page, 'Enable Channel').click();
            await expect.poll(() => validation.started).toBe(true);
            // Remote Disable changes only enabled, leaving the configuration comparison unchanged.
            overlap.exportData.metadata.enabled = false;
            validation.open();
            await expect(dialog(page, 'Warning')).toContainText('RT overlap: The saved channel changed.');
            expect(writes).toEqual([first.id]);
        });
    });
}

for (const [selection, outcome, afterDeployStarts] of [
    ['mixed', 'accepted', false], ['dependency', 'accepted', false], ['only', 'accepted', false],
    ['mixed', 'lost', false], ['dependency', 'lost', true], ['dependency', 'rejected', true]
] as const) {
    test(`List Deploy with a queued Disable (${selection}, ${outcome})`, async ({ page }) => {
        const overlap = orderedChannel('overlap', true);
        const peer = orderedChannel('peer', false);
        const target = orderedChannel('target', true);
        const prerequisite = orderedChannel('prerequisite', true);
        const receipt = gate();
        const listRequested = gate();
        const sampleList = gate();
        const listSampled = gate();
        const statusReceipt = gate();
        let holdList = false;
        let holdStatus = false;
        const writes: string[] = [];
        const deploys: string[][] = [];
        const dependencies = [{ dependentId: target.id, dependencyId: prerequisite.id }];
        if (selection === 'dependency') dependencies.push({ dependentId: target.id, dependencyId: overlap.id });
        await mockChannels(page, [overlap, peer, target, prerequisite], {
            'GET /channels': async () => {
                const deployRead = holdList;
                if (deployRead) {
                    holdList = false;
                    listRequested.open();
                    if (afterDeployStarts) await sampleList.hold();
                }
                const list = structuredClone([overlap, peer, target, prerequisite]);
                if (deployRead) listSampled.open();
                return { list: { channel: list } };
            },
            'GET /channels/statuses': async () => {
                if (holdStatus) {
                    holdStatus = false;
                    await statusReceipt.hold();
                }
                return { list: { dashboardStatus: [] } };
            },
            'GET /server/channelDependencies': { set: { channelDependency: dependencies } },
            'POST /channels/overlap/enabled/true': async () => {
                writes.push('enable overlap');
                await receipt.hold();
                return '';
            },
            'POST /channels/peer/enabled/true': () => { peer.exportData.metadata.enabled = true; return ''; },
            'POST /channels/overlap/enabled/false': () => {
                writes.push('disable overlap');
                if (outcome === 'rejected') return { __status: 403, body: { error: 'Disable denied' } };
                overlap.exportData.metadata.enabled = false;
                return outcome === 'lost' ? { __status: 502, body: { error: 'Disable response lost' } } : '';
            },
            'POST /channels/_deploy?returnErrors=true': (request: Request) => {
                deploys.push(request.postDataJSON().set.string);
                return '';
            }
        });
        await withHeldResponses([receipt, sampleList, statusReceipt], async () => {
            await startListAction(page, 'Enable', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['enable overlap']);
            const disableOverlap = async () => {
                await selectChannels(page, 'overlap');
                await button(page, 'Disable Channel').click();
            };
            if (!afterDeployStarts) await disableOverlap();
            if (selection === 'mixed') {
                await cell(page, target.name).click({ modifiers: ['ControlOrMeta'] });
            }
            if (selection === 'dependency') await selectChannels(page, 'target');
            holdList = holdStatus = outcome !== 'accepted';
            await button(page, 'Deploy Channel').click();

            if (afterDeployStarts) {
                await listRequested.hold();
                await disableOverlap();
                sampleList.open();
            }
            if (outcome !== 'accepted') {
                await listSampled.hold();
                receipt.open();
                await close(dialog(page, 'Error'));
                statusReceipt.open();
            }

            if (selection === 'only') {
                await expect(page.getByText('Disabled channels will not be deployed.', { exact: true })).toBeVisible();
                expect(deploys).toEqual([]);
                return;
            }
            const prompt = dialog(page, 'Channel dependencies');
            await expect(prompt.getByText('RT prerequisite', { exact: true })).toBeVisible();
            receipt.open();
            await expect.poll(() => writes).toEqual(['enable overlap', 'disable overlap']);
            await button(prompt, selection === 'dependency' ? 'Include and deploy' : 'Selected only').click();
            const expected = selection === 'dependency' ? [target.id, prerequisite.id] : [target.id];
            if (outcome === 'rejected') expected.push(overlap.id);
            await expect.poll(() => deploys).toEqual([expected]);
        });
    });
}

for (const [selection, saveType, receipt] of [
    ['selected', 'manual', 'accepted'],
    ['dependency', 'invalid script', 'accepted'],
    ['dependency', 'manual', 'pending'],
    ['selected', 'manual', 'lost'],
    ['selected', 'manual', 'rejected'],
    ['selected', 'manual', 'unchanged']
] as const) {
    test(`List Deploy rechecks a ${selection} channel when saving it disabled (${saveType}, ${receipt})`, async ({ page }) => {
        const target = orderedChannel('target', true);
        const editor = editorFixture(orderedChannel('overlap', true));
        const statuses = gate(), saveResponse = gate();
        const deploys: string[][] = [];
        const dependency = selection === 'dependency';
        const invalid = saveType === 'invalid script';
        let loadingDeploy = false, sampled = false;
        await mockEngine(page, {
            ...editor.routes,
            'GET /channels': () => {
                if (loadingDeploy) sampled = true;
                return { list: { channel: [target, editor.channel] } };
            },
            'GET /channels/statuses': async () => {
                if (loadingDeploy && !statuses.started) await statuses.hold();
                return { list: { dashboardStatus: [] } };
            },
            'GET /server/channelDependencies': { set: { channelDependency: dependency
                ? { dependentId: target.id, dependencyId: editor.channel.id } : [] } },
            'POST /javascript/_validate': validate,
            'PUT /channels/overlap': async (request: Request) => {
                expect(request.postDataJSON().channel.exportData.metadata.enabled).toBe(false);
                if (receipt === 'rejected') return { __status: 403, body: { error: 'Save denied' } };
                if (receipt === 'unchanged') return { __status: 500, body: { error: 'Save failed' } };
                await saveResponse.hold();
                editor.save(request);
                return receipt === 'lost' ? { __status: 502, body: { error: 'Save receipt lost' } } : true;
            },
            'POST /channels/_deploy?returnErrors=true': (request: Request) => {
                deploys.push(request.postDataJSON().set.string);
                return '';
            }
        });
        if (invalid) await page.route('**/vendor/monaco/**', route => route.abort());
        await withHeldResponses([statuses, saveResponse], async () => {
            await page.goto('/channels');
            await selectChannels(page, ...(dependency ? [target] : [target, editor.channel]));
            loadingDeploy = true;
            await button(page, 'Deploy Channel').click();
            await expect.poll(() => sampled && statuses.started).toBe(true);
            if (dependency) await selectChannels(page, editor.channel);
            await editOverlap(page, ...(dependency ? [] : [target.id]));
            if (invalid) {
                await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
                await page.locator('textarea.ce-area').fill(invalidScript);
            } else await enabledCheckbox(page).uncheck();
            const save = button(page, 'Save Changes');
            await save.click();
            const prompt = dialog(page, 'Channel dependencies');
            if (dependency) {
                await expect.poll(() => saveResponse.started).toBe(true);
                statuses.open();
                await expect(prompt.getByText(editor.channel.name, { exact: true })).toBeVisible();
            }
            if (receipt !== 'pending') {
                saveResponse.open();
                if (invalid) await close(warning(page).filter({ hasText: 'Channel saved disabled' }));
                if (receipt === 'accepted') await expect(save).not.toBeVisible();
                else await close(dialog(page, 'Error'));
            }
            statuses.open();
            if (dependency) await button(prompt, 'Include and deploy').click();
            const canStillDeploy = receipt === 'rejected' || receipt === 'unchanged';
            await expect.poll(() => deploys).toEqual([canStillDeploy ? [target.id, editor.channel.id] : [target.id]]);
            if (receipt === 'pending') {
                await expect(page.getByText('Channels with a pending save will not be deployed.', { exact: true })).toBeVisible();
                expect(editor.enabledWrites).toEqual([]);
            }
            saveResponse.open();
            await expect.poll(() => editor.enabledWrites).toEqual(canStillDeploy ? [] : [false]);
            if (receipt === 'lost') {
                await expect(page).toHaveURL(/\/dashboard$/);
                await button(dialog(page, 'Unsaved Changes'), "Don't Save").click();
                await close(warning(page).filter({ hasText: 'Disabled channels will not be deployed.' }));
                editor.channel.exportData.metadata.enabled = true;
                await button(page, 'Channels').click();
                await selectChannels(page, target, editor.channel);
                await button(page, 'Deploy Channel').click();
                await expect.poll(() => deploys).toEqual([[target.id], [target.id, editor.channel.id]]);
            }
        });
    });
}

test('Deploy and Save and Deploy both wait for an earlier queued Disable', async ({ page }) => {
    const list = [orderedChannel('first', true), orderedChannel('overlap', true)];
    const [, overlap] = list;
    const firstWrite = gate();
    const { writes, routes } = channelList(list, { first: firstWrite });
    await mockEngine(page, {
        ...routes,
        'PUT /channels/overlap': (request: Request) => {
            Object.assign(overlap, request.postDataJSON().channel);
            writes.push('editor save');
            return true;
        },
        'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
    });
    await withHeldResponses([firstWrite], async () => {
        await startListAction(page, 'Disable', 'first', 'overlap');
        await expect.poll(() => writes).toEqual(['first=false']);
        await editOverlap(page, 'first');
        const warning = dialog(page, 'Warning');
        await deployChannel(page);
        await expect(warning).toContainText('A Disable action is pending for this channel.');
        await close(warning);
        await channelNameInput(page).fill('Renamed overlap');
        await deployChannel(page, 'Save and Deploy');
        await expect(warning).toContainText('A Disable action is pending for this channel.');
        firstWrite.open();
        await expect.poll(() => writes).toEqual(['first=false', 'editor save', 'overlap=false']);
        expect(overlap.exportData.metadata.enabled).toBe(false);
    });
});

for (const fromList of [false, true]) {
    const title = fromList
        ? 'A displayed disabled row protects a metadata-less editor read until a later list explicitly confirms Enable'
        : 'Deploy waits for an earlier Disable receipt and honors it even if the editor still shows Enabled';
    test(title, async ({ page }) => {
        const overlap = orderedChannel('overlap', true);
        const receipt = gate();
        const writes: string[] = [];
        await mockChannels(page, [overlap], {
            'GET /channels/overlap': () => ({ channel: fromList ? { ...overlap, exportData: {} } : overlap }),
            'POST /channels/overlap/enabled/false': async () => {
                writes.push('disable');
                if (fromList) overlap.exportData.metadata.enabled = false;
                else await receipt.hold();
                return '';
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        await withHeldResponses([receipt], async () => {
            await startListAction(page, 'Disable', 'overlap');
            await expect.poll(() => writes).toEqual(['disable']);
            if (fromList) await expect(button(page, 'Enable Channel')).toBeVisible();
            await editOverlap(page);
            await deployChannel(page);
            if (!fromList) {
                await expect(page.getByText('Deploying channel…', { exact: true })).toBeVisible();
                receipt.open();
            }
            const warning = dialog(page, 'Warning');
            await expect(warning).toContainText(enableBeforeDeploy);
            expect(writes).toEqual(['disable']);

            if (fromList) {
                await close(warning);
                overlap.exportData.metadata.enabled = true;
                await button(page, 'Channels').click();
                await selectChannels(page, 'overlap');
                await expect(button(page, 'Disable Channel')).toBeVisible();
                await editOverlap(page);
                await deployChannel(page);
                await expect.poll(() => writes).toEqual(['disable', 'deploy']);
            }
        });
    });
}

for (const surface of ['classic', 'guided']) test(`A stale list and stale preflight preserve Disable until a fresh ${surface} Enable is accepted`, async ({ page }) => {
    const editor = editorFixture(orderedChannel('overlap', true));
    const stale = structuredClone(editor.channel);
    let listReads = 0;
    await mockEngine(page, {
        ...editor.routes,
        'GET /channels': () => { listReads++; return { list: { channel: [stale] } }; },
        'GET /channels/overlap': () => ({ channel: editor.enabledWrites.length ? editor.channel : stale }),
        'POST /channels/overlap/enabled/false': () => { editor.channel.exportData.metadata.enabled = false; return ''; }
    });
    await disableAndRefresh(page, () => listReads);
    await editOverlap(page);
    await channelNameInput(page).fill('Renamed overlap');
    await button(page, 'Save Changes').click();
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await expect(enabledState).toBeVisible();
    expect(editor.enabledWrites).toEqual([]);
    await button(enabledState, 'Save Disabled').click();
    await expect.poll(() => editor.enabledWrites).toEqual([false]);
    await expect(button(page, 'Save Changes')).not.toBeVisible();
    await expect(enabledCheckbox(page)).not.toBeChecked();

    if (surface === 'guided') {
        const enabled = await openWizardChannelOptions(page);
        await enabled.check();
        await page.locator('.wiz-step', { hasText: 'Review' }).click();
        await page.getByRole('main').getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    } else {
        await enabledCheckbox(page).check();
        await deployChannel(page, 'Save and Deploy');
    }
    await expect.poll(() => editor.deploys).toBe(1);
    expect(editor.enabledWrites).toEqual([false, true]);
});

test('A later Enable remains enabled when a rename resolves an earlier Disable receipt', async ({ page }) => {
    const overlap = orderedChannel('overlap', true);
    overlap.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    const editor = editorFixture(overlap);
    let listReads = 0;
    let validatorAvailable = false;
    let validations = 0;
    await mockEngine(page, {
        ...editor.routes,
        'GET /channels': () => { listReads++; return { list: { channel: [editor.channel] } }; },
        'POST /channels/overlap/enabled/false': () => {
            editor.channel.exportData.metadata.enabled = false;
            // A second client enables the channel before the first list refresh.
            // The engine's enabled endpoint does not advance revision or lastModified.
            editor.channel.exportData.metadata.enabled = true;
            return '';
        },
        'POST /javascript/_validate': () => {
            validations++;
            return validatorAvailable ? { error: null } : { __status: 503, body: { error: 'Validator unavailable' } };
        }
    });
    await disableAndRefresh(page, () => listReads);
    const readsAfterDisable = listReads;
    await button(page, 'Refresh').click();
    await expect.poll(() => listReads).toBeGreaterThan(readsAfterDisable);
    await expect(button(page, 'Refresh')).toBeEnabled();
    await expect(button(page, 'Disable Channel')).toBeVisible();
    await editOverlap(page);
    await expect(enabledCheckbox(page)).toBeChecked();

    await deployChannel(page);
    const warning = dialog(page, 'Warning');
    await expect(warning).toContainText(enableBeforeDeploy);
    expect(editor.deploys).toBe(0);
    await close(warning);

    const name = channelNameInput(page);
    await name.fill('Renamed overlap');
    const save = button(page, 'Save Changes');
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await save.click();
    await button(enabledState, 'Cancel').click();
    await expect(save).toBeEnabled();
    await expect(name).toHaveValue('Renamed overlap');
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(editor.enabledWrites).toEqual([]);

    await save.click();
    await button(enabledState, 'Save Enabled').click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('Validation unavailable');
    expect(editor.enabledWrites).toEqual([]);
    await close(error);

    validatorAvailable = true;
    await save.click();
    await button(enabledState, 'Save Enabled').click();
    await expect.poll(() => editor.enabledWrites).toEqual([true]);
    expect(validations).toBe(8);
    await expect(save).not.toBeVisible();
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(editor.channel.name).toBe('Renamed overlap');

    await deployChannel(page);
    await expect.poll(() => editor.deploys).toBe(1);
});

test('A save retry stops if the confirmed disabled state changes before the overwrite', async ({ page }) => {
    const overlap = orderedChannel('overlap', true);
    overlap.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    const staleEditor = structuredClone(overlap);
    let reads = 0;
    const writes: boolean[] = [];
    await mockChannels(page, [overlap], {
        'GET /channels/overlap': () => ({ channel: reads++ === 0 ? staleEditor : overlap }),
        'POST /channels/overlap/enabled/false': () => { overlap.exportData.metadata.enabled = false; return ''; },
        'PUT /channels/overlap': (request: Request) => {
            const submitted = request.postDataJSON().channel;
            writes.push(submitted.exportData.metadata.enabled);
            if (writes.length === 1) {
                // A competing save after the verification GET makes the PUT
                // return false. Another client also enables that saved model.
                overlap.revision++;
                overlap.exportData.metadata.lastModified.time += 2000;
                overlap.exportData.metadata.enabled = true;
                return false;
            }
            Object.assign(overlap, submitted);
            return true;
        }
    });
    await startListAction(page, 'Disable', 'overlap');
    await expect(button(page, 'Enable Channel')).toBeVisible();
    await editOverlap(page);
    await expect(enabledCheckbox(page)).toBeChecked();
    const name = channelNameInput(page);
    await name.fill('Renamed overlap');
    const save = button(page, 'Save Changes');
    await save.click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('The saved channel changed while preparing to save.');
    expect(writes).toEqual([false]);
    expect(overlap.exportData.metadata.enabled).toBe(true);
    await close(error);

    await expect(name).toHaveValue('Renamed overlap');
    await save.click();
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await button(enabledState, 'Cancel').click();
    expect(writes).toEqual([false]);
});

for (const [action, duringConfirmation] of [
    ['Save', false], ['Deploy', false], ['Deploy', true], ['Save and Deploy', true]
] as const) {
    const title = duringConfirmation
        ? `${action} stops when Disable loses its response during confirmation`
        : `${action} stops when the earlier list write loses its response`;
    test(title, async ({ page }) => {
        const saveOnly = action === 'Save';
        const overlap = orderedChannel('overlap', !saveOnly);
        const receipt = gate();
        const writes: string[] = [];
        await mockChannels(page, [overlap], {
            [`POST /channels/overlap/enabled/${saveOnly}`]: async () => {
                writes.push('list request');
                await receipt.hold();
                return { __status: 502, body: { error: 'Channel action response lost' } };
            },
            'PUT /channels/overlap': (request: Request) => {
                writes.push('save');
                Object.assign(overlap, request.postDataJSON().channel);
                return true;
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        await withHeldResponses([receipt], async () => {
            await startListAction(page, saveOnly ? 'Enable' : 'Disable', 'overlap');
            await expect.poll(() => writes).toEqual(['list request']);
            await editOverlap(page);
            if (action !== 'Deploy') await channelNameInput(page).fill('Renamed overlap');
            if (saveOnly) {
                await button(page, 'Open in Wizard').click();
                await button(page, 'Save Changes').click();
            } else {
                await button(page, 'Deploy Channel').click();
            }
            const confirm = button(page, action);
            if (!duringConfirmation) {
                if (!saveOnly) await confirm.click();
                const busy = page.getByText(saveOnly ? 'Saving changes…' : 'Deploying channel…', { exact: true });
                await expect(busy).toBeVisible();
                receipt.open();
                await expect(page.getByText(/Channel action response lost/)).toBeVisible();
                await expect(busy).not.toBeVisible();
                expect(writes).toEqual(['list request']);
                return;
            }

            await expect(confirm).toBeVisible();
            receipt.open();
            const error = dialog(page, 'Error');
            await expect(error).toContainText('Channel action response lost');
            await close(error);
            await confirm.click();
            const warning = dialog(page, 'Warning');
            await expect(warning).toContainText('The Disable action outcome is unknown.');
            expect(writes).toEqual(['list request']);
            await close(warning);

            // The lost list request did not reach the engine. A new confirmation
            // checks the channel again and may proceed without the earlier receipt.
            await deployChannel(page, action);
            const retryWrites = action === 'Save and Deploy' ? ['save', 'deploy'] : ['deploy'];
            await expect.poll(() => writes).toEqual(['list request', ...retryWrites]);
        });
    });
}
