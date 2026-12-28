// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import {
    channelActions, channelFixture, compilerOffline, editorFixture, enableBeforeDeploy, failure, holdScriptValidation,
    invalidPlaceholder, invalidScript, onSecondRead, recordDeploys, requestedChannel, syntaxError, validate, type Channel,
} from '../../e2e/channel-action-fixtures.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press, tab } from './editor-controls.js';

const compilerError = 'Unknown error occurred during validation.';
const orderedChannel = (id: string, enabled: boolean) => channelFixture(id, enabled, 1);
const dialog = (name: string) => screen.findByRole('dialog', { name });
const button = (name: string, root = document.body) => within(root).findByRole<HTMLButtonElement>('button', { name });
async function cell(name: string) {
    const label = await within(await screen.findByRole('treegrid')).findByText(name);
    expect(isInaccessible(label)).toBe(false);
    return label.closest('td')!;
}
const channelNameInput = () => document.querySelector<HTMLInputElement>('.view-body input')!;
const enabledCheckbox = (name = 'Enabled', root = document.body) => within(root).getByRole<HTMLInputElement>('checkbox', { name });
const releases: (() => void)[] = [];

type Gate = ReturnType<typeof makeGate>;

function makeGate() {
    const pending = gate();
    releases.push(pending.release);
    let started = false;
    return {
        get started() { return started; },
        hold: () => { started = true; return pending.hold(); },
        waitUntilHeld: () => pending.started,
        open: () => act(async () => { pending.release(); }),
    };
}

afterEach(async () => {
    await act(async () => { for (const release of releases.splice(0)) release(); });
});

async function click(name: string, root = document.body) {
    const target = await button(name, root);
    await press(target);
}

async function dismissFeedback(name: string, ...messages: string[]) {
    const modal = await dialog(name);
    for (const message of messages) expect(modal.textContent).toContain(message);
    const close = within(modal).getAllByRole('button', { name: 'Close' }).at(-1)!;
    await press(close);
}

async function warning(message: string) {
    expect((await dialog('Warning')).textContent).toContain(message);
}

async function rowState(name: string, state: string) {
    await waitFor(() => {
        const row = within(screen.getByRole('treegrid')).getByText(name).closest<HTMLElement>('[role=row]')!;
        expect(isInaccessible(within(row).getByText(state))).toBe(false);
    });
}

async function saved() {
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull());
}

async function idle() {
    await waitFor(() => expect(document.querySelector('.content-row')?.getAttribute('aria-busy')).not.toBe('true'));
}

function setChecked(input: HTMLInputElement, checked: boolean) {
    expect(input.matches(':disabled, [aria-disabled=true]')).toBe(false);
    if (input.checked !== checked) fireEvent.click(input);
    expect(input.checked).toBe(checked);
}

function rename(value: string) {
    fireEvent.change(channelNameInput(), { target: { value } });
}

async function openEditor(editor: ReturnType<typeof editorFixture>, overrides: Record<string, unknown>, surface = 'edit') {
    await mountApp(`/channels/${editor.channel.id}/${surface}`, { fixtures: { ...editor.routes, ...overrides } });
    await screen.findByDisplayValue(editor.channel.name);
}

async function openList(...args: Parameters<typeof channelActions>) {
    const state = channelActions(...args);
    await mountApp('/channels', { fixtures: state.fixtures });
    await screen.findByRole('treegrid');
    return state;
}

async function selectChannels(...channels: (string | { name: string })[]) {
    for (const [index, channel] of channels.entries()) {
        const name = typeof channel === 'string' ? `RT ${channel}` : channel.name;
        fireEvent.click(await cell(name), { ctrlKey: index > 0 });
    }
}

async function runListAction(action: 'Enable' | 'Disable', ...channels: (string | { name: string })[]) {
    await selectChannels(...channels);
    await click(action + ' Channel');
}

async function remountChannelList() {
    await click('Dashboard');
    await screen.findByText('Demo Started');
    expect(location.pathname).toBe('/dashboard');
    await click('Channels');
    await screen.findByRole('treegrid');
}

async function deployChannel(confirm: 'Deploy' | 'Save and Deploy' = 'Deploy') {
    await click('Deploy Channel');
    await click(confirm, await dialog('Deploy Channel'));
}

async function dismissDeployBlock(editor: { deploys: number }) {
    await dismissFeedback('Warning', enableBeforeDeploy);
    expect(editor.deploys).toBe(0);
}

async function editDeployScript(script: string) {
    await tab('Scripts');
    fireEvent.input(document.querySelector('textarea.ce-area')!, { target: { value: script } });
}

async function refreshAfter(reads: () => number, action: 'Disable Channel' | 'Refresh') {
    const before = reads();
    await click(action);
    await expect.poll(reads).toBeGreaterThan(before);
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' }).disabled).toBe(false));
}

async function disableAndRefresh(reads: () => number) {
    await selectChannels('overlap');
    await refreshAfter(reads, 'Disable Channel');
}

async function editOverlap(...peers: string[]) {
    for (const id of peers) fireEvent.click(await cell(`RT ${id}`), { ctrlKey: true });
    await click('Edit Channel');
    await screen.findByDisplayValue('RT overlap');
}

async function editDuringDisable(writes: string[], ...peers: string[]) {
    await runListAction('Disable', 'first', 'overlap', ...peers);
    await expect.poll(() => writes).toEqual(['first=false']);
    await editOverlap('first', ...peers);
}

async function openWizardChannelOptions() {
    await click('Open in Wizard');
    await click('Channel Options');
    return enabledCheckbox('Channel enabled');
}

test.each(['edit', 'guided'])('%s checks all four lifecycle scripts and saves an invalid channel disabled without deploying', async surface => {
    const channel = makeChannel('scripts');
    channel.deployScript = invalidScript;
    channel.undeployScript = '// undeploy';
    channel.postprocessingScript = '// postprocess';
    const editor = editorFixture(channel);
    const validated: string[] = [];
    await openEditor(editor, {
        'POST /javascript/_validate': (request: EngineRequest) => {
            validated.push(String(request.postData() ?? ''));
            return validate(request);
        }
    }, surface);
    rename('Scripts draft');
    if (surface === 'guided') await click('Save & Deploy');
    else await deployChannel('Save and Deploy');
    await dismissFeedback('Warning', 'Channel saved disabled', `Deploy script: ${syntaxError}`);
    expect(editor.enabledWrites).toEqual([false]);
    if (surface === 'edit') expect(enabledCheckbox().checked).toBe(false);
    expect(validated.sort()).toEqual([invalidScript, '// undeploy', channel.preprocessingScript, '// postprocess'].sort());
    expect(editor.deploys).toBe(0);
});

test('a lost invalid-save receipt clears Enable even after correcting the script', async () => {
    const editor = editorFixture(channelFixture('lost', false));
    editor.channel.deployScript = invalidScript;
    await openEditor(editor, {
        'POST /javascript/_validate': validate,
        'PUT /channels/lost': (request: EngineRequest) => {
            editor.save(request);
            return editor.enabledWrites.length === 1 ? failure(502, 'Save receipt lost') : true;
        },
    });
    setChecked(enabledCheckbox(), true);
    await click('Save Changes');
    await dismissFeedback('Error', 'Save receipt lost');
    expect(enabledCheckbox().checked).toBe(false);
    await editDeployScript('return;');
    await deployChannel('Save and Deploy');
    await dismissDeployBlock(editor);
    expect(editor.enabledWrites).toEqual([false, false]);
});

test('Save and Enable work without the optional validator plugin', async () => {
    const overlap = makeChannel('overlap');
    const disabled = channelFixture('disabled', false);
    const { writes, fixtures } = channelActions([overlap, disabled], {
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 },
        'POST /javascript/_validate': compilerOffline
    });
    await mountApp('/channels/overlap/edit', { fixtures });
    await dismissFeedback('Warning', 'The Web Support plugin is not installed');
    await screen.findByDisplayValue(overlap.name);
    rename('Script changes');
    await click('Save Changes');
    expect(isInaccessible(await screen.findByText('Saved Script changes'))).toBe(false);
    expect(writes).toEqual(['save=true']);

    await click('Channels');
    await runListAction('Enable', disabled);
    await rowState(disabled.name, 'Enabled');
    expect(writes).toEqual(['save=true', 'disabled=true']);
});

test('a validator outage blocks enabled saves but allows a disabled draft', async () => {
    const editor = editorFixture(channelFixture('disabled-draft', false));
    let offline = true;
    await openEditor(editor, {
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': [],
        'POST /extensions/websupport/javascript/_validate': (request: EngineRequest) => {
            if (!offline) return { error: null };
            return request.postData() === editor.channel.preprocessingScript ? { error: compilerError } : compilerOffline;
        },
    });
    rename('Disabled script draft');

    const enabled = enabledCheckbox();
    setChecked(enabled, true);
    await click('Save Changes');
    await dismissFeedback('Error',
        `Validation unavailable for the Preprocessor script: ${compilerError}`,
        'Validation unavailable for the Deploy script', 'Compiler offline');
    expect(editor.enabledWrites).toEqual([]);
    setChecked(enabled, false);

    await deployChannel('Save and Deploy');
    await dismissFeedback('Warning', 'Channel saved disabled without script validation');
    expect(editor.enabledWrites).toEqual([false]);
    expect(editor.deploys).toBe(0);

    offline = false;
    await click('Deploy Channel');
    await dismissDeployBlock(editor);

    // Debug Deploy also saves first. A working validator and an unchanged
    // disabled channel must never let that path send a deploy request.
    await click('Debug Channel');
    await click('Debug Deploy');
    await dismissDeployBlock(editor);
    expect(editor.enabledWrites).toEqual([false]);

    setChecked(enabled, true);
    await deployChannel('Save and Deploy');
    await expect.poll(() => editor.deploys).toBe(1);
    expect(editor.enabledWrites).toEqual([false, true]);
});

test('a script validation response from a retired session cannot save the channel', async () => {
    const editor = editorFixture(makeChannel('script-session'));
    const validation = makeGate();
    await openEditor(editor, {
        'POST /javascript/_validate': holdScriptValidation(editor.channel.preprocessingScript, validation, syntaxError)
    });
    rename('Unsaved script draft');
    await click('Save Changes');
    await validation.waitUntilHeld();
    const session = await import('../../web-administrator/client/core/engine-fetch.js');
    session.discardEngineResponses();
    await validation.open();
    await idle();
    expect(editor.enabledWrites).toEqual([]);
    expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
});

test('mixed Enable skips remote changes while rows are queued, including shared tag references', async () => {
    const channels = ['first', 'disabled', 'revised', 'stamped', 'tagged', 'dependent', 'unchanged', 'overlap']
        .map(id => channelFixture(id, id === 'disabled' || id === 'overlap'));
    const [first, disabled, revised, stamped, tagged, dependent, unchanged, overlap] = channels;
    for (const channel of channels) {
        channel.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    }
    first.exportData.dependencyIds = { string: [revised.id, stamped.id] };
    const tag = { id: 'approved', name: 'Approved', channelIds: { string: [first.id, tagged.id, unchanged.id] } };
    const tagReference = { '@reference': '../../../../channel/exportData/channelTags/channelTag' };
    first.exportData.channelTags = { channelTag: tag };
    tagged.exportData.channelTags = unchanged.exportData.channelTags = { channelTag: tagReference };
    first.deployScript = '// hold first channel validation';
    const validation = makeGate();
    const { writes, listReads } = await openList(channels, {
        // The engine is already enabled again by the time the list refreshes.
        'POST /channels/overlap/enabled/false': () => '',
        'GET /channels/*': (request: EngineRequest) => {
            const channel = requestedChannel(channels, request);
            if (channel.exportData.channelTags?.channelTag !== tagReference) return { channel };
            return { channel: { ...channel, exportData: { ...channel.exportData, channelTags: { channelTag: tag } } } };
        },
        'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation),
    });
    await disableAndRefresh(listReads);
    await runListAction('Enable', ...channels);
    await validation.waitUntilHeld();
    disabled.exportData.metadata.enabled = false;
    overlap.exportData.metadata.enabled = false;
    revised.revision++;
    stamped.exportData.metadata.lastModified.time++;
    first.exportData.dependencyIds.string.reverse();
    tagged.exportData.channelTags = null;
    dependent.exportData.dependencyIds = { string: revised.id };
    await validation.open();

    for (const channel of [disabled, revised, stamped, tagged, dependent, overlap]) {
        await warning(`${channel.name}: The saved channel changed.`);
    }
    expect(writes).toEqual(['first=true', 'unchanged=true']);
});

for (const enabled of [true, false]) {
    const action = enabled ? 'Enable Channel' : 'Disable Channel';
    test(`${action} keeps filtered targets and reports partial failure after navigation`, async () => {
        const channels = ['batch-first', 'batch-second', 'excluded'].map(id => channelFixture(id, !enabled));
        const [first, second, excluded] = channels;
        const pending = makeGate();
        const { writes } = await openList(channels, {
            [`POST /channels/${first.id}/enabled/${enabled}`]: async () => {
                await pending.hold();
                return { __status: 502, body: { error: 'ENGINE_UNREACHABLE', message: 'Could not reach the Open Integration Engine.' } };
            }
        });
        await selectChannels(...channels);
        fireEvent.change(screen.getByPlaceholderText('Enter channel tag or name'), { target: { value: 'batch-' } });
        await waitFor(() => expect(within(screen.getByRole('treegrid')).queryByText(excluded.name)).toBeNull());
        await click(action);
        await pending.waitUntilHeld();
        await remountChannelList();
        await button(action);
        await pending.open();
        await dismissFeedback(enabled ? 'Warning' : 'Error', enabled ? `${first.name}: Could not reach` : 'Could not reach');
        await rowState(second.name, enabled ? 'Enabled' : 'Disabled');
        expect(writes).toEqual([`${second.id}=${enabled}`]);
    });
}

for (const settled of [false, true]) {
    test(`newer Enable follows a local Disable ${settled ? 'before its list refresh' : 'still in flight'}`, async () => {
        const channels = ['first', 'target', 'peer'].map(id => channelFixture(id, id !== 'first'));
        const [first, target, peer] = channels;
        first.deployScript = '// hold first channel validation';
        const heldDisable = settled ? peer : target;
        const disable = makeGate();
        const validation = makeGate();
        const { writes } = await openList(channels, {
            'POST /javascript/_validate': holdScriptValidation(first.deployScript, validation),
        }, { beforeDisable: { [heldDisable.id]: disable } });
        await runListAction('Disable', ...(settled ? [target, peer] : [target]));
        await disable.waitUntilHeld();

        fireEvent.click(await cell(first.name), { ctrlKey: true });
        await click('Enable Channel');
        await validation.waitUntilHeld();
        await disable.open();
        await rowState(target.name, 'Disabled');

        await validation.open();
        await rowState(target.name, 'Enabled');
        expect(writes).toEqual(settled
            ? ['target=false', 'peer=false', 'first=true', 'target=true', 'peer=true']
            : ['target=false', 'first=true', 'target=true']);
        expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
    });
}

// Deployment from the classic editor, wizard, and debugger.

test('classic deployment rechecks the saved channel after confirmation', async () => {
    const channel = channelFixture('fresh-deploy', true);
    const editor = editorFixture(channel);
    let readback: unknown = { channel };
    await openEditor(editor, { 'GET /channels/fresh-deploy': () => readback });
    const results = [
        ['Warning', enableBeforeDeploy, { channel: { ...channel, exportData: { metadata: { enabled: false } } } }],
        ['Warning', 'is invalid', { channel: invalidPlaceholder(channel) }],
        ['Channel Deployment Failed', 'The saved channel is no longer available', { channel: null }],
        ['Channel Deployment Failed', 'Channel lookup unavailable', failure(503, 'Channel lookup unavailable')]
    ] as const;
    for (const [title, message, latest] of results) {
        readback = { channel };
        await click('Deploy Channel');
        const confirmation = await dialog('Deploy Channel');
        readback = latest;
        await click('Deploy', confirmation);
        await dismissFeedback(title, message);
        expect(editor.deploys).toBe(0);
        expect(location.pathname).toBe('/channels/fresh-deploy/edit');
    }
});

for (const [change, receipt, pause] of [
    ['enable', 'accepted', 'response'],
    ['enable', 'lost after commit', 'response'],
    ['enable', 'accepted', 'readback'],
    ['invalid scripts', 'accepted', 'readback']
] as const) {
    test(`Queued Disable during editor ${change} (${receipt}, pending ${pause})`, async () => {
        const [first, overlap, peer] = ['first', 'overlap', 'peer']
            .map(id => orderedChannel(id, id !== 'overlap'));
        if (change === 'invalid scripts') overlap.deployScript = invalidScript;

        const firstWrite = makeGate();
        const editorPaused = makeGate();
        const holdReadback = pause === 'readback';
        let saved = false;
        const { writes } = await openList([first, overlap, peer], {
            'GET /channels/overlap': async () => {
                if (holdReadback && saved) await editorPaused.hold();
                return { channel: overlap };
            },
            'POST /javascript/_validate': validate,
        }, {
            afterDisable: { first: firstWrite },
            async saveOverlap(_submitted, commit) {
                commit();
                saved = true;
                if (!holdReadback) await editorPaused.hold();
                if (receipt === 'accepted') return true;
                return failure(502, 'Save response failed');
            }
        });
        await editDuringDisable(writes, 'peer');
        setChecked(enabledCheckbox(), true);
        const saveAndDeploy = !holdReadback && receipt === 'accepted';
        if (saveAndDeploy) await deployChannel('Save and Deploy');
        else await click('Save Changes');

        const savedEnabled = change === 'enable';
        const editorWrites = ['first=false', `save=${savedEnabled}`];
        await editorPaused.waitUntilHeld();
        expect(writes).toEqual(editorWrites);
        await firstWrite.open();
        const disableOverlapBeforePeer = holdReadback && !savedEnabled ? ['overlap=false'] : [];
        const peerWrites = [...editorWrites, ...disableOverlapBeforePeer, 'peer=false'];
        await expect.poll(() => writes).toEqual(peerWrites);

        if (holdReadback) {
            if (savedEnabled) await warning('RT overlap: The saved channel changed.');
            else expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
        }
        await editorPaused.open();
        if (receipt !== 'accepted') await dismissFeedback('Error', 'Save response failed');
        if (holdReadback) {
            await idle();
            expect(writes).toEqual(peerWrites);
        } else if (saveAndDeploy) {
            await expect.poll(() => writes).toEqual([...peerWrites, 'deploy']);
        } else {
            await warning('The saved channel changed. Try disabling it again.');
            expect(writes).toEqual(peerWrites);
        }
        expect(overlap.exportData.metadata.enabled).toBe(savedEnabled);
    });
}

function unchangedSaveFixture(id: string, enabled: boolean) {
    const channel = orderedChannel(id, enabled);
    channel.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    channel.exportData.metadata.pruningSettings = { archiveEnabled: true, pruneErroredMessages: false };
    Object.assign(channel.exportData, { channelTags: null, dependencyIds: null, dependentIds: null });
    return channel;
}

for (const saveType of ['classic Disable', 'invalid script', 'guided Disable', 'guided unchanged save']) {
    test(`an earlier verified Enable checks a later ${saveType}`, async () => {
        const guided = saveType.startsWith('guided');
        const invalid = saveType === 'invalid script';
        const savesEnabledChoice = saveType !== 'guided unchanged save';
        const first = orderedChannel('first', false);
        const overlap = unchangedSaveFixture('overlap', saveType === 'classic Disable');
        const validation = makeGate();
        let offline = false;
        const { writes } = await openList([first, overlap], {
            'GET /channels/overlap': onSecondRead(overlap, validation.hold),
            'POST /javascript/_validate': (request: EngineRequest) => offline ? compilerOffline : validate(request),
        });
        await runListAction('Enable', 'first', 'overlap');
        await validation.waitUntilHeld();
        await editOverlap('first');
        const enabled = guided ? await openWizardChannelOptions() : enabledCheckbox();
        if (invalid) {
            setChecked(enabled, true);
            await editDeployScript(invalidScript);
        } else if (saveType === 'guided Disable') {
            setChecked(enabled, true);
            offline = true;
            await click('Save Changes');
            await dismissFeedback('Error', 'Validation unavailable');
            setChecked(enabled, false);
        } else if (guided) {
            const clear = enabledCheckbox('Clear global channel map on deploy');
            setChecked(clear, false);
            setChecked(clear, true);
        } else setChecked(enabled, false);

        await click('Save Changes');
        if (invalid || offline) await dismissFeedback('Warning', offline
            ? 'Channel saved disabled without script validation.' : 'Channel saved disabled');
        if (guided) await cell(overlap.name);
        else await saved();
        const expected = guided ? ['first=true'] : ['first=true', 'save=false'];
        expect(writes).toEqual(expected);
        await validation.open();

        if (savesEnabledChoice) {
            await warning(guided
                ? "A later save confirmed the channel's enabled state. Try enabling it again."
                : 'RT overlap: The saved channel changed. Try enabling it again.');
            expect(writes).toEqual(expected);
        } else await expect.poll(() => writes).toEqual(['first=true', 'overlap=true']);
        expect(overlap.exportData.metadata.enabled).toBe(!savesEnabledChoice);
    });
}

for (const [scenario, finalWrites] of [
    ['enabled save after failed disable', ['first=false', 'save=false', 'save=true', 'peer=false']],
    ['in-flight disable before save', ['first=false', 'overlap=false', 'save=true']]
] as const) {
    test(`Channel save ordering with a queued Disable (${scenario})`, async () => {
        const [first, overlap, peer] = ['first', 'overlap', 'peer'].map(id => unchangedSaveFixture(id, true));
        const firstWrite = makeGate();
        const overlapWrite = makeGate();
        const dispatchBeforeSave = scenario === 'in-flight disable before save';
        const gates = { first: firstWrite, ...(dispatchBeforeSave ? { overlap: overlapWrite } : {}) };
        const failedDisable = scenario === 'enabled save after failed disable';
        const { writes } = await openList([first, overlap, peer], {}, {
            afterDisable: gates,
            saveOverlap(submitted, commit) {
                if (failedDisable && !submitted.exportData.metadata.enabled) return failure(503, 'Disabled save failed');
                commit();
                return true;
            }
        });
        await editDuringDisable(writes, 'peer');
        const enabled = await openWizardChannelOptions();
        setChecked(enabled, false);
        if (failedDisable) {
            await click('Save Changes');
            await dismissFeedback('Error', 'Disabled save failed');
        }
        setChecked(enabled, true);
        if (failedDisable) {
            await click('Basics');
            fireEvent.change(screen.getByLabelText('Channel name'), { target: { value: 'Renamed overlap' } });
        }
        if (dispatchBeforeSave) {
            await firstWrite.open();
            await expect.poll(() => writes).toContain('overlap=false');
        }
        await click('Save Changes');
        if (dispatchBeforeSave) {
            expect(writes).toEqual(['first=false', 'overlap=false']);
            await overlapWrite.open();
        }
        await cell(failedDisable ? 'Renamed overlap' : 'RT overlap');
        await firstWrite.open();
        if (failedDisable) await warning('The saved channel changed. Try disabling it again.');
        // A Disable already dispatched for overlap can finish before or after the peer.
        await expect.poll(() => dispatchBeforeSave ? writes.filter(write => write !== 'peer=false') : writes).toEqual(finalWrites);
        expect(overlap.exportData.metadata.enabled).toBe(true);
    });
}

test('List Deploy uses the fresh list after a remote Enable supersedes a local Disable', async () => {
    const overlap = orderedChannel('overlap', true);
    const { listDeploys, listReads } = await openList([overlap], {
        // Another operator re-enables before the refresh.
        'POST /channels/overlap/enabled/false': () => ''
    });
    await disableAndRefresh(listReads);
    await click('Deploy Channel');
    await expect.poll(() => listDeploys).toEqual([[overlap.id]]);
});

for (const disabled of ['selected', 'prerequisite', 'both']) {
    test(`List Deploy filters a remote Disable during dependency confirmation (${disabled})`, async () => {
        const channels = ['selected', 'prerequisite'].map(id => orderedChannel(id, true));
        const { listDeploys } = await openList(channels, {
            'GET /server/channelDependencies': { set: { channelDependency: { dependentId: 'selected', dependencyId: 'prerequisite' } } }
        });
        await selectChannels('selected');
        await click('Deploy Channel');
        const prompt = await dialog('Channel dependencies');
        for (const channel of channels) channel.exportData.metadata.enabled = disabled !== 'both' && channel.id !== disabled;
        await click('Include and deploy', prompt);
        if (disabled === 'both') {
            expect(isInaccessible(await screen.findByText('Disabled channels will not be deployed.'))).toBe(false);
            expect(listDeploys).toEqual([]);
        } else {
            const target = disabled === 'selected' ? 'prerequisite' : 'selected';
            await expect.poll(() => listDeploys).toEqual([[target]]);
            await dismissFeedback('Warning', 'Disabled channels will not be deployed.');
            expect(isInaccessible(await screen.findByText(`Deploying RT ${target}`, { selector: '.toast-msg' }))).toBe(false);
        }
    });
}

function pauseDeployReads(channels: () => Channel[], paused?: Gate, finalRead = false) {
    let deploying = false;
    return {
        routes: {
            'GET /channels': async (request: EngineRequest) => {
                const snapshot = structuredClone(channels());
                const filtered = new URL(request.url()).searchParams.has('channelId');
                if (deploying && paused && !paused.started && filtered === finalRead) await paused.hold();
                return { list: { channel: snapshot } };
            },
            'GET /channels/statuses': { list: { dashboardStatus: [] } }
        },
        async start() {
            deploying = true;
            await click('Deploy Channel');
            await paused?.waitUntilHeld();
        }
    };
}

for (const [selection, outcome, afterDeployStarts] of [
    ['mixed', 'accepted', false], ['dependency', 'lost', true]
] as const) {
    test(`List Deploy with a queued Disable (${selection}, ${outcome})`, async () => {
        const channels = ['overlap', 'peer', 'target', 'prerequisite'].map(id => orderedChannel(id, id !== 'peer'));
        const [overlap, peer, target, prerequisite] = channels;
        const receipt = makeGate();
        const snapshot = outcome === 'accepted' ? undefined : makeGate();
        const deployReads = pauseDeployReads(() => channels, snapshot);
        const writes: string[] = [];
        const dependencies = [{ dependentId: target.id, dependencyId: prerequisite.id }];
        if (selection === 'dependency') dependencies.push({ dependentId: target.id, dependencyId: overlap.id });
        const { listDeploys } = await openList(channels, {
            ...deployReads.routes,
            'GET /server/channelDependencies': { set: { channelDependency: dependencies } },
            'POST /channels/overlap/enabled/true': async () => {
                writes.push('enable overlap');
                await receipt.hold();
                return '';
            },
            'POST /channels/peer/enabled/true': () => { peer.exportData.metadata.enabled = true; return ''; },
            'POST /channels/overlap/enabled/false': () => {
                writes.push('disable overlap');
                overlap.exportData.metadata.enabled = false;
                return outcome === 'lost' ? failure(502, 'Disable response lost') : '';
            }
        });
        await runListAction('Enable', 'overlap', 'peer');
        await receipt.waitUntilHeld();
        expect(writes).toEqual(['enable overlap']);
        if (!afterDeployStarts) await runListAction('Disable', overlap);
        if (selection === 'mixed') fireEvent.click(await cell(target.name), { ctrlKey: true });
        if (selection === 'dependency') await selectChannels(target);
        await deployReads.start();

        if (afterDeployStarts) await runListAction('Disable', overlap);
        if (snapshot) {
            await receipt.open();
            await dismissFeedback('Error');
            await snapshot.open();
        }

        const prompt = await dialog('Channel dependencies');
        expect(isInaccessible(within(prompt).getByText('RT prerequisite'))).toBe(false);
        await receipt.open();
        await expect.poll(() => writes).toEqual(['enable overlap', 'disable overlap']);
        await click(selection === 'dependency' ? 'Include and deploy' : 'Selected only', prompt);
        const expected = selection === 'dependency' ? [target.id, prerequisite.id] : [target.id];
        await expect.poll(() => listDeploys).toEqual([expected]);
    });
}

for (const [selection, saveType, receipt] of [
    ['dependency', 'invalid script', 'accepted'],
    ['dependency', 'manual', 'pending'],
    ['selected', 'manual', 'checking name']
] as const) {
    test(`List Deploy rechecks a ${selection} channel when saving it disabled (${saveType}, ${receipt})`, async () => {
        const target = orderedChannel('target', true);
        const editor = editorFixture(orderedChannel('overlap', true));
        const snapshot = makeGate(), saveResponse = makeGate();
        const deploys: string[][] = [];
        const dependency = selection === 'dependency';
        const invalid = saveType === 'invalid script';
        const deployReads = pauseDeployReads(() => [target, editor.channel], snapshot, !dependency);
        const attempted: boolean[] = [];
        let checkingName = false;
        await mountApp('/channels', { fixtures: {
            ...editor.routes,
            ...deployReads.routes,
            'GET /server/channelDependencies': { set: { channelDependency: dependency
                ? { dependentId: target.id, dependencyId: editor.channel.id } : [] } },
            'GET /channels/idsAndNames': async () => {
                if (checkingName) await saveResponse.hold();
                return { map: {} };
            },
            'POST /javascript/_validate': validate,
            'PUT /channels/overlap': async (request: EngineRequest) => {
                attempted.push(request.postDataJSON().channel.exportData.metadata.enabled);
                if (receipt !== 'checking name') await saveResponse.hold();
                editor.save(request);
                return true;
            },
            'POST /channels/_deploy?returnErrors=true': recordDeploys(deploys)
        } });
        await selectChannels(...(dependency ? [target] : [target, editor.channel]));
        await deployReads.start();
        if (dependency) await selectChannels(editor.channel);
        await editOverlap(...(dependency ? [] : [target.id]));
        if (invalid) await editDeployScript(invalidScript);
        else setChecked(enabledCheckbox(), false);
        checkingName = receipt === 'checking name';
        await click('Save Changes');
        if (dependency || checkingName) await saveResponse.waitUntilHeld();
        if (dependency) {
            await snapshot.open();
            expect(isInaccessible(within(await dialog('Channel dependencies')).getByText(editor.channel.name))).toBe(false);
        }
        const savePending = receipt === 'pending' || checkingName;
        if (!savePending) {
            await saveResponse.open();
            if (invalid) await dismissFeedback('Warning', 'Channel saved disabled');
            await saved();
        }
        await snapshot.open();
        if (dependency) await click('Include and deploy', await dialog('Channel dependencies'));
        await expect.poll(() => deploys).toEqual([[target.id]]);
        if (savePending) {
            expect(isInaccessible(await screen.findByText('Channels with a pending save or deployment will not be deployed.'))).toBe(false);
            expect(editor.enabledWrites).toEqual([]);
        }
        await saveResponse.open();
        await expect.poll(() => editor.enabledWrites).toEqual([false]);
        expect(attempted).toEqual([false]);
    });
}

test('Deploy and Save and Deploy both wait for an earlier queued Disable', async () => {
    const overlap = orderedChannel('overlap', true);
    const firstWrite = makeGate();
    const { writes } = await openList([orderedChannel('first', true), overlap], {}, { afterDisable: { first: firstWrite } });
    await editDuringDisable(writes);
    await deployChannel();
    await dismissFeedback('Warning', 'A Disable action is pending for this channel.');
    rename('Renamed overlap');
    await deployChannel('Save and Deploy');
    await warning('A Disable action is pending for this channel.');
    await firstWrite.open();
    await expect.poll(() => writes).toEqual(['first=false', 'save=true', 'overlap=false']);
    expect(overlap.exportData.metadata.enabled).toBe(false);
});

for (const surface of ['guided', 'debug'] as const) {
    test(`${surface} rechecks Disable during save readback (lost)`, async () => {
        const overlap = orderedChannel('overlap', true);
        const firstWrite = makeGate(), readback = makeGate();
        const message = 'Lost Disable response';
        const { writes } = await openList([orderedChannel('first', true), overlap], {
            'GET /channels/overlap': async () => {
                if (writes.includes('save=true')) {
                    if (!readback.started) await readback.hold();
                }
                return { channel: overlap };
            },
            'POST /channels/overlap/enabled/false': () => failure(502, message)
        }, { afterDisable: { first: firstWrite } });
        await editDuringDisable(writes);
        rename('Renamed overlap');
        if (surface === 'guided') {
            await click('Open in Wizard');
            await click('Save & Deploy');
        } else {
            await click('Debug Channel');
            const options = await dialog('Debug Channel Deploy Options');
            for (const name of ['Source connector scripts', 'Destination response transformer']) {
                setChecked(enabledCheckbox(name, options), true);
            }
            await click('Debug Deploy', options);
        }
        await readback.waitUntilHeld();
        await firstWrite.open();
        await dismissFeedback('Error', message);
        await readback.open();
        const saved = ['first=false', 'save=true'];
        await dismissFeedback('Warning', 'The Disable action outcome is unknown.');
        expect(writes).toEqual(saved);
    });
}

test('A displayed disabled row protects a metadata-less editor read until a later list explicitly confirms Enable', async () => {
    const overlap = orderedChannel('overlap', true);
    const { writes } = await openList([overlap], {
        'GET /channels/overlap': () => ({ channel: { ...overlap, exportData: {} } })
    });
    await runListAction('Disable', 'overlap');
    await button('Enable Channel');
    await editOverlap();
    await deployChannel();
    await dismissFeedback('Warning', enableBeforeDeploy);
    expect(writes).toEqual(['overlap=false']);

    overlap.exportData.metadata.enabled = true;
    await click('Channels');
    await selectChannels(overlap);
    await button('Disable Channel');
    await editOverlap();
    await deployChannel();
    await expect.poll(() => writes).toEqual(['overlap=false', 'deploy']);
});

// The editor opens on a stale Enabled snapshot after a list Disable.
async function openStaleEditor(scenario: 'stale list' | 'remote Enable' | 'conflict') {
    const overlap = orderedChannel('overlap', true);
    overlap.exportData.metadata.lastModified = { time: 1770000000100, timezone: 'UTC' };
    const stale = structuredClone(overlap);
    const editor = editorFixture(overlap);
    const conflict = scenario === 'conflict';
    let listReads = 0, detailReads = 0;
    const validator = { offline: scenario === 'remote Enable', calls: 0 };
    const attempts: boolean[] = [];
    await mountApp('/channels', { fixtures: {
        ...editor.routes,
        'GET /channels': () => {
            listReads++;
            return { list: { channel: [conflict ? editor.channel : stale] } };
        },
        'GET /channels/overlap': () => ({ channel: detailReads++ === 0 || (!conflict && !editor.enabledWrites.length)
            ? stale : editor.channel }),
        // Another client can re-enable without advancing the revision or save stamp.
        'POST /channels/overlap/enabled/false': () => { overlap.exportData.metadata.enabled = scenario === 'remote Enable'; return ''; },
        'POST /javascript/_validate': () => {
            validator.calls++;
            return validator.offline ? compilerOffline : { error: null };
        },
        'PUT /channels/overlap': (request: EngineRequest) => {
            attempts.push(request.postDataJSON().channel.exportData.metadata.enabled);
            if (!conflict) return editor.save(request);
            // A competing save and Enable land between final verification and PUT.
            overlap.revision++;
            overlap.exportData.metadata.lastModified.time += 2000;
            overlap.exportData.metadata.enabled = true;
            return false;
        }
    } });
    await disableAndRefresh(() => listReads);
    if (scenario === 'remote Enable') await refreshAfter(() => listReads, 'Refresh');
    await button(conflict ? 'Enable Channel' : 'Disable Channel');
    await editOverlap();
    expect(enabledCheckbox().checked).toBe(true);
    return { editor, validator, attempts };
}

for (const surface of ['classic', 'guided']) test(`A stale list and stale preflight preserve Disable until a fresh ${surface} Enable is accepted`, async () => {
    const { editor } = await openStaleEditor('stale list');
    rename('Renamed overlap');
    await click('Save Changes');
    const confirm = await dialog('Confirm Channel Enabled State');
    expect(editor.enabledWrites).toEqual([]);
    await click('Save Disabled', confirm);
    await saved();
    expect(enabledCheckbox().checked).toBe(false);
    expect(editor.enabledWrites).toEqual([false]);

    if (surface === 'guided') {
        const enabled = await openWizardChannelOptions();
        setChecked(enabled, true);
        await click('Review');
        await click('Save & Deploy', screen.getByRole('main'));
    } else {
        setChecked(enabledCheckbox(), true);
        await deployChannel('Save and Deploy');
    }
    await expect.poll(() => editor.deploys).toBe(1);
    expect(editor.enabledWrites).toEqual([false, true]);
});

test('A later Enable remains enabled when a rename resolves an earlier Disable receipt', async () => {
    const { editor, validator } = await openStaleEditor('remote Enable');
    await deployChannel();
    await dismissDeployBlock(editor);
    rename('Renamed overlap');
    await click('Save Changes');
    await click('Cancel', await dialog('Confirm Channel Enabled State'));
    expect(channelNameInput().value).toBe('Renamed overlap');
    expect(enabledCheckbox().checked).toBe(true);
    expect(editor.enabledWrites).toEqual([]);

    await click('Save Changes');
    await click('Save Enabled', await dialog('Confirm Channel Enabled State'));
    await dismissFeedback('Error', 'Validation unavailable');
    expect(editor.enabledWrites).toEqual([]);
    validator.offline = false;
    await click('Save Changes');
    await click('Save Enabled', await dialog('Confirm Channel Enabled State'));
    await saved();
    expect(editor.enabledWrites).toEqual([true]);
    expect(validator.calls).toBe(8);
    expect(enabledCheckbox().checked).toBe(true);
    expect(editor.channel.name).toBe('Renamed overlap');
    await deployChannel();
    await expect.poll(() => editor.deploys).toBe(1);
});

test('A save retry stops if the confirmed disabled state changes before the overwrite', async () => {
    const { editor, attempts } = await openStaleEditor('conflict');
    rename('Renamed overlap');
    await click('Save Changes');
    await dismissFeedback('Error', 'The saved channel changed while preparing to save.');
    expect(attempts).toEqual([false]);
    expect(editor.channel.exportData.metadata.enabled).toBe(true);
    expect(channelNameInput().value).toBe('Renamed overlap');
    await click('Save Changes');
    await click('Cancel', await dialog('Confirm Channel Enabled State'));
    expect(attempts).toEqual([false]);
});

for (const [action, outcome] of [
    ['Deploy', 'accepted'],
    ['Deploy', 'lost during confirmation'], ['Save and Deploy', 'lost during confirmation']
] as const) {
    test(`${action} handles the earlier list write (${outcome})`, async () => {
        const overlap = orderedChannel('overlap', true);
        const receipt = makeGate();
        const { writes } = await openList([overlap], {
            'POST /channels/overlap/enabled/false': async () => {
                writes.push('list request');
                await receipt.hold();
                return outcome === 'accepted' ? '' : failure(502, 'Channel action response lost');
            }
        });
        await runListAction('Disable', 'overlap');
        await receipt.waitUntilHeld();
        await editOverlap();
        if (action !== 'Deploy') rename('Renamed overlap');
        await click('Deploy Channel');
        const confirm = await dialog('Deploy Channel');
        if (outcome === 'accepted') {
            await click(action, confirm);
            const busy = await screen.findByText('Deploying channel…');
            expect(isInaccessible(busy)).toBe(false);
            await receipt.open();
            await warning(enableBeforeDeploy);
            expect(screen.queryByText('Deploying channel…')).toBeNull();
            expect(writes).toEqual(['list request']);
            return;
        }

        await button(action, confirm);
        await receipt.open();
        await dismissFeedback('Error', 'Channel action response lost');
        await click(action, confirm);
        await dismissFeedback('Warning', 'The Disable action outcome is unknown.');
        expect(writes).toEqual(['list request']);

        // A new confirmation rechecks the channel after the lost list request.
        await deployChannel(action);
        const retryWrites = action === 'Save and Deploy' ? ['save=true', 'deploy'] : ['deploy'];
        await expect.poll(() => writes).toEqual(['list request', ...retryWrites]);
    });
}

for (const failed of [false, true]) {
    test(`List Disable waits for an overlapping deployment (${failed ? 'failure' : 'success'})`, async () => {
        const response = makeGate();
        const { writes } = await openList(['overlap', 'peer'].map(id => orderedChannel(id, true)), {
            'POST /channels/_deploy?returnErrors=true': async (request: EngineRequest) => {
                writes.push(`deploy=${request.postDataJSON().set.string.join(',')}`);
                await response.hold();
                return failed ? failure(500, 'Deployment failed') : '';
            }
        });
        await selectChannels('overlap');
        await click('Deploy Channel');
        await response.waitUntilHeld();
        await click('Deploy Channel');
        await dismissFeedback('Warning', 'Channels with a pending save or deployment will not be deployed.');

        expect((await cell('RT overlap')).closest('tr')?.getAttribute('aria-selected')).toBe('true');
        fireEvent.click(await cell('RT peer'), { ctrlKey: true });
        await click('Disable Channel');
        await expect.poll(() => writes).toEqual(['deploy=overlap', 'peer=false']);
        await response.open();
        await expect.poll(() => writes).toEqual(['deploy=overlap', 'peer=false', 'overlap=false']);
    });
}
