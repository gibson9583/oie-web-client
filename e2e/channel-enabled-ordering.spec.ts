import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const enabledCheckbox = (page: Page) => page.getByRole('checkbox', { name: 'Enabled', exact: true });

function channelFixture(id: string, enabled: boolean) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: { enabled, userId: 1 } };
    return channel;
}

function gate() {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    return { open, wait };
}

async function selectChannels(page: Page, ids: string[]) {
    for (const [index, id] of ids.entries()) {
        await page.getByRole('gridcell', { name: `RT ${id}`, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
}

async function editOverlap(page: Page, peers: string[]) {
    for (const id of peers) {
        await page.getByRole('gridcell', { name: `RT ${id}`, exact: true }).click({ modifiers: ['ControlOrMeta'] });
    }
    await button(page, 'Edit Channel').click();
}

async function introduceInvalidScript(page: Page) {
    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await page.locator('textarea.ce-area').fill(invalidScript);
}

for (const invalid of [false, true]) {
    test(`an old verified Enable skips a later ${invalid ? 'invalid-script' : 'manual'} disabled save`, async ({ page }) => {
        const first = channelFixture('first', false);
        const overlap = channelFixture('overlap', !invalid);
        const finalRead = gate();
        const writes: string[] = [];
        let reads = 0;
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: [first, overlap] } }),
            'GET /channels/first': () => ({ channel: first }),
            'GET /channels/overlap': async () => {
                const snapshot = structuredClone(overlap);
                if (++reads === 2) await finalRead.wait;
                return { channel: snapshot };
            },
            'POST /javascript/_validate': (request: Request) => ({ error: request.postData() === invalidScript ? 'Syntax error' : null }),
            'POST /channels/*/enabled/true': (request: Request) => {
                const channel = new URL(request.url()).pathname.split('/').at(-3) === first.id ? first : overlap;
                channel.exportData.metadata.enabled = true;
                writes.push(channel.id);
                return '';
            },
            'PUT /channels/overlap': (request: Request) => {
                Object.assign(overlap, request.postDataJSON().channel);
                return true;
            }
        });
        await page.route('**/vendor/monaco/**', route => route.abort());
        try {
            await page.goto('/channels');
            await selectChannels(page, ['first', 'overlap']);
            await button(page, 'Enable Channel').click();
            await expect.poll(() => reads).toBe(2);
            await editOverlap(page, ['first']);
            if (invalid) {
                await enabledCheckbox(page).check();
                await introduceInvalidScript(page);
            } else await enabledCheckbox(page).uncheck();
            await button(page, 'Save Changes').click();
            if (invalid) {
                const warning = dialog(page, 'Warning');
                await expect(warning).toContainText('Channel saved disabled');
                await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
            }
            await expect(button(page, 'Save Changes')).not.toBeVisible();
            finalRead.open();
            await expect(dialog(page, 'Warning')).toContainText('RT overlap: The saved channel changed. Try enabling it again.');
            expect(writes).toEqual(['first']);
            expect(overlap.exportData.metadata.enabled).toBe(false);
        } finally {
            finalRead.open();
        }
    });
}

for (const [receipt, wasEnabled] of [
    ['accepted', false],
    ['lost after commit', false],
    ['transport failure', false],
    ['engine failure', false],
    ['rejected', false],
    ['lost after commit', true],
    ['engine failure', true]
] as const) {
    test(`Disable waits for ${wasEnabled ? 'a reaffirmed Enable' : 'a newer save'} with an editor receipt of ${receipt}`, async ({ page }) => {
        const list = [channelFixture('first', true), channelFixture('overlap', wasEnabled), channelFixture('peer', true)];
        const [, overlap] = list;
        const firstWrite = gate();
        const editorReceipt = gate();
        const writes: string[] = [];
        const deploys: boolean[] = [];
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: list } }),
            'GET /channels/overlap': () => ({ channel: overlap }),
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = new URL(request.url()).pathname.split('/').at(-3);
                writes.push(`disable=${id}`);
                list.find(channel => channel.id === id).exportData.metadata.enabled = false;
                if (id === 'first') await firstWrite.wait;
                return '';
            },
            'PUT /channels/overlap': async (request: Request) => {
                writes.push('editor save');
                if (receipt === 'accepted' || receipt === 'lost after commit') Object.assign(overlap, request.postDataJSON().channel);
                await editorReceipt.wait;
                if (receipt === 'accepted') return true;
                const status = receipt === 'rejected' ? 403 : receipt === 'engine failure' ? 500 : 502;
                return { __status: status, body: { error: 'Save response failed' } };
            },
            'POST /channels/overlap/_deploy': () => {
                deploys.push(overlap.exportData.metadata.enabled);
                return '';
            }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['first', 'overlap', 'peer']);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable=first']);
            await editOverlap(page, ['first', 'peer']);
            if (wasEnabled) {
                await enabledCheckbox(page).uncheck();
                await page.locator('.view-body input').first().fill('Renamed overlap');
            }
            await enabledCheckbox(page).check();
            if (receipt === 'accepted') {
                await button(page, 'Deploy Channel').click();
                await button(page, 'Save and Deploy').click();
            } else await button(page, 'Save Changes').click();
            await expect.poll(() => writes).toEqual(['disable=first', 'editor save']);
            firstWrite.open();
            await expect.poll(() => writes).toEqual(['disable=first', 'editor save', 'disable=peer']);
            editorReceipt.open();
            if (receipt !== 'accepted') {
                const error = dialog(page, 'Error');
                await expect(error).toBeVisible();
                await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            }
            if (receipt === 'accepted' || receipt === 'lost after commit') {
                if (receipt === 'accepted') await expect.poll(() => deploys).toEqual([true]);
                else await expect(dialog(page, 'Warning')).toContainText('The saved channel changed. Try disabling it again.');
                expect(writes).toEqual(['disable=first', 'editor save', 'disable=peer']);
                expect(overlap.exportData.metadata.enabled).toBe(true);
            } else if (receipt === 'transport failure') {
                await expect(dialog(page, 'Warning')).toContainText('The channel save could not be verified. Try disabling it again.');
                expect(writes).toEqual(['disable=first', 'editor save', 'disable=peer']);
            } else {
                await expect.poll(() => writes).toEqual(['disable=first', 'editor save', 'disable=peer', 'disable=overlap']);
                expect(overlap.exportData.metadata.enabled).toBe(false);
            }
        } finally {
            firstWrite.open();
            editorReceipt.open();
        }
    });
}

function unchangedSaveFixture(id: string, enabled: boolean) {
    const channel = channelFixture(id, enabled);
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

for (const explicitDisable of [false, true]) {
    test(`A verified unchanged save ${explicitDisable ? 'with an explicit Disable skips' : 'without an enabled choice permits'} an older Enable`, async ({ page }) => {
        const overlap = unchangedSaveFixture('overlap', false);
        const finalRead = gate();
        const writes: string[] = [];
        let reads = 0;
        let validatorAvailable = true;
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: [overlap] } }),
            'GET /channels/overlap': async () => {
                const snapshot = structuredClone(overlap);
                if (++reads === 2) await finalRead.wait;
                return { channel: snapshot };
            },
            'POST /javascript/_validate': () => validatorAvailable ? { error: null } : { __status: 503, body: { error: 'Validator unavailable' } },
            'POST /channels/overlap/enabled/true': () => {
                writes.push('enable');
                overlap.exportData.metadata.enabled = true;
                return '';
            },
            'PUT /channels/overlap': (request: Request) => {
                writes.push('save');
                Object.assign(overlap, request.postDataJSON().channel);
                return true;
            }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['overlap']);
            await button(page, 'Enable Channel').click();
            await expect.poll(() => reads).toBe(2);
            await button(page, 'Edit Channel').click();
            const enabled = await openWizardChannelOptions(page);
            const save = button(page, 'Save Changes');
            if (explicitDisable) {
                await enabled.check();
                validatorAvailable = false;
                await save.click();
                const error = dialog(page, 'Error');
                await expect(error).toContainText('Validation unavailable');
                await error.getByRole('button', { name: 'Close', exact: true }).last().click();
                await enabled.uncheck();
            } else {
                const clear = page.getByRole('checkbox', { name: 'Clear global channel map on deploy', exact: true });
                await clear.uncheck();
                await clear.check();
            }
            await save.click();
            const warning = dialog(page, 'Warning');
            if (explicitDisable) {
                await expect(warning).toContainText('Channel saved disabled without script validation.');
                await warning.getByRole('button', { name: 'Close', exact: true }).last().click();
            }
            await expect(page.getByRole('gridcell', { name: 'RT overlap', exact: true })).toBeVisible();
            expect(writes).toEqual([]);
            finalRead.open();
            if (explicitDisable) {
                await expect(warning).toContainText("A later save confirmed the channel's enabled state. Try enabling it again.");
                expect(writes).toEqual([]);
                expect(overlap.exportData.metadata.enabled).toBe(false);
            } else {
                await expect.poll(() => writes).toEqual(['enable']);
                expect(overlap.exportData.metadata.enabled).toBe(true);
            }
        } finally {
            finalRead.open();
        }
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
        const writes: string[] = [];
        let reads = 0;
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: [first, overlap, peer] } }),
            'GET /channels/overlap': async () => {
                if (++reads === 3) {
                    if (scenario === 'verified unchanged') await verification.wait;
                    if (scenario === 'stale verification') overlap.description = 'Saved concurrently';
                }
                return { channel: overlap };
            },
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = new URL(request.url()).pathname.split('/').at(-3);
                writes.push(`disable ${id}`);
                const channel = [first, overlap, peer].find(row => row.id === id);
                channel.exportData.metadata.enabled = false;
                if (id === first.id) await firstWrite.wait;
                if (id === overlap.id && scenario === 'in-flight disable before save') await overlapWrite.wait;
                return '';
            },
            'PUT /channels/overlap': (request: Request) => {
                const submitted = request.postDataJSON().channel;
                writes.push(`save ${submitted.exportData.metadata.enabled}`);
                if (!submitted.exportData.metadata.enabled && scenario === 'enabled save after failed disable') {
                    return { __status: 503, body: { error: 'Disabled save failed' } };
                }
                Object.assign(overlap, submitted);
                return true;
            }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['first', 'overlap', 'peer']);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable first']);
            await editOverlap(page, ['first', 'peer']);
            const save = button(page, 'Save Changes');
            const error = dialog(page, 'Error');
            if (scenario === 'rename only') {
                await page.locator('.view-body input').first().fill('Renamed overlap');
                await button(page, 'Open in Wizard').click();
            } else {
                const enabled = await openWizardChannelOptions(page);
                await enabled.uncheck();
                if (scenario === 'enabled save after failed disable') {
                    await save.click();
                    await expect(error).toContainText('Disabled save failed');
                    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
                }
                await enabled.check();
                if (scenario === 'enabled save after failed disable') {
                    await page.locator('.wiz-step', { hasText: 'Basics' }).click();
                    await page.getByLabel('Channel name', { exact: true }).fill('Renamed overlap');
                }
            }
            if (dispatchBeforeSave) {
                firstWrite.open();
                await expect.poll(() => writes).toContain('disable overlap');
                if (scenario === 'settled disable before save') await expect.poll(() => writes).toContain('disable peer');
            }
            await save.click();
            if (scenario === 'in-flight disable before save') {
                expect(writes).toEqual(['disable first', 'disable overlap']);
                overlapWrite.open();
            }
            if (scenario === 'verified unchanged') {
                await expect.poll(() => reads).toBe(3);
                firstWrite.open();
                // The rest of the batch can run while this row's verification is pending.
                await expect.poll(() => writes).toEqual(['disable first', 'disable peer']);
                verification.open();
                const skipped = dialog(page, 'Warning');
                await expect(skipped).toContainText("A later save confirmed the channel's enabled state. Try disabling it again.");
                await skipped.getByRole('button', { name: 'Close', exact: true }).last().click();
            }
            if (scenario === 'stale verification') {
                await expect(error).toContainText('The saved channel changed while preparing to save.');
                expect(writes).toEqual(['disable first']);
                await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            } else {
                const savedName = scenario === 'rename only' || scenario === 'enabled save after failed disable' ? 'Renamed overlap' : 'RT overlap';
                await expect(page.getByRole('gridcell', { name: savedName, exact: true })).toBeVisible();
            }
            firstWrite.open();
            if (scenario === 'verified unchanged') {
                expect(writes).toEqual(['disable first', 'disable peer']);
            } else if (scenario === 'enabled save after failed disable') {
                await expect(dialog(page, 'Warning')).toContainText('The saved channel changed. Try disabling it again.');
                expect(writes).toEqual(['disable first', 'save false', 'save true', 'disable peer']);
            } else if (dispatchBeforeSave) {
                expect(writes.filter(write => write !== 'disable peer')).toEqual(['disable first', 'disable overlap', 'save true']);
            } else {
                const saves = scenario === 'rename only' ? ['save true'] : [];
                await expect.poll(() => writes).toEqual(['disable first', ...saves, 'disable overlap', 'disable peer']);
            }
            expect(overlap.exportData.metadata.enabled).toBe(dispatchBeforeSave
                || scenario === 'verified unchanged' || scenario === 'enabled save after failed disable');
        } finally {
            firstWrite.open();
            overlapWrite.open();
            verification.open();
        }
    });
}

for (const rename of [false, true]) {
    test(`${rename ? 'Save and Deploy after a rename' : 'Deploy'} warns about an earlier queued Disable`, async ({ page }) => {
        const list = [channelFixture('first', true), channelFixture('overlap', true)];
        const [, overlap] = list;
        const firstWrite = gate();
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: list } }),
            'GET /channels/overlap': () => ({ channel: overlap }),
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = new URL(request.url()).pathname.split('/').at(-3);
                writes.push(`disable=${id}`);
                if (id === 'first') await firstWrite.wait;
                list.find(channel => channel.id === id).exportData.metadata.enabled = false;
                return '';
            },
            'PUT /channels/overlap': (request: Request) => {
                Object.assign(overlap, request.postDataJSON().channel);
                writes.push('editor save');
                return true;
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['first', 'overlap']);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable=first']);
            await editOverlap(page, ['first']);
            if (rename) await page.locator('.view-body input').first().fill('Renamed overlap');
            await button(page, 'Deploy Channel').click();
            await button(page, rename ? 'Save and Deploy' : 'Deploy').click();
            await expect(dialog(page, 'Warning')).toContainText('A Disable action is pending for this channel.');
            firstWrite.open();
            const expected = rename ? ['disable=first', 'editor save', 'disable=overlap'] : ['disable=first', 'disable=overlap'];
            await expect.poll(() => writes).toEqual(expected);
            expect(overlap.exportData.metadata.enabled).toBe(false);
        } finally {
            firstWrite.open();
        }
    });
}

for (const deploy of [false, true]) {
    test(`${deploy ? 'Deploy' : 'Save'} stops when the earlier list write loses its response`, async ({ page }) => {
        const overlap = channelFixture('overlap', deploy);
        const receipt = gate();
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': () => ({ list: { channel: [overlap] } }),
            'GET /channels/overlap': () => ({ channel: overlap }),
            [`POST /channels/overlap/enabled/${!deploy}`]: async () => {
                writes.push('list request');
                await receipt.wait;
                return { __status: 502, body: { error: 'Channel action response lost' } };
            },
            'PUT /channels/overlap': () => { writes.push('save'); return true; },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['overlap']);
            await button(page, deploy ? 'Disable Channel' : 'Enable Channel').click();
            await expect.poll(() => writes).toEqual(['list request']);
            await button(page, 'Edit Channel').click();
            if (deploy) {
                await button(page, 'Deploy Channel').click();
                await button(page, 'Deploy').click();
            } else {
                await page.locator('.view-body input').first().fill('Renamed overlap');
                await button(page, 'Open in Wizard').click();
                await button(page, 'Save Changes').click();
            }
            const busy = page.getByText(deploy ? 'Deploying channel…' : 'Saving changes…', { exact: true });
            await expect(busy).toBeVisible();
            receipt.open();
            await expect(page.getByText(/Channel action response lost/)).toBeVisible();
            await expect(busy).not.toBeVisible();
            expect(writes).toEqual(['list request']);
        } finally {
            receipt.open();
        }
    });
}

for (const metadataMissing of [false, true]) {
    test(`Deploy honors an acknowledged Disable when the channel read ${metadataMissing ? 'omits metadata' : 'still reports enabled'}`, async ({ page }) => {
        const overlap = channelFixture('overlap', true);
        const disableReceipt = gate();
        const writes: string[] = [];
        let acknowledged = false;
        await mockEngine(page, {
            'GET /channels': { list: { channel: [overlap] } },
            'GET /channels/overlap': () => ({ channel: acknowledged && metadataMissing ? { ...overlap, exportData: {} } : overlap }),
            'POST /channels/overlap/enabled/false': async () => {
                writes.push('disable');
                await disableReceipt.wait;
                acknowledged = true;
                return '';
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['overlap']);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable']);
            await button(page, 'Edit Channel').click();
            await button(page, 'Deploy Channel').click();
            await button(page, 'Deploy').click();
            await expect(page.getByText('Deploying channel…', { exact: true })).toBeVisible();
            disableReceipt.open();
            await expect(dialog(page, 'Warning')).toContainText('Enable and save the channel before deploying.');
            expect(writes).toEqual(['disable']);
        } finally {
            disableReceipt.open();
        }
    });
}

for (const editor of ['classic', 'guided']) test(`A stale list and stale preflight preserve Disable until a fresh ${editor} Enable is accepted`, async ({ page }) => {
    const overlap = channelFixture('overlap', true);
    const stale = structuredClone(overlap);
    let listReads = 0;
    let readback = false;
    const writes: boolean[] = [];
    let deploys = 0;
    await mockEngine(page, {
        'GET /channels': () => { listReads++; return { list: { channel: [stale] } }; },
        'GET /channels/overlap': () => ({ channel: readback ? overlap : stale }),
        'POST /channels/overlap/enabled/false': () => { overlap.exportData.metadata.enabled = false; return ''; },
        'PUT /channels/overlap': (request: Request) => {
            const channel = request.postDataJSON().channel;
            writes.push(channel.exportData.metadata.enabled);
            Object.assign(overlap, channel);
            readback = true;
            return true;
        },
        'POST /channels/overlap/_deploy': () => { deploys++; return ''; }
    });
    await page.goto('/channels');
    await selectChannels(page, ['overlap']);
    await button(page, 'Disable Channel').click();
    await expect.poll(() => listReads).toBeGreaterThan(1);
    await expect(button(page, 'Refresh')).toBeEnabled();
    await button(page, 'Edit Channel').click();
    await page.locator('.view-body input').first().fill('Renamed overlap');
    await button(page, 'Save Changes').click();
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await expect(enabledState).toBeVisible();
    expect(writes).toEqual([]);
    await enabledState.getByRole('button', { name: 'Save Disabled', exact: true }).click();
    await expect.poll(() => writes).toEqual([false]);
    await expect(button(page, 'Save Changes')).not.toBeVisible();
    await expect(enabledCheckbox(page)).not.toBeChecked();

    if (editor === 'guided') {
        await button(page, 'Open in Wizard').click();
        await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
        await page.getByRole('checkbox', { name: 'Channel enabled', exact: true }).check();
        await page.locator('.wiz-step', { hasText: 'Review' }).click();
        await page.getByRole('main').getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    } else {
        await enabledCheckbox(page).check();
        await button(page, 'Deploy Channel').click();
        await button(page, 'Save and Deploy').click();
    }
    await expect.poll(() => deploys).toBe(1);
    expect(writes).toEqual([false, true]);
});

test('A later Enable remains enabled when a rename resolves an earlier Disable receipt', async ({ page }) => {
    const overlap = channelFixture('overlap', true);
    overlap.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    let listReads = 0;
    let validatorAvailable = false;
    let validations = 0;
    let deploys = 0;
    const writes: boolean[] = [];
    await mockEngine(page, {
        'GET /channels': () => { listReads++; return { list: { channel: [overlap] } }; },
        'GET /channels/overlap': () => ({ channel: overlap }),
        'POST /channels/overlap/enabled/false': () => {
            overlap.exportData.metadata.enabled = false;
            // A second client enables the channel before the first list refresh.
            // The engine's enabled endpoint does not advance revision or lastModified.
            overlap.exportData.metadata.enabled = true;
            return '';
        },
        'POST /javascript/_validate': () => {
            validations++;
            return validatorAvailable ? { error: null } : { __status: 503, body: { error: 'Validator unavailable' } };
        },
        'PUT /channels/overlap': (request: Request) => {
            Object.assign(overlap, request.postDataJSON().channel);
            writes.push(overlap.exportData.metadata.enabled);
            return true;
        },
        'POST /channels/overlap/_deploy': () => { deploys++; return ''; }
    });
    await page.goto('/channels');
    await selectChannels(page, ['overlap']);
    const initialReads = listReads;
    await button(page, 'Disable Channel').click();
    await expect.poll(() => listReads).toBeGreaterThan(initialReads);
    await expect(button(page, 'Refresh')).toBeEnabled();
    const readsAfterDisable = listReads;
    await button(page, 'Refresh').click();
    await expect.poll(() => listReads).toBeGreaterThan(readsAfterDisable);
    await expect(button(page, 'Refresh')).toBeEnabled();
    await expect(button(page, 'Disable Channel')).toBeVisible();
    await button(page, 'Edit Channel').click();
    await expect(enabledCheckbox(page)).toBeChecked();

    await button(page, 'Deploy Channel').click();
    await button(page, 'Deploy').click();
    const warning = dialog(page, 'Warning');
    await expect(warning).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

    const name = page.locator('.view-body input').first();
    await name.fill('Renamed overlap');
    const save = button(page, 'Save Changes');
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await save.click();
    await enabledState.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(save).toBeEnabled();
    await expect(name).toHaveValue('Renamed overlap');
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(writes).toEqual([]);

    await save.click();
    await enabledState.getByRole('button', { name: 'Save Enabled', exact: true }).click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('Validation unavailable');
    expect(writes).toEqual([]);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    validatorAvailable = true;
    await save.click();
    await enabledState.getByRole('button', { name: 'Save Enabled', exact: true }).click();
    await expect.poll(() => writes).toEqual([true]);
    expect(validations).toBe(8);
    await expect(save).not.toBeVisible();
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(overlap.name).toBe('Renamed overlap');

    await button(page, 'Deploy Channel').click();
    await button(page, 'Deploy').click();
    await expect.poll(() => deploys).toBe(1);
});

test('A save retry stops if the confirmed disabled state changes before the overwrite', async ({ page }) => {
    const overlap = channelFixture('overlap', true);
    overlap.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    const staleEditor = structuredClone(overlap);
    let reads = 0;
    const writes: boolean[] = [];
    await mockEngine(page, {
        'GET /channels': () => ({ list: { channel: [overlap] } }),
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
    await page.goto('/channels');
    await selectChannels(page, ['overlap']);
    await button(page, 'Disable Channel').click();
    await expect(button(page, 'Enable Channel')).toBeVisible();
    await button(page, 'Edit Channel').click();
    await expect(enabledCheckbox(page)).toBeChecked();
    const name = page.locator('.view-body input').first();
    await name.fill('Renamed overlap');
    const save = button(page, 'Save Changes');
    await save.click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('The saved channel changed while preparing to save.');
    expect(writes).toEqual([false]);
    expect(overlap.exportData.metadata.enabled).toBe(true);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    await expect(name).toHaveValue('Renamed overlap');
    await save.click();
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await enabledState.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes).toEqual([false]);
});

test('A displayed disabled row protects a metadata-less editor read until a later list explicitly confirms Enable', async ({ page }) => {
    const overlap = channelFixture('overlap', true);
    let deploys = 0;
    await mockEngine(page, {
        'GET /channels': () => ({ list: { channel: [overlap] } }),
        'GET /channels/overlap': () => ({ channel: { ...overlap, exportData: {} } }),
        'POST /channels/overlap/enabled/false': () => { overlap.exportData.metadata.enabled = false; return ''; },
        'POST /channels/overlap/_deploy': () => { deploys++; return ''; }
    });
    await page.goto('/channels');
    await selectChannels(page, ['overlap']);
    await button(page, 'Disable Channel').click();
    await expect(button(page, 'Enable Channel')).toBeVisible();
    await button(page, 'Edit Channel').click();
    await button(page, 'Deploy Channel').click();
    await button(page, 'Deploy').click();
    await expect(dialog(page, 'Warning')).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    await dialog(page, 'Warning').getByRole('button', { name: 'Close', exact: true }).last().click();

    overlap.exportData.metadata.enabled = true;
    await page.getByRole('button', { name: 'Channels', exact: true }).click();
    await selectChannels(page, ['overlap']);
    await expect(button(page, 'Disable Channel')).toBeVisible();
    await button(page, 'Edit Channel').click();
    await button(page, 'Deploy Channel').click();
    await button(page, 'Deploy').click();
    await expect.poll(() => deploys).toBe(1);
});

for (const rename of [false, true]) {
    test(`${rename ? 'Save and Deploy' : 'Deploy'} stops when Disable loses its response during confirmation`, async ({ page }) => {
        const overlap = channelFixture('overlap', true);
        const receipt = gate();
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': { list: { channel: [overlap] } },
            'GET /channels/overlap': { channel: overlap },
            'POST /channels/overlap/enabled/false': async () => {
                writes.push('disable');
                await receipt.wait;
                return { __status: 502, body: { error: 'Channel action response lost' } };
            },
            'PUT /channels/overlap': (request: Request) => {
                writes.push('save');
                Object.assign(overlap, request.postDataJSON().channel);
                return true;
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        try {
            await page.goto('/channels');
            await selectChannels(page, ['overlap']);
            await button(page, 'Disable Channel').click();
            await expect.poll(() => writes).toEqual(['disable']);
            await button(page, 'Edit Channel').click();
            if (rename) await page.locator('.view-body input').first().fill('Renamed overlap');
            const confirm = () => button(page, rename ? 'Save and Deploy' : 'Deploy');
            await button(page, 'Deploy Channel').click();
            await expect(confirm()).toBeVisible();
            receipt.open();
            const error = dialog(page, 'Error');
            await expect(error).toContainText('Channel action response lost');
            await error.getByRole('button', { name: 'Close', exact: true }).last().click();
            await confirm().click();
            const warning = dialog(page, 'Warning');
            await expect(warning).toContainText('The Disable action outcome is unknown.');
            expect(writes).toEqual(['disable']);
            await warning.getByRole('button', { name: 'Close', exact: true }).last().click();

            // This request never reached the engine. A new confirmation checks
            // the channel again and may proceed without the earlier receipt.
            await button(page, 'Deploy Channel').click();
            await confirm().click();
            await expect.poll(() => writes).toEqual(rename ? ['disable', 'save', 'deploy'] : ['disable', 'deploy']);
        } finally {
            receipt.open();
        }
    });
}
