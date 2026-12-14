import type { Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const syntaxError = 'Error on line 1: syntax error.';
const warning = (page: import('@playwright/test').Page) => page.getByRole('dialog', { name: 'Warning', exact: true });

for (const surface of ['edit', 'guided'] as const) {
    test(`${surface} saves a channel with an invalid script disabled and suppresses the requested deploy`, async ({ page }) => {
        let channel = makeChannel('scripts');
        channel.deployScript = invalidScript;
        const submitted: boolean[] = [];
        const validated: string[] = [];
        let deploys = 0;
        const scripts = [channel.deployScript, channel.undeployScript, channel.preprocessingScript, channel.postprocessingScript];
        await mockEngine(page, {
            'GET /channels/scripts': () => ({ channel }),
            'PUT /channels/scripts': (req: Request) => {
                channel = req.postDataJSON().channel;
                submitted.push(channel.exportData.metadata.enabled);
                return true;
            },
            'POST /javascript/_validate': (req: Request) => {
                const script = req.postData() || '';
                validated.push(script);
                return { error: script === invalidScript ? syntaxError : null };
            },
            'POST /channels/scripts/_deploy': () => { deploys++; return ''; },
        });
        if (surface === 'edit') await page.route('**/vendor/monaco/**', route => route.abort());
        await page.goto(`/channels/scripts/${surface}`);
        await page.locator('.view-body input').first().fill('Scripts draft');
        if (surface === 'edit') {
            await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
                .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
        } else {
            await page.getByRole('button', { name: 'Save & Deploy', exact: true }).click();
        }
        await expect(warning(page)).toContainText('Channel saved disabled');
        await expect(warning(page)).toContainText(`Deploy script: ${syntaxError}`);
        expect(submitted).toEqual([false]);
        expect(validated.sort()).toEqual(scripts.sort());
        expect(deploys).toBe(0);

        if (surface === 'edit') {
            await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
            await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
            await page.locator('textarea.ce-area').fill('return;');
            await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
                .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
            await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
            expect(submitted).toEqual([false, false]);
            expect(deploys).toBe(0);
        }
    });
}

test('an Enabled-only retry keeps the draft dirty when another client enables it during validation', async ({ page }) => {
    let channel = makeChannel('scripts');
    channel.deployScript = invalidScript;
    let retry = false;
    const writes: boolean[] = [];
    await mockEngine(page, {
        'GET /channels/scripts': () => ({ channel }),
        'PUT /channels/scripts': (request: Request) => {
            channel = request.postDataJSON().channel;
            writes.push(channel.exportData.metadata.enabled);
            return true;
        },
        'POST /javascript/_validate': (request: Request) => {
            if (request.postData() !== invalidScript) return { error: null };
            if (retry) channel.exportData.metadata.enabled = true;
            return { error: syntaxError };
        },
    });
    await page.goto('/channels/scripts/edit');
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    await page.locator('.view-body input').first().fill('Invalid script');
    await save.click();
    await expect(warning(page)).toContainText('Channel saved disabled');
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(enabled).not.toBeChecked();

    retry = true;
    await enabled.check();
    await save.click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('The saved channel changed');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(save).toBeVisible();
    await expect(enabled).toBeChecked();
    expect(channel.exportData.metadata.enabled).toBe(true);
    expect(writes).toEqual([false]);
});

test('Enable checks fresh scripts, enabling only valid channels in a mixed selection', async ({ page }) => {
    const list = ['Good', 'Invalid', 'Unavailable', 'Changed'].map(name => {
        const channel = makeChannel(name.toLowerCase());
        channel.name = name;
        channel.exportData = { metadata: { enabled: false } };
        return channel;
    });
    let changedReads = 0;
    const enabled: string[] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: list } },
        'GET /channels/*': (req: Request) => {
            const channel = structuredClone(list.find(entry => entry.id === new URL(req.url()).pathname.split('/').at(-1)));
            if (channel.id === 'invalid') channel.deployScript = invalidScript;
            if (channel.id === 'unavailable') channel.deployScript = '// unavailable';
            if (channel.id === 'changed' && ++changedReads > 1) channel.deployScript = invalidScript;
            return { channel };
        },
        'POST /javascript/_validate': (req: Request) => {
            if (req.postData() === '// unavailable') return { __status: 503, body: { error: 'Compiler offline' } };
            return { error: req.postData() === invalidScript ? syntaxError : null };
        },
        'POST /channels/*/enabled/true': (req: Request) => {
            enabled.push(new URL(req.url()).pathname.split('/')[3]);
            return '';
        },
    });
    await page.goto('/channels');
    for (const [index, channel] of list.entries()) {
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect(warning(page)).toContainText('Invalid: Deploy script');
    await expect(warning(page)).toContainText('Unavailable: Validation unavailable for the Deploy script');
    await expect(warning(page)).toContainText('Changed: The channel changed during validation');
    expect(enabled).toEqual(['good']);
});

test('Enable skips remote disables and saves observed after validation', async ({ page }) => {
    const [good, revised, disabled, pruned] = ['good', 'revised', 'disabled', 'pruned'].map(id => makeChannel(id));
    const list = [good, revised, disabled, pruned];
    good.exportData = { metadata: { enabled: false } };
    revised.exportData = { metadata: { enabled: false } };
    // The engine treats a missing enabled flag as enabled.
    disabled.exportData = { metadata: {} };
    pruned.exportData = { metadata: {
        enabled: false, lastModified: { time: 1770000000100, timezone: 'UTC' }, pruningSettings: { pruneMetaDataDays: 30 }
    } };
    let revisedReads = 0;
    let disabledReads = 0;
    let prunedReads = 0;
    const enabled: string[] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: list } },
        'GET /channels/good': { channel: good },
        'GET /channels/revised': () => {
            if (++revisedReads === 2) {
                revised.revision++;
                revised.destinationConnectors.connector[0].properties.channelId = good.id;
            }
            return { channel: revised };
        },
        'GET /channels/disabled': () => {
            if (++disabledReads === 2) disabled.exportData.metadata.enabled = false;
            return { channel: disabled };
        },
        'GET /channels/pruned': () => {
            if (++prunedReads === 2) pruned.exportData.metadata.pruningSettings.pruneMetaDataDays = 15;
            return { channel: pruned };
        },
        'POST /channels/*/enabled/true': (request: Request) => {
            const id = new URL(request.url()).pathname.split('/')[3];
            list.find(channel => channel.id === id).exportData.metadata.enabled = true;
            enabled.push(id);
            return '';
        },
    });
    await page.goto('/channels');
    for (const [index, channel] of list.entries()) {
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
    const enable = page.getByRole('button', { name: 'Enable Channel', exact: true });
    await enable.click();
    await expect(warning(page)).toContainText(`${revised.name}: The channel changed during validation`);
    await expect(warning(page)).toContainText(`${disabled.name}: The channel changed during validation`);
    await expect(warning(page)).toContainText(`${pruned.name}: The channel changed during validation`);
    expect(enabled).toEqual(['good']);

    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('gridcell', { name: revised.name, exact: true }).click();
    await enable.click();
    await expect.poll(() => enabled).toEqual(['good', 'revised']);
});

test('mixed Enable checks tags shared by reference against the original list', async ({ page }) => {
    const list = ['owner', 'removed', 'unchanged'].map(id => makeChannel(id));
    const tag = { id: 'approved', name: 'Approved', channelIds: { string: list.map(channel => channel.id) } };
    const reference = { '@reference': '../../../../channel/exportData/channelTags/channelTag' };
    for (const [index, channel] of list.entries()) {
        channel.exportData = { metadata: { enabled: false }, channelTags: { channelTag: index ? reference : tag } };
    }
    const writes: string[] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: list } },
        'GET /channels/*': (request: Request) => {
            const channel = list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1));
            const channelTags = channel.id === 'removed' && writes.length ? null : { channelTag: tag };
            return { channel: { ...channel, exportData: { ...channel.exportData, channelTags } } };
        },
        'POST /javascript/_validate': { error: null },
        'POST /channels/*/enabled/true': (request: Request) => {
            writes.push(new URL(request.url()).pathname.split('/')[3]);
            return '';
        },
    });
    await page.goto('/channels');
    for (const [index, channel] of list.entries()) {
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect(warning(page)).toContainText(`${list[1].name}: The saved channel changed.`);
    expect(writes).toEqual(['owner', 'unchanged']);
});

test('mixed Enable skips remote changes while selected channels are queued', async ({ page }) => {
    const list = ['first', 'disabled', 'revised', 'stamped', 'tagged', 'dependent'].map(id => makeChannel(id));
    const [first, disabled, revised, stamped, tagged, dependent] = list;
    for (const channel of list) channel.exportData = { metadata: {
        enabled: channel === disabled, lastModified: { time: 1770000000100, timezone: 'UTC' }
    } };
    first.exportData.dependencyIds = { string: [revised.id, stamped.id] };
    tagged.exportData.channelTags = { channelTag: { id: 'approved', name: 'Approved' } };
    first.deployScript = '// hold first channel validation';
    let validating = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: string[] = [];
    await mockEngine(page, {
        'GET /channels': () => ({ list: { channel: list } }),
        'GET /channels/*': (request: Request) => ({ channel: list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1)) }),
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === first.deployScript) {
                validating = true;
                await gate;
            }
            return { error: null };
        },
        'POST /channels/*/enabled/true': (request: Request) => {
            writes.push(new URL(request.url()).pathname.split('/')[3]);
            return '';
        },
    });
    try {
        await page.goto('/channels');
        for (const [index, channel] of list.entries()) {
            await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
        }
        await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
        await expect.poll(() => validating).toBe(true);
        disabled.exportData.metadata.enabled = false;
        revised.revision++;
        stamped.exportData.metadata.lastModified.time++;
        first.exportData.dependencyIds.string.reverse();
        tagged.exportData.channelTags = null;
        dependent.exportData.dependencyIds = { string: revised.id };
        release();

        for (const channel of [disabled, revised, stamped, tagged, dependent]) {
            await expect(warning(page)).toContainText(`${channel.name}: The saved channel changed.`);
        }
        expect(writes).toEqual([first.id]);
    } finally { release(); }
});

test('Enable skips stock invalid channel placeholders on both reads and enables valid peers', async ({ page }) => {
    const list = ['Good', 'Missing', 'Changed'].map(name => {
        const channel = makeChannel(name.toLowerCase());
        channel.name = name;
        channel.exportData = { metadata: { enabled: false } };
        return channel;
    });
    const placeholder = (id: string, name: string) => `<channel version="4.6.0"><id>${id}</id><name>${name}</name>`
        + '<revision>3</revision><nextMetaDataId>1</nextMetaDataId>'
        + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
        + '<sourceConnector><filter/><transformer/></sourceConnector><destinationConnectors/>'
        + '<exportData><metadata><enabled>false</enabled></metadata></exportData></channel>';
    let changedReads = 0;
    const enabled: string[] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: list } },
        'GET /channels/good': { channel: list[0] },
        'GET /channels/missing': placeholder('missing', 'Missing'),
        'GET /channels/changed': () => ++changedReads === 1 ? { channel: list[2] } : placeholder('changed', 'Changed'),
        'POST /channels/*/enabled/true': (req: Request) => {
            enabled.push(new URL(req.url()).pathname.split('/')[3]);
            return '';
        },
    });
    await page.goto('/channels');
    for (const [index, channel] of list.entries()) {
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect(warning(page)).toContainText('Missing: The saved channel is unavailable or invalid.');
    await expect(warning(page)).toContainText('Changed: The saved channel is unavailable or invalid.');
    expect(enabled).toEqual(['good']);
});

for (const enabled of [true, false]) {
    for (const surface of ['task pane', 'row menu', 'remounted task pane']) {
        const action = enabled ? 'Enable Channel' : 'Disable Channel';
        const navigates = surface === 'remounted task pane';
        test(`${action} from the ${surface} keeps its targets and reports failures after ${navigates ? 'navigation' : 'filtering'}`, async ({ page }) => {
            const list = ['batch-first', 'batch-second', 'excluded'].map(id => makeChannel(id));
            const [first, second, excluded] = list;
            for (const channel of list) channel.exportData = { metadata: { enabled: !enabled } };
            const message = 'Could not reach the Open Integration Engine. Check the web administrator logs for details.';
            let listReads = 0;
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            const writes: string[] = [];
            await mockEngine(page, {
                'GET /channels': () => { listReads++; return { list: { channel: list } }; },
                'GET /channels/*': (request: Request) => ({ channel: list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1)) }),
                'POST /javascript/_validate': { error: null },
                'POST /channels/*/enabled/*': async (request: Request) => {
                    const [id, , flag] = new URL(request.url()).pathname.split('/').slice(-3);
                    writes.push(`${id}=${flag}`);
                    if (id === first.id) {
                        await gate;
                        return { __status: 502, body: { error: 'ENGINE_UNREACHABLE', message } };
                    }
                    list.find(channel => channel.id === id).exportData.metadata.enabled = flag === 'true';
                    return '';
                },
            });
            const cell = (channel: typeof first) => page.getByRole('gridcell', { name: channel.name, exact: true });
            const filter = page.getByPlaceholder('Enter channel tag or name');
            try {
                await page.goto('/channels');
                await cell(first).click();
                await cell(second).click({ modifiers: ['ControlOrMeta'] });
                await cell(excluded).click({ modifiers: ['ControlOrMeta'] });
                await filter.fill('batch-');
                await expect(cell(excluded)).toHaveCount(0);
                if (surface === 'row menu') await cell(first).click({ button: 'right' });
                await page.getByRole(surface === 'row menu' ? 'menuitem' : 'button', { name: action, exact: true }).click();
                await expect.poll(() => writes).toEqual([`${first.id}=${enabled}`]);

                if (navigates) {
                    await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
                    await expect(page).toHaveURL(/\/dashboard$/);
                    await expect(page.getByRole('row').filter({ hasText: 'Demo Started' }).first()).toBeVisible();
                    await page.getByRole('button', { name: 'Channels', exact: true }).click();
                    await expect(page.getByRole('button', { name: action, exact: true })).toBeVisible();
                } else {
                    await filter.fill('no matching channels');
                    await expect(cell(first)).toHaveCount(0);
                    await expect(cell(second)).toHaveCount(0);
                }
                const readsBeforeRelease = listReads;
                release();

                await expect.poll(() => listReads).toBeGreaterThan(readsBeforeRelease);
                expect(writes).toEqual([`${first.id}=${enabled}`, `${second.id}=${enabled}`]);
                const feedback = page.getByRole('dialog', { name: enabled ? 'Warning' : 'Error', exact: true });
                await expect(feedback).toContainText(enabled ? `${first.name}: ${message}` : message);
                if (navigates) {
                    await feedback.getByRole('button', { name: 'Close', exact: true }).last().click();
                    const secondRow = page.getByRole('row').filter({ has: cell(second) });
                    await expect(secondRow.getByText(enabled ? 'Enabled' : 'Disabled', { exact: true })).toBeVisible();
                }
            } finally { release(); }
        });
    }
}

for (const validationError of [null, syntaxError]) {
    test(`a newer Disable supersedes an Enable batch with ${validationError ? 'failed' : 'successful'} pending validation`, async ({ page }) => {
        const [first, overlap, peer] = ['first', 'overlap', 'peer'].map(id => makeChannel(id));
        const list = [first, overlap, peer];
        for (const channel of list) channel.exportData = { metadata: { enabled: channel === first } };
        first.deployScript = '// held validation';
        let validating = false;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: list } }),
            'GET /channels/*': (request: Request) => ({ channel: list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1)) }),
            'POST /javascript/_validate': async (request: Request) => {
                if (request.postData() !== first.deployScript) return { error: null };
                validating = true;
                await gate;
                return { error: validationError };
            },
            'POST /channels/*/enabled/*': (request: Request) => {
                const [id, , enabled] = new URL(request.url()).pathname.split('/').slice(-3);
                list.find(c => c.id === id).exportData.metadata.enabled = enabled === 'true';
                writes.push(`${id}=${enabled}`);
                return '';
            },
        });
        const cell = (channel: typeof first) => page.getByRole('gridcell', { name: channel.name, exact: true });
        const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(channel) });
        try {
            await page.goto('/channels');
            await cell(first).click();
            await cell(peer).click({ modifiers: ['ControlOrMeta'] });
            await cell(overlap).click({ modifiers: ['ControlOrMeta'] });
            await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
            await expect.poll(() => validating).toBe(true);

            await cell(peer).click({ modifiers: ['ControlOrMeta'] });
            await cell(first).click({ button: 'right' });
            await page.getByRole('menuitem', { name: 'Disable Channel', exact: true }).click();
            await expect(row(first).getByText('Disabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false']);

            release();
            await expect(row(peer).getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(['first=false', 'overlap=false', 'peer=true']);
            await expect(warning(page)).toHaveCount(0);
        } finally { release(); }
    });
}

test('a newer Enable skips the same channel in a pending Disable batch across navigation', async ({ page }) => {
    const [first, overlap, peer] = ['first', 'overlap', 'peer'].map(id => makeChannel(id));
    const list = [first, overlap, peer];
    for (const channel of list) channel.exportData = { metadata: { enabled: channel !== overlap } };
    let disabling = false;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: string[] = [];
    await mockEngine(page, {
        'GET /channels': () => ({ list: { channel: list } }),
        'GET /channels/*': (request: Request) => ({ channel: list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1)) }),
        'POST /channels/*/enabled/*': async (request: Request) => {
            const [id, , enabled] = new URL(request.url()).pathname.split('/').slice(-3);
            if (id === first.id) {
                disabling = true;
                await gate;
            }
            list.find(c => c.id === id).exportData.metadata.enabled = enabled === 'true';
            writes.push(`${id}=${enabled}`);
            return '';
        },
    });
    const cell = (channel: typeof first) => page.getByRole('gridcell', { name: channel.name, exact: true });
    const row = (channel: typeof first) => page.getByRole('row').filter({ has: cell(channel) });
    try {
        await page.goto('/channels');
        await cell(first).click();
        await cell(overlap).click({ modifiers: ['ControlOrMeta'] });
        await cell(peer).click({ modifiers: ['ControlOrMeta'] });
        await page.getByRole('button', { name: 'Disable Channel', exact: true }).click();
        await expect.poll(() => disabling).toBe(true);

        await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
        await expect(page).toHaveURL(/\/dashboard$/);
        await expect(page.getByRole('row').filter({ hasText: 'Demo Started' }).first()).toBeVisible();
        await page.getByRole('button', { name: 'Channels', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Disable Channel', exact: true })).toBeVisible();
        await cell(overlap).click();
        await cell(overlap).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Enable Channel', exact: true }).click();
        await expect(row(overlap).getByText('Enabled', { exact: true })).toBeVisible();
        expect(writes).toEqual(['overlap=true']);

        release();
        await expect(row(peer).getByText('Disabled', { exact: true })).toBeVisible();
        expect(writes).toEqual(['overlap=true', 'first=false', 'peer=false']);
    } finally { release(); }
});

for (const change of ['enable', 'rename', 'invalid scripts'] as const) {
    test(`a pending Disable respects the accepted editor ${change} while readback is pending`, async ({ page }) => {
        const [first, overlap, peer] = ['first', 'overlap', 'peer'].map(id => makeChannel(id));
        const list = [first, overlap, peer];
        for (const channel of list) channel.exportData = { metadata: { enabled: channel !== overlap } };
        if (change === 'invalid scripts') overlap.deployScript = invalidScript;
        let releaseBatch!: () => void, releaseReadback!: () => void;
        const batch = new Promise<void>(resolve => { releaseBatch = resolve; });
        const readback = new Promise<void>(resolve => { releaseReadback = resolve; });
        const writes: string[] = [];
        let accepted = false, readingBack = false;
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: list } }),
            'GET /channels/overlap': async () => {
                if (accepted) {
                    readingBack = true;
                    await readback;
                }
                return { channel: overlap };
            },
            'PUT /channels/overlap': (request: Request) => {
                Object.assign(overlap, request.postDataJSON().channel);
                writes.push(`save=${overlap.exportData.metadata.enabled}`);
                accepted = true;
                return true;
            },
            'POST /javascript/_validate': (request: Request) => ({ error: request.postData() === invalidScript ? syntaxError : null }),
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = new URL(request.url()).pathname.split('/').at(-3);
                list.find(channel => channel.id === id).exportData.metadata.enabled = false;
                writes.push(`disable=${id}`);
                if (id === first.id) await batch;
                return '';
            },
        });
        const cell = (channel: typeof first) => page.getByRole('gridcell', { name: channel.name, exact: true });
        try {
            await page.goto('/channels');
            await cell(first).click();
            await cell(overlap).click({ modifiers: ['ControlOrMeta'] });
            await cell(peer).click({ modifiers: ['ControlOrMeta'] });
            await page.getByRole('button', { name: 'Disable Channel', exact: true }).click();
            await expect.poll(() => writes).toEqual(['disable=first']);

            await cell(first).click({ modifiers: ['ControlOrMeta'] });
            await cell(peer).click({ modifiers: ['ControlOrMeta'] });
            await page.getByRole('button', { name: 'Edit Channel', exact: true }).click();
            if (change === 'rename') await page.locator('.view-body input').first().fill('Renamed overlap');
            else await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => readingBack).toBe(true);

            releaseBatch();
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
            releaseReadback();
            releaseBatch();
        }
    });
}

for (const settled of [false, true]) {
    test(`newer Enable follows a local Disable ${settled ? 'before its list refresh' : 'still in flight'}`, async ({ page }) => {
        const [first, target, peer] = ['first', 'target', 'peer'].map(id => makeChannel(id));
        const list = [first, target, peer];
        for (const channel of list) channel.exportData = { metadata: { enabled: channel !== first } };
        first.deployScript = '// hold first channel validation';
        const heldDisable = settled ? peer : target;
        let disabling = false, validating = false;
        let releaseDisable!: () => void, releaseValidation!: () => void;
        const disableGate = new Promise<void>(resolve => { releaseDisable = resolve; });
        const validationGate = new Promise<void>(resolve => { releaseValidation = resolve; });
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: list } }),
            'GET /channels/*': (request: Request) => ({ channel: list.find(c => c.id === new URL(request.url()).pathname.split('/').at(-1)) }),
            'POST /javascript/_validate': async (request: Request) => {
                if (request.postData() === first.deployScript) {
                    validating = true;
                    await validationGate;
                }
                return { error: null };
            },
            'POST /channels/*/enabled/*': async (request: Request) => {
                const [id, , enabled] = new URL(request.url()).pathname.split('/').slice(-3);
                if (id === heldDisable.id && enabled === 'false') {
                    disabling = true;
                    await disableGate;
                }
                list.find(channel => channel.id === id).exportData.metadata.enabled = enabled === 'true';
                writes.push(`${id}=${enabled}`);
                return '';
            },
        });
        const cell = (channel: typeof first) => page.getByRole('gridcell', { name: channel.name, exact: true });
        const targetRow = page.getByRole('row').filter({ has: cell(target) });
        try {
            await page.goto('/channels');
            await cell(target).click();
            if (settled) await cell(peer).click({ modifiers: ['ControlOrMeta'] });
            await page.getByRole('button', { name: 'Disable Channel', exact: true }).click();
            await expect.poll(() => disabling).toBe(true);

            await cell(first).click({ modifiers: ['ControlOrMeta'] });
            await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
            await expect.poll(() => validating).toBe(true);
            releaseDisable();
            await expect(targetRow.getByText('Disabled', { exact: true })).toBeVisible();

            releaseValidation();
            await expect(targetRow.getByText('Enabled', { exact: true })).toBeVisible();
            expect(writes).toEqual(settled
                ? ['target=false', 'peer=false', 'first=true', 'target=true', 'peer=true']
                : ['target=false', 'first=true', 'target=true']);
            await expect(warning(page)).toHaveCount(0);
        } finally {
            releaseDisable();
            releaseValidation();
        }
    });
}

for (const absent of [false, true]) {
    test(`channel save ${absent ? 'works without the optional plugin' : 'blocks enabled saves when the validator fails'}`, async ({ page }) => {
        const channel = makeChannel('optional-validator');
        let writes = 0;
        await mockEngine(page, {
            'GET /channels/optional-validator': { channel },
            'GET /webplugins': absent ? { __status: 404 } : [],
            'GET /extensions/websupport/webplugins': { __status: 404 },
            'POST /javascript/_validate': { __status: 503, body: { error: 'Compiler offline' } },
            'PUT /channels/optional-validator': () => { writes++; return true; },
        });
        await page.goto('/channels/optional-validator/edit');
        if (absent) {
            const unsupported = warning(page).filter({ hasText: 'The Web Support plugin is not installed' });
            await unsupported.getByRole('button', { name: 'Close', exact: true }).last().click();
        }
        await page.locator('.view-body input').first().fill('Script changes');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        if (absent) await expect.poll(() => writes).toBe(1);
        else {
            await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Validation unavailable');
            expect(writes).toBe(0);
        }
    });
}

test('an explicitly disabled draft saves during a validator outage and deploy requires explicit re-enabling', async ({ page }) => {
    let channel = makeChannel('disabled-draft');
    channel.exportData = { metadata: { enabled: false } };
    const enabledFlags: boolean[] = [];
    let offline = true, deploys = 0;
    await mockEngine(page, {
        'GET /channels/disabled-draft': () => ({ channel }),
        'PUT /channels/disabled-draft': (request: Request) => {
            channel = request.postDataJSON().channel;
            enabledFlags.push(channel.exportData.metadata.enabled);
            return true;
        },
        'POST /javascript/_validate': () => offline ? { __status: 503, body: { error: 'Compiler offline' } } : { error: null },
        'POST /channels/disabled-draft/_deploy': () => { deploys++; return ''; },
    });
    await page.goto('/channels/disabled-draft/edit');
    await page.locator('.view-body input').first().fill('Disabled script draft');

    const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
    const confirmation = page.getByRole('dialog', { name: 'Deploy Channel', exact: true });
    await deploy.click();
    await confirmation.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Channel saved disabled without script validation');
    expect(enabledFlags).toEqual([false]);
    expect(deploys).toBe(0);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    offline = false;
    await deploy.click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    // Debug Deploy also saves first. A working validator and an unchanged
    // disabled channel must never let that path send a deploy request.
    await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
    await page.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    expect(enabledFlags).toEqual([false]);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
    await deploy.click();
    await confirmation.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect.poll(() => deploys).toBe(1);
    expect(enabledFlags).toEqual([false, true]);
});

test('fixing scripts after a lost invalid-save receipt requires a new Enable choice before deployment', async ({ page }) => {
    let channel = makeChannel('lost-invalid-save');
    channel.exportData = { metadata: { enabled: false } };
    channel.deployScript = invalidScript;
    const enabledFlags: boolean[] = [];
    let deploys = 0;
    await mockEngine(page, {
        'GET /channels/lost-invalid-save': () => ({ channel }),
        'PUT /channels/lost-invalid-save': (request: Request) => {
            channel = request.postDataJSON().channel;
            enabledFlags.push(channel.exportData.metadata.enabled);
            return enabledFlags.length === 1 ? { __status: 502, body: { error: 'Save receipt lost' } } : true;
        },
        'POST /javascript/_validate': (request: Request) => ({ error: request.postData() === invalidScript ? syntaxError : null }),
        'POST /channels/lost-invalid-save/_deploy': () => { deploys++; return ''; },
    });
    await page.route('**/vendor/monaco/**', route => route.abort());
    await page.goto('/channels/lost-invalid-save/edit');
    const enabled = page.getByRole('checkbox', { name: 'Enabled', exact: true });
    await enabled.check();
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Save receipt lost');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(enabled).not.toBeChecked();

    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await page.locator('textarea.ce-area').fill('return;');
    const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
    const confirm = page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
        .getByRole('button', { name: 'Save and Deploy', exact: true });
    await deploy.click();
    await confirm.click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(enabledFlags).toEqual([false, false]);
    expect(deploys).toBe(0);

    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await enabled.check();
    await deploy.click();
    await confirm.click();
    await expect.poll(() => deploys).toBe(1);
    expect(enabledFlags).toEqual([false, false, true]);
});

test('guided deployment retry cannot deploy after the channel is saved disabled', async ({ page }) => {
    let channel = makeChannel('disabled-retry');
    let deploys = 0;
    await mockEngine(page, {
        'GET /channels/disabled-retry': () => ({ channel }),
        'PUT /channels/disabled-retry': (request: Request) => {
            channel = request.postDataJSON().channel;
            return true;
        },
        'POST /channels/disabled-retry/_deploy': () => {
            deploys++;
            return { __status: 503, body: { error: 'Deployment unavailable' } };
        },
    });
    await page.goto('/channels/disabled-retry/guided');
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    const failure = page.getByRole('dialog', { name: 'Channel Deployment Failed', exact: true });
    await expect(failure).toContainText('Deployment unavailable');
    await failure.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByRole('button', { name: 'Retry Deploy', exact: true })).toBeVisible();

    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await page.getByRole('checkbox', { name: 'Channel enabled', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(channel.exportData.metadata.enabled).toBe(false);
    expect(deploys).toBe(1);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.goto('/channels/disabled-retry/guided');
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(1);
});

test('a script validation response from a retired session cannot save the channel', async ({ page }) => {
    const channel = makeChannel('script-session');
    let held = false, writes = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /channels/script-session': { channel },
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === channel.preprocessingScript) {
                held = true;
                await gate;
            }
            return { error: syntaxError };
        },
        'PUT /channels/script-session': () => { writes++; return true; },
    });
    try {
        await page.goto('/channels/script-session/edit');
        await page.locator('.view-body input').first().fill('Unsaved script draft');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => held).toBe(true);
        await page.evaluate(async () => {
            const session = await import(String('/core/engine-fetch.js'));
            session.discardEngineResponses();
        });
        release();
        await expect(page.locator('.content-row')).not.toHaveAttribute('aria-busy', 'true');
        expect(writes).toBe(0);
        await expect(warning(page)).toHaveCount(0);
    } finally { release(); }
});

test('Debug Deploy keeps the checked options after saving a valid channel', async ({ page }) => {
    let channel = makeChannel('debug-scripts');
    await mockEngine(page, {
        'GET /channels/debug-scripts': () => ({ channel }),
        'PUT /channels/debug-scripts': (request: Request) => {
            channel = request.postDataJSON().channel;
            return true;
        },
    });
    await page.goto('/channels/debug-scripts/edit');
    await page.locator('.view-body input').first().fill('Debug scripts draft');
    await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Debug Channel Deploy Options', exact: true });
    await dialog.getByRole('checkbox', { name: 'Source connector scripts', exact: true }).check();
    await dialog.getByRole('checkbox', { name: 'Destination response transformer', exact: true }).check();

    const deploy = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/debug-scripts/_deploy');
    await dialog.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
    expect(new URL((await deploy).url()).searchParams.get('debugOptions')).toBe('f,f,t,f,f,f,t');
});

for (const unavailable of ['disabled', 'invalid', 'missing', 'lookup failed'] as const) {
    test(`classic deployment rechecks a saved channel that became ${unavailable} while confirming`, async ({ page }) => {
        const channel = makeChannel('fresh-deploy');
        let changed = false, deploys = 0;
        await mockEngine(page, {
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
            'POST /channels/fresh-deploy/_deploy': () => { deploys++; return ''; },
        });
        await page.goto('/channels/fresh-deploy/edit');
        await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
        const confirmation = page.getByRole('dialog', { name: 'Deploy Channel', exact: true });
        await expect(confirmation).toBeVisible();
        changed = true;
        await confirmation.getByRole('button', { name: 'Deploy', exact: true }).click();
        const failure = page.getByRole('dialog', { name: 'Channel Deployment Failed', exact: true });
        if (unavailable === 'disabled') await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
        if (unavailable === 'invalid') await expect(warning(page)).toContainText('is invalid');
        if (unavailable === 'missing') await expect(failure).toContainText('The saved channel is no longer available');
        if (unavailable === 'lookup failed') await expect(failure).toContainText('Channel lookup unavailable');
        expect(deploys).toBe(0);
        await expect(page).toHaveURL(/\/channels\/fresh-deploy\/edit$/);
    });
}

test('guided Save & Deploy checks the enabled state after persisting dependencies', async ({ page }) => {
    let channel = makeChannel('dependency-deploy');
    let graph: unknown[] = [];
    let saves = 0, graphWrites = 0, deploys = 0;
    await mockEngine(page, {
        'GET /channels/dependency-deploy': () => ({ channel }),
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'PUT /channels/dependency-deploy': (request: Request) => { saves++; channel = request.postDataJSON().channel; return true; },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (request: Request) => {
            graphWrites++;
            graph = request.postDataJSON().set.channelDependency;
            channel = { ...channel, exportData: { metadata: { ...channel.exportData?.metadata, enabled: false } } };
            return '';
        },
        'POST /channels/dependency-deploy/_deploy': () => { deploys++; return ''; },
    });
    await page.goto('/channels/dependency-deploy/guided');
    await page.locator('.view-body input').first().fill('Saved dependencies');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).first().click();
    await page.locator('.modal').getByText('Prerequisite', { exact: true }).click();
    await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
    await page.getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    await expect(page).toHaveURL(/\/channels\/dependency-deploy\/guided$/);
    expect({ saves, graphWrites, deploys }).toEqual({ saves: 1, graphWrites: 1, deploys: 0 });
});

test('guided Retry Deploy rechecks the saved enabled flag without saving again', async ({ page }) => {
    const channel = makeChannel('fresh-retry');
    let saves = 0, deploys = 0;
    await mockEngine(page, {
        'GET /channels/fresh-retry': () => ({ channel }),
        'PUT /channels/fresh-retry': () => { saves++; return true; },
        'POST /channels/fresh-retry/_deploy': () => ++deploys === 1 ? { __status: 503, body: { error: 'Deploy unavailable' } } : '',
    });
    await page.goto('/channels/fresh-retry/guided');
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    const failure = page.getByRole('dialog', { name: 'Channel Deployment Failed', exact: true });
    await expect(failure).toContainText('Deploy unavailable');
    await failure.getByRole('button', { name: 'Close', exact: true }).last().click();
    const retry = page.getByRole('button', { name: 'Retry Deploy', exact: true });
    channel.exportData = { metadata: { enabled: false } };
    await retry.click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(1);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
    channel.exportData.metadata.enabled = true;
    await retry.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect({ saves, deploys }).toEqual({ saves: 0, deploys: 2 });
});

test('Debug Deploy rechecks the channel after its save is acknowledged', async ({ page }) => {
    let channel = makeChannel('fresh-debug');
    let saves = 0, deploys = 0;
    await mockEngine(page, {
        'GET /channels/fresh-debug': () => {
            const response = channel;
            if (saves) channel = { ...channel, exportData: { metadata: { ...channel.exportData.metadata, enabled: false } } };
            return { channel: response };
        },
        'PUT /channels/fresh-debug': (request: Request) => { saves++; channel = request.postDataJSON().channel; return true; },
        'POST /channels/fresh-debug/_deploy': () => { deploys++; return ''; },
    });
    await page.goto('/channels/fresh-debug/edit');
    await page.locator('.view-body input').first().fill('Debug draft');
    await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
    await page.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect({ saves, deploys }).toEqual({ saves: 1, deploys: 0 });
});
