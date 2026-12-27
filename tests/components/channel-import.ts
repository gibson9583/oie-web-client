import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { existingGroups, type Model } from '../../e2e/channel-import-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { chooseFile, readParts } from './import-file.js';

export * from '../../e2e/channel-import-fixtures.js';

export async function setup(overrides: Model = {}, plugins: object[] = []) {
    const writes: { path: string; override: string | null; parts: Model }[] = [];
    const record = async (request: EngineRequest, result: unknown) => {
        const url = new URL(request.url());
        writes.push({ path: url.pathname, override: url.searchParams.get('override'), parts: await readParts(request) });
        return result;
    };
    const app = await mountApp('/channels', { plugins, fixtures: {
        'GET /channelgroups': { list: { channelGroup: existingGroups() } },
        'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [] } },
        'POST /channelgroups/_bulkUpdate': (request: EngineRequest) => record(request, true),
        'POST /codeTemplateLibraries/_bulkUpdate': (request: EngineRequest) => record(request, {
            codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: {} }
        }),
        ...overrides
    } });
    await screen.findAllByText('Demo Started');
    return { ...app, writes };
}

export function importFile(content: string, task = 'Import Group') {
    const format = content.trim().startsWith('<') ? 'xml' : 'json';
    return chooseFile(task, content, 'parity.' + format);
}

export const dialog = (name: string) => screen.findByRole('dialog', { name });

export async function visible(text: string) {
    const message = await screen.findByText(text);
    expect(isInaccessible(message)).toBe(false);
    return message;
}

export async function click(name: string, root: HTMLElement = document.body) {
    const button = await within(root).findByRole('button', { name });
    expect(button.matches(':disabled')).toBe(false);
    await act(async () => { fireEvent.click(button); });
}

export function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    expect(field.matches(':disabled') || field.readOnly || isInaccessible(field)).toBe(false);
    fireEvent.change(field, { target: { value } });
    expect(field.value).toBe(value);
}

export async function decision(dialogName: string, buttonName: string) {
    await click(buttonName, await dialog(dialogName));
}

export async function acceptChannelOverwrite() {
    await decision('Warning', 'OK');
    await decision('Import Channel', 'Yes');
}

export function at(pattern: RegExp) {
    return waitFor(() => expect(location.href).toMatch(pattern));
}
