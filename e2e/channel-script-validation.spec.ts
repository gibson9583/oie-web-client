import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const syntaxError = 'Error on line 1: syntax error.';
const enableBeforeDeploy = 'Enable and save the channel before deploying.';
const compilerOffline = { __status: 503, body: { error: 'Compiler offline' } };
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const warning = (page: Page) => dialog(page, 'Warning');
const close = (modal: Locator) => modal.getByRole('button', { name: 'Close', exact: true }).last().click();
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true });
const validate = (request: Request) => ({ error: request.postData() === invalidScript ? syntaxError : null });

function gate() {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    return { open, wait };
}

function channelFixture(id: string, enabled: boolean) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: { enabled } };
    return channel;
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
        await dialog(page, 'Deploy Channel').getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    }
}

for (const surface of ['edit', 'guided'] as const) {
    test(`${surface} saves a channel with an invalid script disabled and suppresses the requested deploy`, async ({ page }) => {
        const channel = makeChannel('scripts');
        channel.deployScript = invalidScript;
        const editor = editorFixture(channel);
        const validated: string[] = [];
        const scripts = [channel.deployScript, channel.undeployScript, channel.preprocessingScript, channel.postprocessingScript];
        await mockEngine(page, {
            ...editor.routes,
            'POST /javascript/_validate': (request: Request) => {
                validated.push(request.postData() || '');
                return validate(request);
            },
        });
        if (surface === 'edit') await page.route('**/vendor/monaco/**', route => route.abort());
        await page.goto(`/channels/scripts/${surface}`);
        await page.locator('.view-body input').first().fill('Scripts draft');
        await saveAndDeploy(page, surface);
        await expect(warning(page)).toContainText('Channel saved disabled');
        await expect(warning(page)).toContainText(`Deploy script: ${syntaxError}`);
        expect(editor.enabledWrites).toEqual([false]);
        expect(validated.sort()).toEqual(scripts.sort());
        expect(editor.deploys).toBe(0);

        if (surface === 'edit') {
            await close(warning(page));
            await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
            await page.locator('textarea.ce-area').fill('return;');
            await saveAndDeploy(page);
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.enabledWrites).toEqual([false, false]);
            expect(editor.deploys).toBe(0);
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
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    await page.locator('.view-body input').first().fill('Invalid script');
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

test('a mixed Enable skips invalid scripts, validator outages, changed scripts and invalid channel placeholders', async ({ page }) => {
    const channels = ['Good', 'Invalid', 'Unavailable', 'Changed', 'Missing', 'Became invalid'].map(name => {
        const channel = channelFixture(name.toLowerCase().replaceAll(' ', '-'), false);
        channel.name = name;
        return channel;
    });
    const list = channelList(channels);
    const placeholder = (id: string, name: string) => `<channel version="4.6.0"><id>${id}</id><name>${name}</name>`
        + '<revision>3</revision><nextMetaDataId>1</nextMetaDataId>'
        + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
        + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/>'
        + '<exportData><metadata><enabled>false</enabled></metadata></exportData></channel>';
    let changedReads = 0, becameInvalidReads = 0;
    await mockEngine(page, {
        ...list.routes,
        'GET /channels/invalid': { channel: { ...list.find('invalid'), deployScript: invalidScript } },
        'GET /channels/unavailable': { channel: { ...list.find('unavailable'), deployScript: '// unavailable' } },
        'GET /channels/changed': () => {
            const channel = list.find('changed');
            return { channel: ++changedReads === 1 ? channel : { ...channel, deployScript: invalidScript } };
        },
        'GET /channels/missing': placeholder('missing', 'Missing'),
        'GET /channels/became-invalid': () => ++becameInvalidReads === 1
            ? { channel: list.find('became-invalid') }
            : placeholder('became-invalid', 'Became invalid'),
        'POST /javascript/_validate': (request: Request) =>
            request.postData() === '// unavailable' ? compilerOffline : validate(request),
    });
    await page.goto('/channels');
    await selectChannels(page, channels);
    await button(page, 'Enable Channel').click();
    await expect(warning(page)).toContainText('Invalid: Deploy script');
    await expect(warning(page)).toContainText('Unavailable: Validation unavailable for the Deploy script');
    await expect(warning(page)).toContainText('Changed: The channel changed during validation');
    await expect(warning(page)).toContainText('Missing: The saved channel is unavailable or invalid.');
    await expect(warning(page)).toContainText('Became invalid: The saved channel is unavailable or invalid.');
    expect(list.writes).toEqual(['good=true']);
});

test('Enable skips remote disables and saves observed after validation', async ({ page }) => {
    const channels = ['good', 'revised', 'disabled', 'pruned'].map(id => channelFixture(id, false));
    const [good, revised, disabled, pruned] = channels;
    const list = channelList(channels);
    // The engine treats a missing enabled flag as enabled.
    disabled.exportData = { metadata: {} };
    pruned.exportData = { metadata: {
        enabled: false, lastModified: { time: 1770000000100, timezone: 'UTC' }, pruningSettings: { pruneMetaDataDays: 30 }
    } };
    function changeOnSecondRead(channel: typeof good, update: () => void) {
        let reads = 0;
        return () => {
            if (++reads === 2) update();
            return { channel };
        };
    }
    await mockEngine(page, {
        ...list.routes,
        'GET /channels/revised': changeOnSecondRead(revised, () => {
            revised.revision++;
            revised.destinationConnectors.connector[0].properties.channelId = good.id;
        }),
        'GET /channels/disabled': changeOnSecondRead(disabled, () => { disabled.exportData.metadata.enabled = false; }),
        'GET /channels/pruned': changeOnSecondRead(pruned, () => { pruned.exportData.metadata.pruningSettings.pruneMetaDataDays = 15; }),
    });
    await page.goto('/channels');
    await selectChannels(page, channels);
    const enable = button(page, 'Enable Channel');
    await enable.click();
    for (const channel of [revised, disabled, pruned]) {
        await expect(warning(page)).toContainText(`${channel.name}: The channel changed during validation`);
    }
    expect(list.writes).toEqual(['good=true']);

    await close(warning(page));
    await cell(page, revised.name).click();
    await enable.click();
    await expect.poll(() => list.writes).toEqual(['good=true', 'revised=true']);
});

test('mixed Enable checks tags shared by reference against the original list', async ({ page }) => {
    const channels = ['owner', 'removed', 'unchanged'].map(id => channelFixture(id, false));
    const list = channelList(channels);
    const tag = { id: 'approved', name: 'Approved', channelIds: { string: channels.map(channel => channel.id) } };
    const reference = { '@reference': '../../../../channel/exportData/channelTags/channelTag' };
    for (const [index, channel] of channels.entries()) {
        channel.exportData.channelTags = { channelTag: index ? reference : tag };
    }
    await mockEngine(page, {
        ...list.routes,
        'GET /channels/*': (request: Request) => {
            const channel = list.find(new URL(request.url()).pathname.split('/').at(-1)!);
            const channelTags = channel.id === 'removed' && list.writes.length ? null : { channelTag: tag };
            return { channel: { ...channel, exportData: { ...channel.exportData, channelTags } } };
        },
    });
    await page.goto('/channels');
    await selectChannels(page, channels);
    await button(page, 'Enable Channel').click();
    await expect(warning(page)).toContainText(`${list.find('removed').name}: The saved channel changed.`);
    expect(list.writes).toEqual(['owner=true', 'unchanged=true']);
});

test('mixed Enable skips remote changes while selected channels are queued', async ({ page }) => {
    const channels = ['first', 'disabled', 'revised', 'stamped', 'tagged', 'dependent']
        .map(id => channelFixture(id, id === 'disabled'));
    const [first, disabled, revised, stamped, tagged, dependent] = channels;
    for (const channel of channels) {
        channel.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    }
    first.exportData.dependencyIds = { string: [revised.id, stamped.id] };
    tagged.exportData.channelTags = { channelTag: { id: 'approved', name: 'Approved' } };
    first.deployScript = '// hold first channel validation';
    let validating = false;
    const validation = gate();
    const list = channelList(channels);
    await mockEngine(page, {
        ...list.routes,
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === first.deployScript) {
                validating = true;
                await validation.wait;
            }
            return { error: null };
        },
    });
    try {
        await page.goto('/channels');
        await selectChannels(page, channels);
        await button(page, 'Enable Channel').click();
        await expect.poll(() => validating).toBe(true);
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
        expect(list.writes).toEqual(['first=true']);
    } finally {
        validation.open();
    }
});

for (const enabled of [true, false]) {
    for (const surface of ['task pane', 'row menu', 'remounted task pane']) {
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
                    await pendingWrite.wait;
                    return { __status: 502, body: { error: 'ENGINE_UNREACHABLE', message } };
                },
            });
            const filter = page.getByPlaceholder('Enter channel tag or name');
            try {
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
                    await expect(cell(page, first.name)).toHaveCount(0);
                    await expect(cell(page, second.name)).toHaveCount(0);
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
            } finally {
                pendingWrite.open();
            }
        });
    }
}

for (const validationError of [null, syntaxError]) {
    test(`a newer Disable supersedes an Enable batch with ${validationError ? 'failed' : 'successful'} pending validation`, async ({ page }) => {
        const channels = ['first', 'overlap', 'peer'].map(id => channelFixture(id, id === 'first'));
        const [first, overlap, peer] = channels;
        first.deployScript = '// held validation';
        let validating = false;
        const validation = gate();
        const { routes, writes } = channelList(channels);
        await mockEngine(page, {
            ...routes,
            'POST /javascript/_validate': async (request: Request) => {
                if (request.postData() !== first.deployScript) return { error: null };
                validating = true;
                await validation.wait;
                return { error: validationError };
            },
        });
        const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(page, channel.name) });
        try {
            await page.goto('/channels');
            await selectChannels(page, [first, peer, overlap]);
            await button(page, 'Enable Channel').click();
            await expect.poll(() => validating).toBe(true);

            await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await cell(page, first.name).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Disable Channel', exact: true }).click();
            await expect(row(first).getByText('Disabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false']);

            validation.open();
            await expect(row(peer).getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false', 'peer=true']);
            await expect(warning(page)).toHaveCount(0);
        } finally {
            validation.open();
        }
    });
}

test('a newer Enable skips the same channel in a pending Disable batch across navigation', async ({ page }) => {
    const channels = ['first', 'overlap', 'peer'].map(id => channelFixture(id, id !== 'overlap'));
    const [first, overlap, peer] = channels;
    let disabling = false;
    const disable = gate();
    const { routes, writes } = channelList(channels);
    await mockEngine(page, {
        ...routes,
        'POST /channels/*/enabled/*': async (request: Request) => {
            if (new URL(request.url()).pathname.endsWith(`/${first.id}/enabled/false`)) {
                disabling = true;
                await disable.wait;
            }
            return routes['POST /channels/*/enabled/*'](request);
        },
    });
    const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(page, channel.name) });
    try {
        await page.goto('/channels');
        await selectChannels(page, channels);
        await button(page, 'Disable Channel').click();
        await expect.poll(() => disabling).toBe(true);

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
    } finally {
        disable.open();
    }
});

for (const change of ['enable', 'rename', 'invalid scripts'] as const) {
    test(`a pending Disable respects the accepted editor ${change} while readback is pending`, async ({ page }) => {
        const channels = ['first', 'overlap', 'peer'].map(id => channelFixture(id, id !== 'overlap'));
        const [first, overlap, peer] = channels;
        if (change === 'invalid scripts') overlap.deployScript = invalidScript;
        const batch = gate();
        const readback = gate();
        const list = channelList(channels);
        const writes: string[] = [];
        let accepted = false, readingBack = false;
        await mockEngine(page, {
            'GET /channels': list.routes['GET /channels'],
            'GET /channels/*': list.routes['GET /channels/*'],
            'GET /channels/overlap': async () => {
                if (accepted) {
                    readingBack = true;
                    await readback.wait;
                }
                return { channel: overlap };
            },
            'PUT /channels/overlap': (request: Request) => {
                Object.assign(overlap, request.postDataJSON().channel);
                writes.push(`save=${overlap.exportData.metadata.enabled}`);
                accepted = true;
                return true;
            },
            'POST /javascript/_validate': validate,
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = new URL(request.url()).pathname.split('/').at(-3)!;
                list.find(id).exportData.metadata.enabled = false;
                writes.push(`disable=${id}`);
                if (id === first.id) await batch.wait;
                return '';
            },
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, channels);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable=first']);

            await cell(page, first.name).click({ modifiers: ['ControlOrMeta'] });
            await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await button(page, 'Edit Channel').click();
            if (change === 'rename') await page.locator('.view-body input').first().fill('Renamed overlap');
            else await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
            await button(page, 'Save Changes').click();
            await expect.poll(() => readingBack).toBe(true);

            batch.open();
            await expect.poll(() => writes.at(-1)).toBe('disable=peer');
            if (change === 'enable') {
                await expect(warning(page)).toContainText(`${overlap.name}: The saved channel changed.`);
                expect(writes).toEqual(['disable=first', 'save=true', 'disable=peer']);
                expect(overlap.exportData.metadata.enabled).toBe(true);
            } else {
                expect(writes).toEqual(['disable=first', 'save=false', 'disable=overlap', 'disable=peer']);
                await expect(warning(page)).toHaveCount(0);
            }
        } finally {
            readback.open();
            batch.open();
        }
    });
}

for (const settled of [false, true]) {
    test(`newer Enable follows a local Disable ${settled ? 'before its list refresh' : 'still in flight'}`, async ({ page }) => {
        const channels = ['first', 'target', 'peer'].map(id => channelFixture(id, id !== 'first'));
        const [first, target, peer] = channels;
        first.deployScript = '// hold first channel validation';
        const heldDisable = settled ? peer : target;
        let disabling = false, validating = false;
        const disable = gate();
        const validation = gate();
        const { routes, writes } = channelList(channels);
        await mockEngine(page, {
            ...routes,
            'POST /javascript/_validate': async (request: Request) => {
                if (request.postData() === first.deployScript) {
                    validating = true;
                    await validation.wait;
                }
                return { error: null };
            },
            'POST /channels/*/enabled/*': async (request: Request) => {
                if (new URL(request.url()).pathname.endsWith(`/${heldDisable.id}/enabled/false`)) {
                    disabling = true;
                    await disable.wait;
                }
                return routes['POST /channels/*/enabled/*'](request);
            },
        });
        const targetRow = page.getByRole('row').filter({ has: cell(page, target.name) });
        try {
            await page.goto('/channels');
            await cell(page, target.name).click();
            if (settled) await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
            await button(page, 'Disable Channel').click();
            await expect.poll(() => disabling).toBe(true);

            await cell(page, first.name).click({ modifiers: ['ControlOrMeta'] });
            await button(page, 'Enable Channel').click();
            await expect.poll(() => validating).toBe(true);
            disable.open();
            await expect(targetRow.getByText('Disabled', { exact: true })).toBeVisible();

            validation.open();
            await expect(targetRow.getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(settled
                ? ['target=false', 'peer=false', 'first=true', 'target=true', 'peer=true']
                : ['target=false', 'first=true', 'target=true']);
            await expect(warning(page)).toHaveCount(0);
        } finally {
            disable.open();
            validation.open();
        }
    });
}

for (const absent of [false, true]) {
    test(`channel save ${absent ? 'works without the optional plugin' : 'blocks enabled saves when the validator fails'}`, async ({ page }) => {
        const editor = editorFixture(makeChannel('optional-validator'));
        await mockEngine(page, {
            ...editor.routes,
            'GET /webplugins': absent ? { __status: 404 } : [],
            'GET /extensions/websupport/webplugins': { __status: 404 },
            'POST /javascript/_validate': compilerOffline,
        });
        await page.goto('/channels/optional-validator/edit');
        if (absent) {
            const unsupported = warning(page).filter({ hasText: 'The Web Support plugin is not installed' });
            await close(unsupported);
        }
        await page.locator('.view-body input').first().fill('Script changes');
        await button(page, 'Save Changes').click();
        if (absent) await expect.poll(() => editor.enabledWrites).toEqual([true]);
        else {
            await expect(dialog(page, 'Error')).toContainText('Validation unavailable');
            expect(editor.enabledWrites).toEqual([]);
        }
    });
}

test('an explicitly disabled draft saves during a validator outage and deploy requires explicit re-enabling', async ({ page }) => {
    const editor = editorFixture(channelFixture('disabled-draft', false));
    let offline = true;
    await mockEngine(page, {
        ...editor.routes,
        'POST /javascript/_validate': () => offline ? compilerOffline : { error: null },
    });
    await page.goto('/channels/disabled-draft/edit');
    await page.locator('.view-body input').first().fill('Disabled script draft');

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

    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
    await saveAndDeploy(page);
    await expect.poll(() => editor.deploys).toBe(1);
    expect(editor.enabledWrites).toEqual([false, true]);
});

test('fixing scripts after a lost invalid-save receipt requires a new Enable choice before deployment', async ({ page }) => {
    const channel = channelFixture('lost-invalid-save', false);
    channel.deployScript = invalidScript;
    const editor = editorFixture(channel);
    await mockEngine(page, {
        ...editor.routes,
        'PUT /channels/lost-invalid-save': (request: Request) => {
            editor.save(request);
            return editor.enabledWrites.length === 1 ? { __status: 502, body: { error: 'Save receipt lost' } } : true;
        },
        'POST /javascript/_validate': validate,
    });
    await page.route('**/vendor/monaco/**', route => route.abort());
    await page.goto('/channels/lost-invalid-save/edit');
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    await enabled.check();
    await button(page, 'Save Changes').click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('Save receipt lost');
    await close(error);
    await expect(enabled).not.toBeChecked();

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

test('a script validation response from a retired session cannot save the channel', async ({ page }) => {
    const editor = editorFixture(makeChannel('script-session'));
    let validating = false;
    const validation = gate();
    await mockEngine(page, {
        ...editor.routes,
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === editor.channel.preprocessingScript) {
                validating = true;
                await validation.wait;
            }
            return { error: syntaxError };
        },
    });
    try {
        await page.goto('/channels/script-session/edit');
        await page.locator('.view-body input').first().fill('Unsaved script draft');
        await button(page, 'Save Changes').click();
        await expect.poll(() => validating).toBe(true);
        await page.evaluate(async () => {
            const session = await import(String('/core/engine-fetch.js'));
            session.discardEngineResponses();
        });
        validation.open();
        await expect(page.locator('.content-row')).not.toHaveAttribute('aria-busy', 'true');
        expect(editor.enabledWrites).toEqual([]);
        await expect(warning(page)).toHaveCount(0);
    } finally {
        validation.open();
    }
});

for (const unavailable of ['disabled', 'invalid', 'missing', 'lookup failed'] as const) {
    test(`classic deployment rechecks a saved channel that became ${unavailable} while confirming`, async ({ page }) => {
        const channel = makeChannel('fresh-deploy');
        const editor = editorFixture(channel);
        let changed = false;
        await mockEngine(page, {
            ...editor.routes,
            'GET /channels/fresh-deploy': () => {
                if (!changed) return { channel };
                if (unavailable === 'disabled') return { channel: { ...channel, exportData: { metadata: { enabled: false } } } };
                if (unavailable === 'invalid') return { channel: {
                    ...channel, description: 'This channel is invalid. Verify all required extensions are loaded correctly.',
                    nextMetaDataId: 1, sourceConnector: { filter: {}, transformer: {} }, destinationConnectors: null,
                    exportData: { metadata: { enabled: true } }
                } };
                if (unavailable === 'missing') return { channel: null };
                return { __status: 503, body: { error: 'Channel lookup unavailable' } };
            },
        });
        await page.goto('/channels/fresh-deploy/edit');
        await button(page, 'Deploy Channel').click();
        const confirmation = dialog(page, 'Deploy Channel');
        await expect(confirmation).toBeVisible();
        changed = true;
        await confirmation.getByRole('button', { name: 'Deploy', exact: true }).click();
        const failure = dialog(page, 'Channel Deployment Failed');
        if (unavailable === 'disabled') await expect(warning(page)).toContainText(enableBeforeDeploy);
        if (unavailable === 'invalid') await expect(warning(page)).toContainText('is invalid');
        if (unavailable === 'missing') await expect(failure).toContainText('The saved channel is no longer available');
        if (unavailable === 'lookup failed') await expect(failure).toContainText('Channel lookup unavailable');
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
    await page.locator('.view-body input').first().fill('Saved dependencies');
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
        await page.locator('.view-body input').first().fill('Debug scripts draft');
        await button(page, 'Debug Channel').click();
        const options = dialog(page, 'Debug Channel Deploy Options');
        await options.getByRole('checkbox', { name: 'Source connector scripts', exact: true }).check();
        await options.getByRole('checkbox', { name: 'Destination response transformer', exact: true }).check();

        if (disabledAfterSave) {
            await options.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
            await expect(warning(page)).toContainText(enableBeforeDeploy);
            expect(editor.enabledWrites).toEqual([true]);
            expect(editor.deploys).toBe(0);
        } else {
            const deploy = page.waitForRequest(request =>
                request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/debug-scripts/_deploy');
            await options.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
            expect(new URL((await deploy).url()).searchParams.get('debugOptions')).toBe('f,f,t,f,f,f,t');
        }
    });
}
