// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from '../components/app.jsx';
import { press } from '../components/editor-controls.js';

const button = (name: string) => within(screen.getByRole('main')).getByRole('button', { name });
async function close(dialog: HTMLElement) {
    await press(within(dialog).getAllByRole('button', { name: /Close|OK/ }).at(-1)!);
    await waitFor(() => expect(dialog.isConnected).toBe(false));
}

async function edit(description?: string) {
    fireEvent.change(await screen.findByPlaceholderText('My Channel'), { target: { value: description ? 'Lost receipt' : 'Recovery channel' } });
    if (description) fireEvent.change(screen.getByLabelText('Description'), { target: { value: description } });
    await press(button('Next'));
    await press((await screen.findAllByRole('checkbox'))[0]);
    if (!description) {
        const tab = screen.getByRole('tab', { name: 'Deploy/Start Dependencies' });
        fireEvent.mouseDown(tab, { button: 0 });
        await press(tab);
        await press(screen.getAllByRole('button', { name: 'Add channel' })[0]);
        const picker = within(await screen.findByRole('dialog', { name: 'Add channels' }));
        await press(picker.getByRole('checkbox', { name: 'Prerequisite' }));
        await press(picker.getByRole('button', { name: /^Add/ }));
    }
    for (let step = 0; step < 5; step++) await press(button('Next'));
}

async function checkLibraries(request: EngineRequest, id: string) {
    expect(new URL(request.url()).search).toBe('?override=false');
    const form = request.postData() as FormData;
    expect(form).toBeInstanceOf(FormData);
    // CodeTemplateServletInterface replaces the library set. Template and
    // removal parts must be present and empty for an association-only edit.
    expect([...form.keys()].sort()).toEqual(['libraries', 'removedCodeTemplateIds', 'removedLibraryIds', 'updatedCodeTemplates']);
    async function readPart(key: string) {
        const blob = form.get(key) as Blob;
        expect(blob.type).toBe('application/json');
        const data = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsText(blob);
        });
        return JSON.parse(data);
    }
    expect(await readPart('libraries')).toEqual({ list: { codeTemplateLibrary: [
        expect.objectContaining({
            id: 'lib-1', revision: 1, enabledChannelIds: { string: [id] }, disabledChannelIds: '',
            codeTemplates: { codeTemplate: [{ '@version': '4.6.0', id: 'tpl-1' }] },
        }),
    ] } });
    expect(await readPart('updatedCodeTemplates')).toEqual({ list: { codeTemplate: [] } });
    expect(await readPart('removedCodeTemplateIds')).toEqual({ set: { string: [] } });
    expect(await readPart('removedLibraryIds')).toEqual({ set: { string: [] } });
}

const receipt = { codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false } };
for (const [fresh, failure, refusal] of [
    [true, 'library', false], [true, 'deployment', false], [false, 'channel', false], [false, 'graph', false],
    [true, 'channel', false], [true, 'graph', false], [false, 'library', false], [false, 'deployment', false],
    [true, 'library', true], [false, 'graph', true],
] as const) {
    const outcome = refusal ? 'refusal' : 'failure';
    test(`F08: ${fresh ? 'new' : 'existing'} wizard resumes after ${failure} ${outcome}`, async () => {
        let channel: any = fresh ? null : makeChannel('recovery');
        let graph: any[] = [];
        const attempts: string[] = [], accepted: string[] = [];
        const libraryWrites: EngineRequest[] = [], channelWrites: EngineRequest[] = [];
        const libraries = structuredClone(DEFAULT_FIXTURES['GET /codeTemplateLibraries']);
        function attempt(stage: string, apply: () => unknown) {
            const fail = failure === stage && !attempts.includes(stage);
            attempts.push(stage);
            if (fail && refusal) {
                // The engine can explicitly refuse a library save. A graph
                // setter can instead return normally without persisting it.
                if (stage === 'library') return { codeTemplateLibrarySaveResult: { librariesSuccess: false, overrideNeeded: false } };
                return { __status: 204 };
            }
            if (fail) return { __status: 503, body: { error: `synthetic ${stage} failure` } };
            accepted.push(stage);
            return apply();
        }
        const write = (request: EngineRequest) => {
            channelWrites.push(request);
            return attempt('channel', () => {
                channel = request.postDataJSON().channel;
                if (fresh) channel.revision = 1;
                return true;
            });
        };
        const path = fresh ? '/channels/new/guided' : '/channels/recovery/guided';
        await mountApp(path, { fixtures: {
            'GET /channels/*': () => ({ channel }),
            'GET /channels/idsAndNames': { map: { entry: [{ string: ['root', 'Prerequisite'] }] } },
            'GET /codeTemplateLibraries': () => libraries,
            'POST /channels': write,
            'PUT /channels/*': write,
            'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => {
                libraryWrites.push(request);
                return attempt('library', () => {
                    libraries.list.codeTemplateLibrary[0].enabledChannelIds = { string: [channel.id] } as any;
                    return receipt;
                });
            },
            'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
            'PUT /server/channelDependencies': (request: EngineRequest) => attempt('graph', () => {
                graph = request.postDataJSON().set.channelDependency;
                return '';
            }),
            'POST /channels/*/_deploy': () => attempt('deployment', () => ''),
        } });
        await edit();
        await press(button(fresh ? 'Create & Deploy' : 'Save & Deploy'));
        const error = await screen.findByRole('dialog', { name: failure === 'deployment' ? 'Channel Deployment Failed' : 'Error' });
        const message = !refusal ? `synthetic ${failure} failure`
            : failure === 'graph' ? 'did not persist the selected dependency changes' : 'library changes were not confirmed';
        expect(error.textContent).toContain(message);
        await close(error);
        expect(location.pathname).toBe(path);
        expect(screen.getByRole('status').textContent).toMatch(failure === 'deployment' ? /Deployment failed/ : /pending|save failed/);
        expect(!window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(failure !== 'deployment');
        const stages = ['channel', 'library', 'graph', 'deployment'];
        const index = stages.indexOf(failure);
        expect(attempts).toEqual(stages.slice(0, index + 1));
        if (fresh && failure === 'channel') {
            await press(button('Create & Deploy'));
            const prompt = await screen.findByRole('dialog', { name: 'Creation Outcome Unknown' });
            await press(within(prompt).getByRole('button', { name: 'Retry Creation' }));
        } else await press(button(failure === 'deployment' ? 'Retry Deploy' : 'Save & Deploy'));
        await waitFor(() => expect(location.pathname).toBe('/dashboard'));
        await screen.findByText('Demo Started');
        expect(accepted).toEqual(stages);
        expect(attempts).toEqual([...stages.slice(0, index + 1), ...stages.slice(index)]);
        expect(graph).toEqual([{ dependentId: channel.id, dependencyId: 'root' }]);
        for (const request of libraryWrites) await checkLibraries(request, channel.id);
        for (const request of channelWrites) {
            expect(request.method()).toBe(fresh ? 'POST' : 'PUT');
            expect(request.postDataJSON().channel).toMatchObject({ id: channel.id, name: 'Recovery channel' });
        }
    });
}

// Simulate the engine's singleton collection representation on readback.
function singleton(value: any): any {
    if (Array.isArray(value)) return value.length === 1 ? singleton(value[0]) : value.map(singleton);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, singleton(v)]));
}

for (const description of ['Recovery description', '123', 'false', '1.0', 'null']) {
    test(`F08: a lost creation response with default metadata columns and description ${JSON.stringify(description)} resumes pending libraries without another create`, async () => {
        let channel: any = null;
        const writes: EngineRequest[] = [], libraryWrites: EngineRequest[] = [];
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await mountApp('/channels/new/guided', { fixtures: {
            'GET /channels/*': () => ({ channel }),
            'POST /channels': async (request: EngineRequest) => {
                writes.push(request);
                channel = singleton(request.postDataJSON().channel);
                channel.revision = 1;
                await held;
                throw new TypeError('Lost response after commit');
            },
            'PUT /channels/*': (request: EngineRequest) => { writes.push(request); return true; },
            'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => { libraryWrites.push(request); return receipt; },
        } });
        await edit(description);
        const create = button('Create Channel');
        try {
            expect(create.matches(':disabled, [aria-disabled=true]')).toBe(false);
            act(() => { create.click(); create.click(); });
            await waitFor(() => expect(writes).toHaveLength(1));
            expect(document.querySelector<HTMLElement>('.content-row')?.inert).toBe(true);
            expect(channel).toMatchObject({ name: 'Lost receipt', description });
        } finally {
            release();
        }
        const error = await screen.findByRole('dialog', { name: 'Error' });
        expect(error.textContent).toContain('Channel save failed');
        expect(libraryWrites).toHaveLength(0);
        await close(error);
        if (description === '1.0') {
            // Same receipt stamp but a different Java String belongs to a different write.
            channel.description = '1';
            await press(button('Create Channel'));
            const mismatch = await screen.findByRole('dialog', { name: 'Error' });
            expect(mismatch.textContent).toContain('interrupted creation could not be verified');
            expect(writes).toHaveLength(1);
            expect(libraryWrites).toHaveLength(0);
            await close(mismatch);
            channel.description = description;
        }
        await press(button('Create Channel'));
        await waitFor(() => expect(location.pathname).toBe('/channels'));
        await screen.findByText('Demo Started');
        expect(writes.map(r => r.method())).toEqual(['POST']);
        expect(libraryWrites).toHaveLength(1);
        await checkLibraries(libraryWrites[0], channel.id);
    });
}
