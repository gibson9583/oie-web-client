// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { toggleConnectors } from './message-connector-links.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { cell, click, dialog, dismiss, visible } from './message-actions.js';
import { channelId, messageId, messagesPath, reprocessPath, entries, message, withRaw, status } from '../../e2e/message-reprocessing-fixtures.js';

const overwriteLabel = 'Overwrite existing messages and update statistics';
const options = () => dialog('Reprocessing Options');
const noOptions = () => expect(screen.queryByRole('dialog', { name: 'Reprocessing Options' })).toBeNull();

async function browse(saved = entries, deployment: unknown = status(), summary: unknown = { __status: 403 }, detail: unknown = withRaw()) {
    const writes: EngineRequest[] = [];
    await mountApp(`/messages/${channelId}`, { fixtures: {
        [`GET ${messagesPath}`]: { list: { message } },
        [`GET ${messagesPath}/${messageId}`]: detail,
        [`GET /channels/${channelId}/connectorNames`]: { map: { entry: saved } },
        [`GET /channels/${channelId}/status`]: deployment,
        'POST /channels/_getSummary': summary,
        [`POST ${reprocessPath}`]: (req: EngineRequest) => { writes.push(req); return ''; },
    } });
    return writes;
}

async function reprocess(action = 'destination task') {
    const target = await cell(action === 'source task' ? messageId : 'Failed Sender');
    if (action === 'destination row menu') {
        expect(target.matches(':disabled, [aria-disabled=true]')).toBe(false);
        fireEvent.contextMenu(target);
        await press(await screen.findByRole('menuitem', { name: 'Reprocess Message' }));
    } else {
        fireEvent.click(target);
        await click('Reprocess Message');
    }
}

function sender(root: HTMLElement, name: string) {
    const row = within(root).getByRole('row', { name });
    return within(row).getByRole<HTMLInputElement>('checkbox');
}

function setOverwrite(root: HTMLElement, checked: boolean) {
    const box = within(root).getByRole<HTMLInputElement>('checkbox', { name: overwriteLabel });
    if (box.checked !== checked) fireEvent.click(box);
    expect(box.checked).toBe(checked);
}

async function expectReplay(writes: EngineRequest[], ids: string[] | 'all', replace = false) {
    await click('OK', await options());
    expect(writes).toHaveLength(1);
    const params = new URL(writes[0].url()).searchParams;
    expect(params.get('replace')).toBe(String(replace));
    expect(params.get('filterDestinations')).toBe(String(ids !== 'all'));
    expect(params.getAll('metaDataId')).toEqual(ids === 'all' ? [] : ids);
}

for (const action of ['destination task', 'source task', 'destination row menu', 'destination task with Select All']) {
    test(`reprocessing uses deployed destinations through the ${action} after a saved deletion`, async () => {
        const writes = await browse(entries.filter(row => row.int !== 2));
        await reprocess(action);
        const prompt = await options();
        const source = action === 'source task';
        expect(sender(prompt, 'Failed Sender').checked).toBe(true);
        expect(sender(prompt, 'Succeeded Sender').checked).toBe(source);
        const selectAll = action === 'destination task with Select All';
        if (selectAll) await toggleConnectors(prompt, 'Select All');
        const all = source || selectAll;
        if (all) setOverwrite(prompt, true);
        await expectReplay(writes, all ? 'all' : ['7'], all);
    });
}

test('a destination removed from the saved channel remains selectable until redeployment', async () => {
    const writes = await browse(entries.filter(row => row.int !== 7));
    await reprocess();
    expect(sender(await options(), 'Failed Sender').checked).toBe(true);
    await expectReplay(writes, ['7']);
});

test('the sole deployed destination is still submitted explicitly', async () => {
    const single = entries.filter(row => row.int !== 2);
    const writes = await browse(single, status(single));
    await reprocess();
    expect(sender(await options(), 'Failed Sender').checked).toBe(true);
    await expectReplay(writes, ['7']);
});

test('without dashboard access a matching channel revision supplies the destinations', async () => {
    const summary = `<list><channelSummary><channelId>${channelId}</channelId><channelStatus>
        <deployedDate><time>1</time></deployedDate><deployedRevisionDelta>0</deployedRevisionDelta>
        <channel><id>${channelId}</id><destinationConnectors>
            <connector><metaDataId>2</metaDataId><name>Succeeded Sender</name><enabled>true</enabled></connector>
            <connector><metaDataId>7</metaDataId><name>Failed Sender</name><enabled>true</enabled></connector>
        </destinationConnectors></channel></channelStatus></channelSummary></list>`;
    let summaryReads = 0;
    const writes = await browse(entries, { __status: 403 }, () => { summaryReads++; return summary; });
    await reprocess();
    const prompt = await options();
    expect(sender(prompt, 'Succeeded Sender').checked).toBe(false);
    setOverwrite(prompt, true);
    await expectReplay(writes, ['7'], true);
    expect(summaryReads).toBe(2);
});

test('an undeployed destination starts with no destinations selected', async () => {
    const writes = await browse(entries, status(entries.filter(row => row.int !== 7)));
    await reprocess();
    const prompt = await options();
    expect(prompt.textContent).toContain('no longer deployed');
    expect(sender(prompt, 'Succeeded Sender').checked).toBe(false);
    setOverwrite(prompt, true);
    await expectReplay(writes, [], true);
});

test('without deployment access only a non-overwriting replay may use the original ID', async () => {
    const writes = await browse(entries.filter(row => row.int !== 7), { __status: 403 }, '<list/>');
    await reprocess();
    const prompt = await options();
    expect(prompt.textContent).toContain('Deployment status is unavailable');
    expect(within(prompt).queryByText('Select All')).toBeNull();
    setOverwrite(prompt, true);
    await click('OK', prompt);
    expect((await dialog('Error')).textContent).toContain('The selected destinations could not be verified');
    expect(writes).toHaveLength(0);
    await dismiss();
    setOverwrite(await options(), false);
    await expectReplay(writes, ['7']);
});

for (const statusUnavailable of [false, true]) {
    test(`overwrite stops when ${statusUnavailable ? 'the status lookup fails' : 'the destination is removed'} after the dialog opens`, async () => {
        const remaining = status(entries.filter(row => row.int !== 7));
        let deployment: unknown = status();
        const writes = await browse(entries, () => deployment);
        await reprocess();
        const prompt = await options();
        expect(sender(prompt, 'Failed Sender').checked).toBe(true);
        setOverwrite(prompt, true);
        deployment = statusUnavailable ? { __status: 503 } : remaining;
        await click('OK', prompt);
        expect((await dialog('Error')).textContent).toContain('Reprocess failed');
        expect(writes).toHaveLength(0);
        await dismiss();

        deployment = remaining;
        fireEvent.click(sender(await options(), 'Failed Sender'));
        fireEvent.click(sender(await options(), 'Succeeded Sender'));
        await expectReplay(writes, ['2'], true);
    });
}

test('selection changes during overwrite validation prevent submission', async () => {
    const pending = gate();
    let reads = 0;
    const writes = await browse(entries, async () => {
        if (++reads === 2) await pending.hold();
        return status();
    });
    try {
        const source = await cell(messageId);
        await reprocess();
        const prompt = await options();
        setOverwrite(prompt, true);
        await click('OK', prompt);
        await pending.started;
        expect(reads).toBe(2);
        fireEvent.click(source);
        await act(async () => pending.release());
        expect((await dialog('Error')).textContent).toContain('Message selection changed');
        expect(writes).toHaveLength(0);
    } finally { pending.release(); }
});

test('changing the selection after Select All restores explicit destination IDs', async () => {
    const writes = await browse();
    await reprocess();
    const prompt = await options();
    await toggleConnectors(prompt, 'Select All');
    fireEvent.click(sender(prompt, 'Failed Sender'));
    await expectReplay(writes, ['2']);
});

test('a late deployment lookup cannot open a dialog for a previously selected row', async () => {
    const pending = gate();
    let reads = 0;
    const writes = await browse(entries, async () => {
        if (++reads === 1) await pending.hold();
        return status();
    });
    try {
        await reprocess();
        await pending.started;
        expect(reads).toBe(1);
        await reprocess('source task');
        await options();
        await act(async () => pending.release());
        await expectReplay(writes, 'all');
        noOptions();
    } finally { pending.release(); }
});

for (const action of ['source task', 'destination task', 'destination row menu']) {
    test(`${action} blocks missing source raw even with destination raw`, async () => {
        let reads = 0;
        const writes = await browse(entries, status(), undefined, () => { reads++; return withRaw(7); });
        await reprocess(action);
        expect((await dialog('Error')).textContent).toContain('no source raw content was found');
        noOptions();
        expect(reads).toBe(1);
        expect(writes).toHaveLength(0);
    });
}

test('a failed detail load can be retried from the task pane without reselecting', async () => {
    let reads = 0;
    const writes = await browse(entries, status(), undefined, () => ++reads === 1 ? { __status: 503 } : withRaw());
    await press(await cell('Failed Sender'));
    expect((await dialog('Error')).textContent).toContain('Failed to load message content');
    await dismiss();
    await click('Reprocess Message');
    await expectReplay(writes, ['7']);
    await visible('Reprocess task submitted. Completion has not been confirmed.');
    expect(reads).toBe(3);
});

test('a missing source in detail prompts a fresh read and an empty stored string is valid', async () => {
    let reads = 0;
    const partial = { ...message, connectorMessages: { entry: message.connectorMessages.entry.slice(1) } };
    const writes = await browse(entries, status(), undefined, () => ++reads === 1 ? partial : withRaw(0, ''));
    await reprocess();
    await expectReplay(writes, ['7']);
    await visible('Reprocess task submitted. Completion has not been confirmed.');
    expect(reads).toBe(3);
});

for (const [reason, response, expected] of [
    ['pruned', message, 'no source raw content was found'],
    ['unavailable', { __status: 503 }, 'Could not verify source raw content'],
    ['wrong message', { ...withRaw(), messageId: '999' }, 'different message'],
    ['missing source', { ...message, connectorMessages: {} }, 'source connector was not returned'],
] as const) {
    test(`confirmation stops on ${reason} detail and can retry without widening replay`, async () => {
        let detail: unknown = withRaw();
        const writes = await browse(entries, status(), undefined, () => detail);
        await reprocess();
        const prompt = await options();
        detail = response;
        await click('OK', prompt);
        expect((await dialog('Error')).textContent).toContain(expected);
        expect(writes).toHaveLength(0);
        await dismiss();
        detail = withRaw();
        await expectReplay(writes, ['7']);
        noOptions();
        expect(writes).toHaveLength(1);
    });
}
