// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { jettyError, jettyForbidden } from '../../e2e/channel-load-error-fixtures.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import { disposeApp, mountApp } from './app.jsx';

const channelId = 'load-error-channel';
const detail = `/channels/${channelId}`;
const error = () => screen.findByRole('dialog', { name: 'Error' });
const alert = () => document.querySelector<HTMLElement>('.view-body [role="alert"]')!;
const row = () => screen.findByRole('row', { name: /Demo Started/ });
const path = () => location.pathname + location.search;

async function click(button: HTMLElement) {
    expect(isInaccessible(button)).toBe(false);
    expect(button.closest(':disabled, [aria-disabled=true], [inert]')).toBeNull();
    await act(async () => { fireEvent.click(button); });
}

const task = async (name: string) => click(await screen.findByRole('button', { name }));

async function close(dialog: HTMLElement) {
    await click(within(dialog).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(dialog.isConnected).toBe(false);
}

function checkServerError(dialog: HTMLElement, message: string) {
    expect(dialog.textContent).toContain(message);
    expect(dialog.textContent).toContain('Check the engine server log for details.');
    expect(dialog.textContent).not.toContain('Request failed');
}

for (const [endpoint, resource] of [['/channelgroups', 'groups'], ['/server/channelTags', 'tags'], ['/channels/statuses', 'statuses']]) {
    test(`channel-list ${resource} failure keeps the failing resource and useful detail visible`, async () => {
        const detail = `${resource} unavailable: <img src="x" onerror="window.__unsafeLoad = true">`;
        await mountApp('/channels', { fixtures: {
            [`GET ${endpoint}`]: { __status: 500, body: { message: 'Request failed.', detailedError: detail } },
        } });
        const dialog = await error();
        expect(dialog.textContent).toContain(`Failed to load ${resource}: HTTP 500.`);
        expect(dialog.textContent).toContain(detail);
        expect(dialog.querySelector('img')).toBeNull();
        await close(dialog);
        await row();
        expect(alert().textContent).toContain(`${resource}: HTTP 500.`);
        expect(alert().textContent).not.toContain('Failed to load channels:');
        expect(alert().querySelector('img')).toBeNull();
        expect(Reflect.get(window, '__unsafeLoad')).toBeUndefined();
    });
}

test('transient list failure keeps live models, denial revokes them, and retry restores the list', async () => {
    let failure = 0;
    await mountApp('/channels', { fixtures: { 'GET /channels': () => failure
        ? { __status: failure, body: failure === 500 ? jettyError : jettyForbidden }
        : DEFAULT_FIXTURES['GET /channels'] } });
    await click(await row());
    const clone = () => screen.queryByRole('button', { name: 'Clone Channel' });
    expect(clone()).toBeTruthy();
    failure = 500;
    await task('Refresh');
    const transient = await error();
    expect(transient.textContent).toContain('HTTP 500.');
    await close(transient);
    expect(alert().textContent).toContain('Displayed data may be stale.');
    await row();
    expect(clone()).toBeTruthy();
    failure = 403;
    await task('Refresh');
    const denial = await error();
    expect(denial.textContent).toContain('HTTP 403. Access denied.');
    expect(denial.textContent).not.toContain('engine server log');
    await close(denial);
    expect(screen.queryByRole('row', { name: /Demo Started/ })).toBeNull();
    expect(clone()).toBeNull();
    expect(alert().textContent).not.toContain('stale');
    failure = 0;
    await task('Refresh');
    await row();
    expect(alert()).toBeNull();
});

test('channel-list network failure does not invent an HTTP status and can be retried', async () => {
    let offline = true;
    await mountApp('/channels', { intercept(url) {
        if (offline && url === '/api/channels') throw new TypeError('Failed to fetch');
    } });
    const dialog = await error();
    expect(dialog.textContent).toContain('Failed to load channels:');
    expect(dialog.textContent).not.toContain('HTTP');
    expect(dialog.textContent).not.toContain('engine server log');
    await close(dialog);
    offline = false;
    await task('Refresh');
    await row();
    expect(alert()).toBeNull();
});

const editorRoutes = [
    ['classic', 'edit'], ['guided', 'guided'], ['filter', 'filter/0'], ['transformer', 'transformer/0'], ['response transformer', 'response/1'],
];
for (const [surface, suffix] of editorRoutes) {
    test(`${surface} channel load reports a generic 500 and can be reopened after recovery`, async () => {
        const channel = makeChannel(channelId);
        const route = `${detail}/${suffix}`;
        await mountApp(route, { fixtures: { [`GET ${detail}`]: { __status: 500, body: jettyError } } });
        const dialog = await error();
        checkServerError(dialog, 'Load failed: HTTP 500.');
        expect(dialog.textContent).toContain('The channel could not be loaded.');
        expect(dialog.textContent).not.toContain('serializ');
        expect(path()).toBe('/channels');
        await close(dialog);
        await row();
        await disposeApp();
        await mountApp(route, { fixtures: { [`GET ${detail}`]: { channel } } });
        if (surface === 'classic') {
            await screen.findByRole('tab', { name: 'Summary' });
            await waitFor(() => expect(document.querySelector<HTMLInputElement>('.panel input[type=text]')?.value).toBe(channel.name));
        } else if (surface === 'guided') {
            const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Channel name' });
            expect(input.value).toBe(channel.name);
        } else await screen.findByRole('button', { name: 'Back to Channel' });
        expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
    });
}

for (const failure of ['useful detail', 'permission', 'network']) {
    test(`classic channel load retains ${failure} context and the existing return navigation`, async () => {
        await mountApp(`${detail}/edit`, { fixtures: { [`GET ${detail}`]: () => {
            if (failure === 'network') throw new TypeError('Failed to fetch');
            return failure === 'permission' ? { __status: 403, body: jettyForbidden }
                : { __status: 500, body: { message: 'Request failed.', detailedError: 'Channel service unavailable: <channel>' } };
        } } });
        const dialog = await error();
        expect(dialog.textContent).toContain('Load failed:');
        if (failure === 'useful detail') expect(dialog.textContent).toContain('HTTP 500. Channel service unavailable: <channel>');
        else if (failure === 'permission') expect(dialog.textContent).toContain('HTTP 403. Access denied. Check your permissions to view channels.');
        else expect(dialog.textContent).not.toContain('HTTP');
        if (failure !== 'useful detail') expect(dialog.textContent).not.toContain('engine server log');
        expect(path()).toBe('/channels');
        await close(dialog);
        await row();
    });
}

for (const [surface, suffix] of [['classic', 'edit'], ['guided', 'guided'], ['transformer', 'transformer/0']]) {
    test(`a departed ${surface} channel loader cannot report or navigate on late failure`, async () => {
        let release!: () => void;
        let started = false, returned = false;
        const pending = new Promise<void>(resolve => { release = resolve; });
        await mountApp(`${detail}/${suffix}`, { fixtures: { [`GET ${detail}`]: async () => {
            started = true;
            await pending;
            returned = true;
            return { __status: 500, body: jettyError };
        } } });
        try {
            await waitFor(() => expect(started).toBe(true));
            await task('Dashboard');
            await screen.findByText('Dashboard Tasks');
            expect(path()).toBe('/dashboard');
            await act(async () => { release(); await pending; });
            expect(returned).toBe(true);
            expect(screen.queryByRole('dialog', { name: 'Error' })).toBeNull();
            expect(path()).toBe('/dashboard');
        } finally { release(); }
    });
}

const libraryError = { __status: 500, body: { ...jettyError, url: '/api/codeTemplateLibraries' } };
const libraryFixtures = () => ({ [`GET ${detail}`]: { channel: makeChannel(channelId) }, 'GET /codeTemplateLibraries': libraryError });

test('classic Set Dependencies names the library load status and log guidance', async () => {
    await mountApp(`${detail}/edit`, { fixtures: libraryFixtures() });
    await task('Set Dependencies');
    checkServerError(await error(), 'Could not load dependencies: HTTP 500.');
});

test('guided Dependencies step names the failing resource and its status', async () => {
    await mountApp('/channels/new/guided', { fixtures: { 'GET /codeTemplateLibraries': libraryError } });
    const field = await screen.findByRole('textbox', { name: 'Channel name' });
    expect(field.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.change(field, { target: { value: 'Dependency Error' } });
    await task('Next');
    const dialog = await error();
    checkServerError(dialog, 'Failed to load dependencies: code template libraries: HTTP 500.');
    await close(dialog);
    expect(alert().textContent).toContain('Failed to load dependency choices: code template libraries: HTTP 500.');
});

test('the filter Reference list explains a library load failure', async () => {
    await mountApp(`${detail}/filter/0`, { fixtures: libraryFixtures() });
    const warning = await screen.findByRole('dialog', { name: 'Warning' });
    checkServerError(warning, 'Could not load user code-template libraries; showing built-ins only.');
    expect(warning.textContent).toContain('HTTP 500. The code template libraries could not be loaded.');
});

test('the alert wizard retains its default load-error text without a channel-specific formatter', async () => {
    await mountApp('/alerts/unavailable/guided', { fixtures: {
        'GET /alerts/unavailable': { __status: 500, body: { message: 'Alert unavailable', error: 'ALERT_UNAVAILABLE' } },
    } });
    const dialog = await error();
    expect(isInaccessible(within(dialog).getByText('Alert unavailable'))).toBe(false);
    expect(dialog.textContent).not.toContain('HTTP 500');
    expect(dialog.textContent).not.toContain('channel');
    expect(path()).toBe('/alerts');
    await close(dialog);
    await screen.findByRole('button', { name: 'New Alert' });
});
