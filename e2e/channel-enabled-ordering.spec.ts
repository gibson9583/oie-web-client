import type { Locator, Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const enableBeforeDeploy = 'Enable and save the channel before deploying.';
const validate = (request: Request) => ({ error: request.postData() === invalidScript ? 'Syntax error' : null });
const channelRow = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true });
const enabledWriteId = (request: Request) => new URL(request.url()).pathname.split('/').at(-3);
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const closeDialog = (modal: Locator) => button(modal, 'Close').last().click();
const channelNameInput = (page: Page) => page.locator('.view-body input').first();
const enabledCheckbox = (page: Page) => page.getByRole('checkbox', { name: 'Enabled', exact: true });

function channelFixture(id: string, enabled: boolean) {
    const channel = makeChannel(id);
    channel.exportData = { metadata: { enabled, userId: 1 } };
    return channel;
}

function mockChannels(page: Page, channels: ReturnType<typeof channelFixture>[], overrides: Record<string, unknown>) {
    const details = Object.fromEntries(channels.map(channel => [`GET /channels/${channel.id}`, { channel }]));
    return mockEngine(page, {
        'GET /channels': { list: { channel: channels } },
        ...details,
        ...overrides
    });
}

function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { resolve, promise };
}

async function selectChannels(page: Page, ids: string[]) {
    for (const [index, id] of ids.entries()) {
        await channelRow(page, `RT ${id}`).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
}

async function startListAction(page: Page, action: 'Enable' | 'Disable', ...ids: string[]) {
    await page.goto('/channels');
    await selectChannels(page, ids);
    await button(page, `${action} Channel`).click();
}

async function disableAndRefresh(page: Page, reads: () => number) {
    await page.goto('/channels');
    await selectChannels(page, ['overlap']);
    const before = reads();
    await button(page, 'Disable Channel').click();
    await expect.poll(reads).toBeGreaterThan(before);
    await expect(button(page, 'Refresh')).toBeEnabled();
}

async function editOverlap(page: Page, ...peers: string[]) {
    for (const id of peers) {
        await channelRow(page, `RT ${id}`).click({ modifiers: ['ControlOrMeta'] });
    }
    await button(page, 'Edit Channel').click();
}

async function deployChannel(page: Page, confirm: 'Deploy' | 'Save and Deploy' = 'Deploy') {
    await button(page, 'Deploy Channel').click();
    await button(page, confirm).click();
}

async function withGates(gates: ReturnType<typeof gate>[], run: () => Promise<void>) {
    try {
        await run();
    } finally {
        for (const gate of gates) gate.resolve();
    }
}

for (const invalid of [false, true]) {
    test(`an old verified Enable skips a later ${invalid ? 'invalid-script' : 'manual'} disabled save`, async ({ page }) => {
        const first = channelFixture('first', false);
        const overlap = channelFixture('overlap', !invalid);
        const finalRead = gate();
        const writes: string[] = [];
        let reads = 0;
        await mockChannels(page, [first, overlap], {
            'GET /channels/overlap': async () => {
                const snapshot = structuredClone(overlap);
                if (++reads === 2) await finalRead.promise;
                return { channel: snapshot };
            },
            'POST /javascript/_validate': validate,
            'POST /channels/*/enabled/true': (request: Request) => {
                const channel = enabledWriteId(request) === first.id ? first : overlap;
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
        await withGates([finalRead], async () => {
            await startListAction(page, 'Enable', 'first', 'overlap');
            await expect.poll(() => reads).toBe(2);
            await editOverlap(page, 'first');
            if (invalid) {
                await enabledCheckbox(page).check();
                await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
                await page.locator('textarea.ce-area').fill(invalidScript);
            } else await enabledCheckbox(page).uncheck();
            await button(page, 'Save Changes').click();
            if (invalid) {
                const warning = dialog(page, 'Warning');
                await expect(warning).toContainText('Channel saved disabled');
                await closeDialog(warning);
            }
            await expect(button(page, 'Save Changes')).not.toBeVisible();
            finalRead.resolve();
            await expect(dialog(page, 'Warning')).toContainText('RT overlap: The saved channel changed. Try enabling it again.');
            expect(writes).toEqual(['first']);
            expect(overlap.exportData.metadata.enabled).toBe(false);
        });
    });
}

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
        const first = channelFixture('first', true);
        const overlap = channelFixture('overlap', change === 'reaffirm Enable');
        const peer = channelFixture('peer', true);
        if (change === 'invalid scripts') overlap.deployScript = invalidScript;

        const firstWrite = gate();
        const editorPaused = gate();
        const writes: string[] = [];
        const deploys: boolean[] = [];
        const holdReadback = pause === 'readback';
        const committed = receipt === 'accepted' || receipt === 'lost after commit';
        let saved = false;
        let readingBack = false;
        await mockChannels(page, [first, overlap, peer], {
            'GET /channels/overlap': async () => {
                if (holdReadback && saved) {
                    readingBack = true;
                    await editorPaused.promise;
                }
                return { channel: overlap };
            },
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = enabledWriteId(request);
                writes.push(`disable=${id}`);
                [first, overlap, peer].find(channel => channel.id === id).exportData.metadata.enabled = false;
                if (id === first.id) await firstWrite.promise;
                return '';
            },
            'POST /javascript/_validate': validate,
            'PUT /channels/overlap': async (request: Request) => {
                const submitted = request.postDataJSON().channel;
                writes.push(`save=${submitted.exportData.metadata.enabled}`);
                if (committed) Object.assign(overlap, submitted);
                saved = committed;
                if (!holdReadback) await editorPaused.promise;
                return editorReceipts[receipt];
            },
            'POST /channels/overlap/_deploy': () => {
                deploys.push(overlap.exportData.metadata.enabled);
                return '';
            }
        });
        await withGates([firstWrite, editorPaused], async () => {
            await startListAction(page, 'Disable', 'first', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['disable=first']);
            await editOverlap(page, 'first', 'peer');
            if (change === 'reaffirm Enable') await enabledCheckbox(page).uncheck();
            if (change === 'rename' || change === 'reaffirm Enable') await channelNameInput(page).fill('Renamed overlap');
            if (change !== 'rename') await enabledCheckbox(page).check();
            const saveAndDeploy = !holdReadback && receipt === 'accepted';
            if (saveAndDeploy) await deployChannel(page, 'Save and Deploy');
            else await button(page, 'Save Changes').click();

            const savedEnabled = change === 'enable' || change === 'reaffirm Enable';
            const editorWrites = ['disable=first', `save=${savedEnabled}`];
            await expect.poll(() => writes).toEqual(editorWrites);
            if (holdReadback) await expect.poll(() => readingBack).toBe(true);
            firstWrite.resolve();
            const disableOverlapBeforePeer = holdReadback && !savedEnabled ? ['disable=overlap'] : [];
            const peerWrites = [...editorWrites, ...disableOverlapBeforePeer, 'disable=peer'];
            await expect.poll(() => writes).toEqual(peerWrites);

            const warning = dialog(page, 'Warning');
            if (holdReadback) {
                if (savedEnabled) await expect(warning).toContainText('RT overlap: The saved channel changed.');
                else await expect(warning).toHaveCount(0);
                expect(overlap.exportData.metadata.enabled).toBe(savedEnabled);
                return;
            }
            editorPaused.resolve();
            if (receipt !== 'accepted') {
                const error = dialog(page, 'Error');
                await expect(error).toContainText('Save response failed');
                await closeDialog(error);
            }
            if (saveAndDeploy) await expect.poll(() => deploys).toEqual([true]);
            else if (committed) await expect(warning).toContainText('The saved channel changed. Try disabling it again.');
            else if (receipt === 'transport failure') {
                await expect(warning).toContainText('The channel save could not be verified. Try disabling it again.');
            } else {
                await expect.poll(() => writes).toEqual([...peerWrites, 'disable=overlap']);
                expect(overlap.exportData.metadata.enabled).toBe(false);
                return;
            }
            expect(writes).toEqual(peerWrites);
            expect(overlap.exportData.metadata.enabled).toBe(committed);
        });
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
        await mockChannels(page, [overlap], {
            'GET /channels/overlap': async () => {
                const snapshot = structuredClone(overlap);
                if (++reads === 2) await finalRead.promise;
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
        await withGates([finalRead], async () => {
            await startListAction(page, 'Enable', 'overlap');
            await expect.poll(() => reads).toBe(2);
            await editOverlap(page);
            const enabled = await openWizardChannelOptions(page);
            const save = button(page, 'Save Changes');
            if (explicitDisable) {
                await enabled.check();
                validatorAvailable = false;
                await save.click();
                const error = dialog(page, 'Error');
                await expect(error).toContainText('Validation unavailable');
                await closeDialog(error);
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
                await closeDialog(warning);
            }
            await expect(channelRow(page, overlap.name)).toBeVisible();
            expect(writes).toEqual([]);
            finalRead.resolve();
            if (explicitDisable) {
                await expect(warning).toContainText("A later save confirmed the channel's enabled state. Try enabling it again.");
                expect(writes).toEqual([]);
                expect(overlap.exportData.metadata.enabled).toBe(false);
            } else {
                await expect.poll(() => writes).toEqual(['enable']);
                expect(overlap.exportData.metadata.enabled).toBe(true);
            }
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
        const writes: string[] = [];
        let reads = 0;
        await mockChannels(page, [first, overlap, peer], {
            'GET /channels/overlap': async () => {
                if (++reads === 3) {
                    if (scenario === 'verified unchanged') await verification.promise;
                    if (scenario === 'stale verification') overlap.description = 'Saved concurrently';
                }
                return { channel: overlap };
            },
            'POST /channels/*/enabled/false': async (request: Request) => {
                const id = enabledWriteId(request);
                writes.push(`disable ${id}`);
                const channel = [first, overlap, peer].find(row => row.id === id);
                channel.exportData.metadata.enabled = false;
                if (id === first.id) await firstWrite.promise;
                if (id === overlap.id && scenario === 'in-flight disable before save') await overlapWrite.promise;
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
        await withGates([firstWrite, overlapWrite, verification], async () => {
            await startListAction(page, 'Disable', 'first', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['disable first']);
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
                    await closeDialog(error);
                }
                await enabled.check();
                if (scenario === 'enabled save after failed disable') {
                    await page.locator('.wiz-step', { hasText: 'Basics' }).click();
                    await page.getByLabel('Channel name', { exact: true }).fill('Renamed overlap');
                }
            }
            if (dispatchBeforeSave) {
                firstWrite.resolve();
                await expect.poll(() => writes).toContain('disable overlap');
                if (scenario === 'settled disable before save') await expect.poll(() => writes).toContain('disable peer');
            }
            await save.click();
            if (scenario === 'in-flight disable before save') {
                expect(writes).toEqual(['disable first', 'disable overlap']);
                overlapWrite.resolve();
            }
            if (scenario === 'verified unchanged') {
                await expect.poll(() => reads).toBe(3);
                firstWrite.resolve();
                // The rest of the batch can run while this row's verification is pending.
                await expect.poll(() => writes).toEqual(['disable first', 'disable peer']);
                verification.resolve();
                const skipped = dialog(page, 'Warning');
                await expect(skipped).toContainText("A later save confirmed the channel's enabled state. Try disabling it again.");
                await closeDialog(skipped);
            }
            if (scenario === 'stale verification') {
                await expect(error).toContainText('The saved channel changed while preparing to save.');
                expect(writes).toEqual(['disable first']);
                await closeDialog(error);
            } else {
                const savedName = scenario === 'rename only' || scenario === 'enabled save after failed disable' ? 'Renamed overlap' : 'RT overlap';
                await expect(channelRow(page, savedName)).toBeVisible();
            }
            firstWrite.resolve();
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
        });
    });
}

for (const action of ['mixed Enable', 'list Deploy'] as const) {
    test(`${action} uses the fresh list after a remote Enable supersedes a local Disable`, async ({ page }) => {
        const first = channelFixture('first', false);
        const overlap = channelFixture('overlap', true);
        first.deployScript = '// hold validation while overlap changes';
        const validation = gate();
        let listReads = 0;
        let validating = false;
        const writes: string[] = [];
        await mockChannels(page, [first, overlap], {
            'GET /channels': () => { listReads++; return { list: { channel: [first, overlap] } }; },
            'POST /channels/overlap/enabled/false': () => {
                overlap.exportData.metadata.enabled = false;
                // Another operator enables it before the acknowledged Disable triggers a refresh.
                overlap.exportData.metadata.enabled = true;
                return '';
            },
            'POST /javascript/_validate': async (request: Request) => {
                if (request.postData() === first.deployScript) {
                    validating = true;
                    await validation.promise;
                }
                return { error: null };
            },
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
        await withGates([validation], async () => {
            await disableAndRefresh(page, () => listReads);

            if (action === 'list Deploy') {
                await button(page, 'Deploy Channel').click();
                await expect.poll(() => writes).toEqual([overlap.id]);
                return;
            }
            await selectChannels(page, ['first', 'overlap']);
            await button(page, 'Enable Channel').click();
            await expect.poll(() => validating).toBe(true);
            // Remote Disable changes only enabled, leaving the configuration comparison unchanged.
            overlap.exportData.metadata.enabled = false;
            validation.resolve();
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
        const overlap = channelFixture('overlap', true);
        const peer = channelFixture('peer', false);
        const target = channelFixture('target', true);
        const prerequisite = channelFixture('prerequisite', true);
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
                    listRequested.resolve();
                    if (afterDeployStarts) await sampleList.promise;
                }
                const list = structuredClone([overlap, peer, target, prerequisite]);
                if (deployRead) listSampled.resolve();
                return { list: { channel: list } };
            },
            'GET /channels/statuses': async () => {
                if (holdStatus) {
                    holdStatus = false;
                    await statusReceipt.promise;
                }
                return { list: { dashboardStatus: [] } };
            },
            'GET /server/channelDependencies': { set: { channelDependency: dependencies } },
            'POST /channels/overlap/enabled/true': async () => {
                writes.push('enable overlap');
                await receipt.promise;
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
        await withGates([receipt, sampleList, statusReceipt], async () => {
            await startListAction(page, 'Enable', 'overlap', 'peer');
            await expect.poll(() => writes).toEqual(['enable overlap']);
            const disableOverlap = async () => {
                await selectChannels(page, ['overlap']);
                await button(page, 'Disable Channel').click();
            };
            if (!afterDeployStarts) await disableOverlap();
            if (selection === 'mixed') {
                await channelRow(page, target.name).click({ modifiers: ['ControlOrMeta'] });
            }
            if (selection === 'dependency') await selectChannels(page, ['target']);
            holdList = holdStatus = outcome !== 'accepted';
            await button(page, 'Deploy Channel').click();

            if (afterDeployStarts) {
                await listRequested.promise;
                await disableOverlap();
                sampleList.resolve();
            }
            if (outcome !== 'accepted') {
                await listSampled.promise;
                receipt.resolve();
                await closeDialog(dialog(page, 'Error'));
                statusReceipt.resolve();
            }

            if (selection === 'only') {
                await expect(page.getByText('Disabled channels will not be deployed.', { exact: true })).toBeVisible();
                expect(deploys).toEqual([]);
                return;
            }
            const prompt = dialog(page, 'Channel dependencies');
            await expect(prompt.getByText('RT prerequisite', { exact: true })).toBeVisible();
            receipt.resolve();
            await expect.poll(() => writes).toEqual(['enable overlap', 'disable overlap']);
            await button(prompt, selection === 'dependency' ? 'Include and deploy' : 'Selected only').click();
            const expected = selection === 'dependency' ? [target.id, prerequisite.id] : [target.id];
            if (outcome === 'rejected') expected.push(overlap.id);
            await expect.poll(() => deploys).toEqual([expected]);
        });
    });
}

test('Deploy and Save and Deploy both wait for an earlier queued Disable', async ({ page }) => {
    const list = [channelFixture('first', true), channelFixture('overlap', true)];
    const [, overlap] = list;
    const firstWrite = gate();
    const writes: string[] = [];
    await mockChannels(page, list, {
        'POST /channels/*/enabled/false': async (request: Request) => {
            const id = enabledWriteId(request);
            writes.push(`disable=${id}`);
            if (id === 'first') await firstWrite.promise;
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
    await withGates([firstWrite], async () => {
        await startListAction(page, 'Disable', 'first', 'overlap');
        await expect.poll(() => writes).toEqual(['disable=first']);
        await editOverlap(page, 'first');
        const warning = dialog(page, 'Warning');
        await deployChannel(page);
        await expect(warning).toContainText('A Disable action is pending for this channel.');
        await closeDialog(warning);
        await channelNameInput(page).fill('Renamed overlap');
        await deployChannel(page, 'Save and Deploy');
        await expect(warning).toContainText('A Disable action is pending for this channel.');
        firstWrite.resolve();
        await expect.poll(() => writes).toEqual(['disable=first', 'editor save', 'disable=overlap']);
        expect(overlap.exportData.metadata.enabled).toBe(false);
    });
});

for (const fromList of [false, true]) {
    const title = fromList
        ? 'A displayed disabled row protects a metadata-less editor read until a later list explicitly confirms Enable'
        : 'Deploy waits for an earlier Disable receipt and honors it even if the editor still shows Enabled';
    test(title, async ({ page }) => {
        const overlap = channelFixture('overlap', true);
        const receipt = gate();
        const writes: string[] = [];
        await mockChannels(page, [overlap], {
            'GET /channels/overlap': () => ({ channel: fromList ? { ...overlap, exportData: {} } : overlap }),
            'POST /channels/overlap/enabled/false': async () => {
                writes.push('disable');
                if (fromList) overlap.exportData.metadata.enabled = false;
                else await receipt.promise;
                return '';
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        await withGates([receipt], async () => {
            await startListAction(page, 'Disable', 'overlap');
            await expect.poll(() => writes).toEqual(['disable']);
            if (fromList) await expect(button(page, 'Enable Channel')).toBeVisible();
            await editOverlap(page);
            await deployChannel(page);
            if (!fromList) {
                await expect(page.getByText('Deploying channel…', { exact: true })).toBeVisible();
                receipt.resolve();
            }
            const warning = dialog(page, 'Warning');
            await expect(warning).toContainText(enableBeforeDeploy);
            expect(writes).toEqual(['disable']);

            if (fromList) {
                await closeDialog(warning);
                overlap.exportData.metadata.enabled = true;
                await button(page, 'Channels').click();
                await selectChannels(page, ['overlap']);
                await expect(button(page, 'Disable Channel')).toBeVisible();
                await editOverlap(page);
                await deployChannel(page);
                await expect.poll(() => writes).toEqual(['disable', 'deploy']);
            }
        });
    });
}

for (const editor of ['classic', 'guided']) test(`A stale list and stale preflight preserve Disable until a fresh ${editor} Enable is accepted`, async ({ page }) => {
    const overlap = channelFixture('overlap', true);
    const stale = structuredClone(overlap);
    let listReads = 0;
    let readback = false;
    const writes: boolean[] = [];
    let deploys = 0;
    await mockChannels(page, [overlap], {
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
    await disableAndRefresh(page, () => listReads);
    await editOverlap(page);
    await channelNameInput(page).fill('Renamed overlap');
    await button(page, 'Save Changes').click();
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await expect(enabledState).toBeVisible();
    expect(writes).toEqual([]);
    await button(enabledState, 'Save Disabled').click();
    await expect.poll(() => writes).toEqual([false]);
    await expect(button(page, 'Save Changes')).not.toBeVisible();
    await expect(enabledCheckbox(page)).not.toBeChecked();

    if (editor === 'guided') {
        const enabled = await openWizardChannelOptions(page);
        await enabled.check();
        await page.locator('.wiz-step', { hasText: 'Review' }).click();
        await page.getByRole('main').getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    } else {
        await enabledCheckbox(page).check();
        await deployChannel(page, 'Save and Deploy');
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
    await mockChannels(page, [overlap], {
        'GET /channels': () => { listReads++; return { list: { channel: [overlap] } }; },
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
    expect(deploys).toBe(0);
    await closeDialog(warning);

    const name = channelNameInput(page);
    await name.fill('Renamed overlap');
    const save = button(page, 'Save Changes');
    const enabledState = dialog(page, 'Confirm Channel Enabled State');
    await save.click();
    await button(enabledState, 'Cancel').click();
    await expect(save).toBeEnabled();
    await expect(name).toHaveValue('Renamed overlap');
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(writes).toEqual([]);

    await save.click();
    await button(enabledState, 'Save Enabled').click();
    const error = dialog(page, 'Error');
    await expect(error).toContainText('Validation unavailable');
    expect(writes).toEqual([]);
    await closeDialog(error);

    validatorAvailable = true;
    await save.click();
    await button(enabledState, 'Save Enabled').click();
    await expect.poll(() => writes).toEqual([true]);
    expect(validations).toBe(8);
    await expect(save).not.toBeVisible();
    await expect(enabledCheckbox(page)).toBeChecked();
    expect(overlap.name).toBe('Renamed overlap');

    await deployChannel(page);
    await expect.poll(() => deploys).toBe(1);
});

test('A save retry stops if the confirmed disabled state changes before the overwrite', async ({ page }) => {
    const overlap = channelFixture('overlap', true);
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
    await closeDialog(error);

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
        const overlap = channelFixture('overlap', !saveOnly);
        const receipt = gate();
        const writes: string[] = [];
        await mockChannels(page, [overlap], {
            [`POST /channels/overlap/enabled/${saveOnly}`]: async () => {
                writes.push('list request');
                await receipt.promise;
                return { __status: 502, body: { error: 'Channel action response lost' } };
            },
            'PUT /channels/overlap': (request: Request) => {
                writes.push('save');
                Object.assign(overlap, request.postDataJSON().channel);
                return true;
            },
            'POST /channels/overlap/_deploy': () => { writes.push('deploy'); return ''; }
        });
        await withGates([receipt], async () => {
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
                receipt.resolve();
                await expect(page.getByText(/Channel action response lost/)).toBeVisible();
                await expect(busy).not.toBeVisible();
                expect(writes).toEqual(['list request']);
                return;
            }

            await expect(confirm).toBeVisible();
            receipt.resolve();
            const error = dialog(page, 'Error');
            await expect(error).toContainText('Channel action response lost');
            await closeDialog(error);
            await confirm.click();
            const warning = dialog(page, 'Warning');
            await expect(warning).toContainText('The Disable action outcome is unknown.');
            expect(writes).toEqual(['list request']);
            await closeDialog(warning);

            // The lost list request did not reach the engine. A new confirmation
            // checks the channel again and may proceed without the earlier receipt.
            await deployChannel(page, action);
            const retryWrites = action === 'Save and Deploy' ? ['save', 'deploy'] : ['deploy'];
            await expect.poll(() => writes).toEqual(['list request', ...retryWrites]);
        });
    });
}
