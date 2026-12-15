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
const close = (modal: Locator) => button(modal, 'Close').last().click();
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true });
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

function channelFixture(id: string, enabled: boolean) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: { enabled } };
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

function channelList(channels: ReturnType<typeof makeChannel>[]) {
    const writes: string[] = [];
    const find = (id: string) => channels.find(channel => channel.id === id);
    return {
        writes, find,
        routes: {
            'GET /channels': () => ({ list: { channel: channels } }),
            'GET /channels/*': (request: Request) => ({ channel: find(new URL(request.url()).pathname.split('/').at(-1)!) }),
            'POST /channels/*/enabled/*': (request: Request) => {
                const [id, , enabled] = new URL(request.url()).pathname.split('/').slice(-3);
                find(id).exportData.metadata.enabled = enabled === 'true';
                writes.push(`${id}=${enabled}`);
                return '';
            }
        }
    };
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

async function selectChannels(page: Page, channels: { name: string }[]) {
    for (const [index, channel] of channels.entries()) {
        await cell(page, channel.name).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
}

async function startListAction(page: Page, action: 'Enable' | 'Disable', channels: { name: string }[]) {
    await page.goto('/channels');
    await selectChannels(page, channels);
    await button(page, `${action} Channel`).click();
}

async function remountChannelList(page: Page) {
    await button(page, 'Dashboard').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('row').filter({ hasText: 'Demo Started' }).first()).toBeVisible();
    await button(page, 'Channels').click();
}

async function saveAndDeploy(page: Page, surface: 'edit' | 'guided' = 'edit') {
    if (surface === 'guided') {
        await button(page, 'Save & Deploy').click();
    } else {
        await button(page, 'Deploy Channel').click();
        await button(dialog(page, 'Deploy Channel'), 'Save and Deploy').click();
    }
}

for (const [surface, lostReceipt] of [['edit', false], ['guided', false], ['edit', true]] as const) {
    const title = lostReceipt
        ? 'fixing scripts after a lost invalid-save receipt requires a new Enable choice before deployment'
        : `${surface} saves a channel with an invalid script disabled and suppresses the requested deploy`;
    test(title, async ({ page }) => {
        const channel = lostReceipt ? channelFixture('lost-invalid-save', false) : makeChannel('scripts');
        channel.deployScript = invalidScript;
        const editor = editorFixture(channel);
        const validated: string[] = [];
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

        if (!lostReceipt) await close(warning(page));
        await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
        await page.locator('textarea.ce-area').fill('return;');
        await saveAndDeploy(page);
        await expect(warning(page)).toContainText(enableBeforeDeploy);
        expect(editor.enabledWrites).toEqual([false, false]);
        expect(editor.deploys).toBe(0);

        if (lostReceipt) {
            await close(warning(page));
            await page.getByRole('tab', { name: 'Summary', exact: true }).click();
            await enabled.check();
            await saveAndDeploy(page);
            await expect.poll(() => editor.deploys).toBe(1);
            expect(editor.enabledWrites).toEqual([false, false, true]);
        }
    });
}

test('an Enabled-only retry keeps the draft dirty when another client enables it during validation', async ({ page }) => {
    const channel = makeChannel('scripts');
    channel.deployScript = invalidScript;
    const editor = editorFixture(channel);
    let retry = false;
    await mockEngine(page, {
        ...editor.routes,
        'POST /javascript/_validate': (request: Request) => {
            if (retry && request.postData() === invalidScript) editor.channel.exportData.metadata.enabled = true;
            return validate(request);
        },
    });
    await page.goto('/channels/scripts/edit');
    const save = button(page, 'Save Changes');
    const enabled = enabledCheckbox(page);
    await channelNameInput(page).fill('Invalid script');
    await save.click();
    await expect(warning(page)).toContainText('Channel saved disabled');
    await close(warning(page));
    await expect(enabled).not.toBeChecked();

    retry = true;
    await enabled.check();
    await save.click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('The saved channel changed');
    await close(error);
    await expect(save).toBeVisible();
    await expect(enabled).toBeChecked();
    expect(editor.channel.exportData.metadata.enabled).toBe(true);
    expect(editor.enabledWrites).toEqual([false]);
});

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
    await startListAction(page, 'Enable', channels);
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
        await startListAction(page, 'Enable', channels);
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
                await selectChannels(page, channels);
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
                    const secondRow = page.getByRole('row').filter({ has: cell(page, second.name) });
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
        const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(page, channel.name) });
        await withHeldResponses([validation], async () => {
            await startListAction(page, 'Enable', [first, peer, overlap]);
            await expect.poll(() => validation.started).toBe(true);

            await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await cell(page, first.name).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Disable Channel', exact: true }).click();
            await expect(row(first).getByText('Disabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false']);

            validation.open();
            await expect(row(peer).getByText('Enabled', { exact: true })).toBeVisible();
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
    const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(page, channel.name) });
    await withHeldResponses([disable], async () => {
        await startListAction(page, 'Disable', channels);
        await expect.poll(() => disable.started).toBe(true);

        await remountChannelList(page);
        await expect(button(page, 'Disable Channel')).toBeVisible();
        await cell(page, overlap.name).click();
        await cell(page, overlap.name).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Enable Channel', exact: true }).click();
        await expect(row(overlap).getByText('Enabled', { exact: true })).toBeVisible();
        expect(writes).toEqual(['overlap=true']);

        disable.open();
        await expect(row(peer).getByText('Disabled', { exact: true })).toBeVisible();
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
        const targetRow = page.getByRole('row').filter({ has: cell(page, target.name) });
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

for (const [state, title, message] of [
    ['disabled', 'Warning', enableBeforeDeploy],
    ['invalid', 'Warning', 'is invalid'],
    ['missing', 'Channel Deployment Failed', 'The saved channel is no longer available'],
    ['lookup failed', 'Channel Deployment Failed', 'Channel lookup unavailable']
] as const) {
    test(`classic deployment rechecks a saved channel that became ${state} while confirming`, async ({ page }) => {
        const channel = channelFixture('fresh-deploy', true);
        const editor = editorFixture(channel);
        let changed = false;
        const latest = {
            disabled: { channel: { ...channel, exportData: { metadata: { enabled: false } } } },
            invalid: { channel: invalidPlaceholder(channel) },
            missing: { channel: null },
            'lookup failed': { __status: 503, body: { error: 'Channel lookup unavailable' } }
        }[state];
        await mockEngine(page, {
            ...editor.routes,
            'GET /channels/fresh-deploy': () => changed ? latest : { channel },
        });
        await page.goto('/channels/fresh-deploy/edit');
        await button(page, 'Deploy Channel').click();
        const confirmation = dialog(page, 'Deploy Channel');
        await expect(confirmation).toBeVisible();
        changed = true;
        await button(confirmation, 'Deploy').click();
        await expect(dialog(page, title)).toContainText(message);
        expect(editor.deploys).toBe(0);
        await expect(page).toHaveURL(/\/channels\/fresh-deploy\/edit$/);
    });
}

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
