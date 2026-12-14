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

for (const receipt of ['accepted', 'lost after commit', 'transport failure', 'engine failure', 'rejected'] as const) {
    test(`Disable waits for a newer save with an editor receipt of ${receipt}`, async ({ page }) => {
        const list = [channelFixture('first', true), channelFixture('overlap', false), channelFixture('peer', true)];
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
