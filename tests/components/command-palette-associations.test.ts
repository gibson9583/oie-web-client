// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { readParts } from './import-file.js';
import { activate, click, labels, open, search } from './palette-actions.js';

function gate() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    const finish = () => act(async () => { release(); await promise; });
    return { promise, release, finish };
}

async function setup(view: 'guided' | 'edit', initial: boolean) {
    const channel = { ...makeChannel('association'), name: 'Association Channel' };
    let enabled = initial, holdNextRead = false, readHeld = false, returned = false, refreshed = false;
    const write = gate(), read = gate();
    const writes: EngineRequest[] = [];
    await mountApp(`/channels/association/${view}`, { fixtures: {
        'GET /channels/association': { channel },
        'GET /channels/idsAndNames': { map: { entry: [{ string: [channel.id, channel.name] }] } },
        'GET /codeTemplateLibraries': async () => {
            const catalog = { list: { codeTemplateLibrary: [{
                '@version': '4.6.0', id: 'shared', name: 'Shared Library', revision: 1,
                includeNewChannels: false, enabledChannelIds: enabled ? { string: channel.id } : '',
                disabledChannelIds: '', codeTemplates: null,
            }] } };
            if (enabled !== initial) refreshed = true;
            if (holdNextRead) {
                holdNextRead = false;
                readHeld = true;
                await read.promise;
                returned = true;
            }
            return catalog;
        },
        'POST /codeTemplateLibraries/_bulkUpdate': async (request: EngineRequest) => {
            writes.push(request);
            await write.promise;
            enabled = !initial;
            return { result: { overrideNeeded: false, librariesSuccess: true } };
        },
    } });
    const expectWrites = async (saving = true) => {
        expect(writes).toHaveLength(saving ? 1 : 0);
        expect(enabled).toBe(saving ? !initial : initial);
        if (saving) {
            const { libraries } = await readParts(writes[0]);
            const [library] = libraries.list.codeTemplateLibrary;
            expect(library.id).toBe('shared');
            expect(Array.of<string>().concat(library.enabledChannelIds?.string ?? []).includes(channel.id)).toBe(!initial);
        }
    };
    return {
        write, read, writes, expectWrites, hold: () => { holdNextRead = true; },
        held: () => readHeld, returned: () => returned, refreshed: () => refreshed,
        release() { write.release(); read.release(); },
    };
}

const button = (name: string) => screen.findByRole('button', { name });
const suggestions = () => labels('Suggested');

async function dependencies(initial: boolean, saving: boolean) {
    await click(await button('Set Dependencies'));
    const dialog = await screen.findByRole('dialog', { name: 'Channel Dependencies' });
    const checkbox = within(dialog).getAllByRole<HTMLInputElement>('checkbox')[0];
    expect(checkbox.checked).toBe(initial);
    await click(checkbox);
    expect(checkbox.checked).toBe(!initial);
    await click(within(dialog).getByRole('button', { name: 'OK' }));
    if (saving) {
        const confirm = await screen.findByRole('dialog', { name: 'Save Code Template Libraries' });
        await click(within(confirm).getByRole('button', { name: 'OK' }));
    }
    return dialog;
}

async function checkCatalog() {
    search('Shared Library');
    await waitFor(() => expect(labels()).toEqual(['Shared Library']));
    search('');
}

for (const action of ['revert', 'save', 'pending-save', 'remount-save', 'remount-pending-save'] as const) {
    test(`palette follows a classic dependency ${action} after a wizard handoff`, async () => {
        const saving = action !== 'revert';
        const remount = action.startsWith('remount-');
        const pending = action.endsWith('pending-save');
        const held = remount || pending;
        const fixture = await setup('guided', false);
        try {
            if (!held) fixture.write.release();
            await click((await screen.findByText('Dependencies', { selector: '.wiz-step span' })).closest<HTMLElement>('.wiz-step')!);
            const checkbox = (await screen.findAllByRole<HTMLInputElement>('checkbox'))[0];
            expect(checkbox.checked).toBe(false);
            if (!saving) await click(checkbox);
            await click(await button('Classic editor'));
            const dialog = await dependencies(!saving, saving);
            if (held) expect(fixture.writes).toHaveLength(1);
            else expect(dialog.isConnected).toBe(false);
            await open();
            if (remount) {
                const previous = document.querySelector('.view-body')!;
                search('#Association Channel');
                await activate('edit');
                await waitFor(() => expect(previous.isConnected).toBe(false));
                await waitFor(() => expect(document.querySelector<HTMLInputElement>('.view-body input[type=text]')?.value).toBe('Association Channel'));
                if (!pending) {
                    await fixture.write.finish();
                    expect(dialog.isConnected).toBe(false);
                }
                await open();
            }
            await checkCatalog();
            if (pending) {
                expect(suggestions()).toEqual(['Association Channel']);
                await fixture.write.finish();
                expect(dialog.isConnected).toBe(false);
            }
            await fixture.expectWrites(saving);
            expect(suggestions()).toEqual(['Association Channel', ...(saving ? ['Shared Library'] : [])]);
        } finally { fixture.release(); }
    });
}

for (const initial of [false, true]) {
    for (const pendingRead of [false, true]) {
        test(`messages palette follows a late association ${initial ? 'removal' : 'addition'} with a ${pendingRead ? 'pending' : 'completed'} catalog read`, async () => {
            const fixture = await setup('edit', initial);
            try {
                const dialog = await dependencies(initial, true);
                expect(fixture.writes).toHaveLength(1);
                await open();
                await checkCatalog();
                search('#Association Channel');
                await activate('messages');
                await waitFor(() => expect(document.querySelector<HTMLSelectElement>('select[aria-label="Channel"]')?.value).toBe('association'));
                if (pendingRead) fixture.hold();
                await open();
                if (pendingRead) {
                    expect(fixture.held()).toBe(true);
                    expect(suggestions()).toEqual(['Association Channel']);
                } else {
                    await checkCatalog();
                    expect(suggestions()).toEqual(['Association Channel', ...(initial ? ['Shared Library'] : [])]);
                }
                await fixture.write.finish();
                expect(dialog.isConnected).toBe(false);
                expect(fixture.refreshed()).toBe(true);
                const expected = ['Association Channel', ...(!initial ? ['Shared Library'] : [])];
                expect(suggestions()).toEqual(expected);
                if (pendingRead) {
                    await fixture.read.finish();
                    expect(fixture.returned()).toBe(true);
                    expect(suggestions()).toEqual(expected);
                }
                await fixture.expectWrites();
            } finally { fixture.release(); }
        });
    }
}
