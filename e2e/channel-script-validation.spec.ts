import type { Locator, Page, Request } from '@playwright/test';
import { test as base, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import {
    channelActions, channelFixture, compilerOffline, editorFixture, enableBeforeDeploy, failure,
    holdScriptValidation, invalidPlaceholder, invalidScript, onSecondRead, syntaxError, validate,
} from './channel-action-fixtures.js';

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const warning = (page: Page) => dialog(page, 'Warning');
const close = (modal: Locator) => button(modal, 'Close').last().click();
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true });
const channelRow = (page: Page, name: string) => page.getByRole('row').filter({ has: cell(page, name) });
const channelNameInput = (page: Page) => page.locator('.view-body input').first();
const enabledCheckbox = (page: Page) => page.getByRole('checkbox', { name: 'Enabled', exact: true });

async function dismissFeedback(modal: Locator, ...messages: string[]) {
    for (const message of messages) await expect(modal).toContainText(message);
    await close(modal);
}

type Gate = ReturnType<typeof gate>;

function gate() {
    let open!: () => void;
    const wait = new Promise<void>(resolve => { open = resolve; });
    let started = false;
    return {
        open,
        get started() { return started; },
        hold: () => { started = true; return wait; },
        waitUntilHeld: () => expect.poll(() => started).toBe(true)
    };
}

const test = base.extend<{ makeGate: () => Gate }>({
    makeGate: async ({ page: _page }, use) => {
        const gates: Gate[] = [];
        try {
            await use(() => {
                const pending = gate();
                gates.push(pending);
                return pending;
            });
        } finally {
            // Release any held routes before the page is torn down.
            for (const pending of gates) pending.open();
        }
    }
});

async function mockChannelActions(page: Page, ...args: Parameters<typeof channelActions>) {
    const state = channelActions(...args);
    await mockEngine(page, state.fixtures);
    return state;
}

async function openEditor(page: Page, editor: ReturnType<typeof editorFixture>, overrides: Record<string, unknown>, surface = 'edit') {
    await mockEngine(page, { ...editor.routes, ...overrides });
    await page.goto(`/channels/${editor.channel.id}/${surface}`);
}

async function selectChannels(page: Page, ...channels: (string | { name: string })[]) {
    for (const [index, channel] of channels.entries()) {
        const name = typeof channel === 'string' ? `RT ${channel}` : channel.name;
        await cell(page, name).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
}

async function runListAction(page: Page, action: 'Enable' | 'Disable' | 'Deploy', ...channels: (string | { name: string })[]) {
    await selectChannels(page, ...channels);
    await button(page, `${action} Channel`).click();
}

async function startListAction(page: Page, action: 'Enable' | 'Disable', ...channels: (string | { name: string })[]) {
    await page.goto('/channels');
    await runListAction(page, action, ...channels);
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

async function dismissDeployBlock(page: Page, editor: { deploys: number }, previousDeploys = 0) {
    await dismissFeedback(warning(page), enableBeforeDeploy);
    expect(editor.deploys).toBe(previousDeploys);
}

const usePlainScriptEditor = (page: Page) => page.route('**/vendor/monaco/**', route => route.abort());

async function editDeployScript(page: Page, script: string) {
    await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
    await page.locator('textarea.ce-area').fill(script);
}

// Lifecycle script validation and invalid-save recovery.

test(`edit checks all four lifecycle scripts and saves an invalid channel disabled without deploying`, async ({ page }) => {
    const channel = makeChannel('scripts');
    channel.deployScript = invalidScript;
    channel.undeployScript = '// undeploy';
    channel.postprocessingScript = '// postprocess';
    const editor = editorFixture(channel);
    const validated: string[] = [];
    await openEditor(page, editor, {
        'POST /javascript/_validate': (request: Request) => {
            validated.push(request.postData() || '');
            return validate(request);
        }
    });
    await channelNameInput(page).fill('Scripts draft');
    await saveAndDeploy(page);
    await dismissFeedback(warning(page), 'Channel saved disabled', `Deploy script: ${syntaxError}`);
    await expect(enabledCheckbox(page)).not.toBeChecked();
    expect(editor.enabledWrites).toEqual([false]);
    expect(validated.sort()).toEqual([invalidScript, '// undeploy', channel.preprocessingScript, '// postprocess'].sort());
    expect(editor.deploys).toBe(0);
});

test('a lost invalid-save receipt clears Enable even after correcting the script', async ({ page }) => {
    const editor = editorFixture(channelFixture('lost', false));
    editor.channel.deployScript = invalidScript;
    await usePlainScriptEditor(page);
    await openEditor(page, editor, {
        'POST /javascript/_validate': validate,
        'PUT /channels/lost': (request: Request) => {
            editor.save(request);
            return editor.enabledWrites.length === 1 ? failure(502, 'Save receipt lost') : true;
        }
    });
    await enabledCheckbox(page).check();
    await button(page, 'Save Changes').click();
    await dismissFeedback(dialog(page, 'Error'), 'Save receipt lost');
    await expect(enabledCheckbox(page)).not.toBeChecked();
    await editDeployScript(page, 'return;');
    await saveAndDeploy(page);
    await dismissDeployBlock(page, editor);
    expect(editor.enabledWrites).toEqual([false, false]);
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

    const { writes } = await mockChannelActions(page, channels, {
        'GET /channels/changed': onSecondRead(changed, () => { changed.deployScript = invalidScript; }),
        'GET /channels/missing': { channel: invalidPlaceholder(missing) },
        'GET /channels/became-invalid': onSecondRead(becameInvalid, () => {
            Object.assign(becameInvalid, invalidPlaceholder(becameInvalid));
        }),
        'GET /channels/revised': onSecondRead(revised, () => {
            revised.revision++;
            revised.destinationConnectors.connector[0].properties.channelId = good.id;
        }),
        'GET /channels/disabled': onSecondRead(disabled, () => { disabled.exportData.metadata = { enabled: false }; }),
        'GET /channels/pruned': onSecondRead(pruned, () => { pruned.exportData.metadata.pruningSettings.pruneMetaDataDays = 15; }),
        'POST /javascript/_validate': (request: Request) =>
            request.postData() === unavailable.deployScript ? compilerOffline : validate(request),
    });
    await startListAction(page, 'Enable', ...channels);
    await dismissFeedback(warning(page),
        `${invalid.name}: Deploy script`,
        `${unavailable.name}: Validation unavailable for the Deploy script`,
        ...[missing, becameInvalid].map(channel => `${channel.name}: The saved channel is unavailable or invalid.`),
        ...[changed, revised, disabled, pruned].map(channel => `${channel.name}: The channel changed during validation`));
    expect(writes).toEqual(['good=true']);

    await runListAction(page, 'Enable', revised);
    await expect.poll(() => writes).toEqual(['good=true', 'revised=true']);
});

for (const pending of ['validation', 'syntax error', 'disable']) {
    test(`the newer list action supersedes a pending ${pending} only for overlapping rows`, async ({ page, makeGate }) => {
        const disabling = pending === 'disable';
        const first = channelFixture('first', true);
        const overlap = channelFixture('overlap', false);
        const peer = channelFixture('peer', disabling);
        first.deployScript = '// held validation';
        const paused = makeGate();
        const { writes } = await mockChannelActions(page, [first, overlap, peer], {
            'POST /javascript/_validate': holdScriptValidation(first.deployScript, paused, pending === 'syntax error' ? syntaxError : null)
        }, disabling ? { beforeDisable: { first: paused } } : {});
        // Leave overlap selected last to avoid activating peer by double-click.
        await startListAction(page, disabling ? 'Disable' : 'Enable', first, peer, overlap);
        await paused.waitUntilHeld();
        if (disabling) {
            await remountChannelList(page);
            await selectChannels(page, overlap);
        } else await cell(page, peer.name).click({ modifiers: ['ControlOrMeta'] });
        await cell(page, disabling ? overlap.name : first.name).click({ button: 'right' });
        await page.getByRole('menuitem', { name: disabling ? 'Enable Channel' : 'Disable Channel', exact: true }).click();
        const newer = disabling ? ['overlap=true'] : ['first=false', 'overlap=false'];
        await expect.poll(() => writes).toEqual(newer);
        paused.open();
        await expect(channelRow(page, peer.name).getByText(disabling ? 'Disabled' : 'Enabled', { exact: true })).toBeVisible();
        expect(writes).toEqual([...newer, ...(disabling ? ['first=false', 'peer=false'] : ['peer=true'])]);
        await expect(warning(page)).toHaveCount(0);
    });
}

test('guided Save & Deploy rechecks after dependency writes and each deployment retry', async ({ page }) => {
    const editor = editorFixture(makeChannel('dependency-deploy'));
    let graph: unknown[] = [];
    await openEditor(page, editor, {
        'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (request: Request) => {
            graph = request.postDataJSON().set.channelDependency;
            editor.channel.exportData.metadata.enabled = false;
            return '';
        },
        'POST /channels/dependency-deploy/_deploy': () => {
            editor.deploy();
            return editor.deploys === 1 ? failure(503, 'Deployment unavailable') : '';
        }
    }, 'guided');
    await channelNameInput(page).fill('Saved dependencies');
    await button(page, 'Next').click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await button(page, 'Add channel').first().click();
    await page.locator('.modal').getByText('Prerequisite', { exact: true }).click();
    await page.locator('.modal').getByRole('button', { name: /^Add/ }).click();
    await saveAndDeploy(page, 'guided');
    await dismissDeployBlock(page, editor);
    expect(graph).toHaveLength(1);

    editor.channel.exportData.metadata.enabled = true;
    await button(page, 'Deploy').click();
    await dismissFeedback(dialog(page, 'Channel Deployment Failed'), 'Deployment unavailable');
    const retry = button(page, 'Retry Deploy');
    editor.channel.exportData.metadata.enabled = false;
    await retry.click();
    await dismissDeployBlock(page, editor, 1);
    editor.channel.exportData.metadata.enabled = true;
    await retry.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(editor.enabledWrites).toEqual([true]);
    expect(editor.deploys).toBe(2);
});
