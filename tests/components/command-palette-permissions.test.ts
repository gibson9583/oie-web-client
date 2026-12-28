// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { button, bundled, path } from './admin-actions.js';
import { open, search } from './palette-actions.js';

const prerequisites = ['channel/doEditChannel', 'view/doShowChannel', 'channelEdit/doEditTransformer'];
const transformer = () => Array.from(document.querySelectorAll<HTMLElement>('.cmdk-opt'))
    .filter(option => option.textContent.includes('Open channel transformer'));

async function setup(start = '/events', denied: string[] = [], fixtures = {}) {
    const id = 'palette-permissions';
    const entry = `/plugins/${id}/entry.js`;
    const state = { denied, available: true, runs: 0 };
    vi.doMock(entry, () => ({ register(p: Platform) {
        p.setAuthorizationController({ checkTask: (group, task) => !state.denied.includes(group + '/' + task) });
        p.registerCommand({ id: 'open-channel-transformer', label: 'Open channel transformer',
            task: 'doEditChannel', rbac: 'channel',
            permissions: [['view', 'doShowChannel'], ['channelEdit', 'doEditTransformer']],
            visible: () => state.available,
            run: () => { state.runs++; p.router.navigate('/channels/c-started/transformer/0'); },
        });
    } }));
    const { platform } = await mountApp(start, { plugins: [...bundled, { id, authorization: true, entry }], fixtures });
    await button('Events');
    if (start === '/events') await screen.findByText('Server startup');
    else await screen.findByRole('region', { name: 'Message results', busy: false });
    await open();
    if (start === '/events') {
        search('>Open channel transformer');
        expect(transformer()).toHaveLength(1);
    }
    const update = (denied: string[], available = true) => act(() => {
        state.denied = denied;
        state.available = available;
        platform.store.setState('webPlugins', [...platform.store.getState('webPlugins')]);
    });
    return { state, platform, update };
}

test('command visibility composes with its legacy task and every additional prerequisite', async () => {
    const { state, update } = await setup('/events', [], {
        'GET /channels/c-started': { channel: makeChannel('c-started') },
    });
    for (const prerequisite of prerequisites) {
        update([prerequisite]);
        expect(transformer()).toHaveLength(0);
        update([]);
        expect(transformer()).toHaveLength(1);
    }
    update([], false);
    expect(transformer()).toHaveLength(0);
    update([]);
    expect(transformer()).toHaveLength(1);
    await press(transformer()[0]);
    await button('Back to Channel');
    await waitFor(() => expect(path()).toBe('/channels/c-started/transformer/0'));
    expect(state.runs).toBe(1);
});

for (const revoked of [...prerequisites, 'availability', 'logout']) {
    test(`queued command rechecks ${revoked} after closing the palette`, async () => {
        const { state, platform } = await setup();
        await act(async () => {
            fireEvent.click(transformer()[0]);
            if (revoked === 'availability') state.available = false;
            else if (revoked === 'logout') platform.store.setState('user', null);
            else state.denied = [revoked];
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        expect(document.querySelector('.cmdk')).toBeNull();
        expect(state.runs).toBe(0);
        expect(path()).toBe('/events');
        if (revoked === 'logout') expect(document.querySelector('.shell')).toBeNull();
    });
}

test('an open contextual palette recovers template permissions and removes revoked suggestions', async () => {
    let libraryReads = 0;
    const denied = ['channel/doEditCodeTemplates', 'codeTemplate/doRefreshCodeTemplates'];
    const { update } = await setup('/messages/c-started', denied, {
        'GET /codeTemplateLibraries': () => {
            libraryReads++;
            return { list: { codeTemplateLibrary: DEFAULT_FIXTURES['GET /codeTemplateLibraries'].list.codeTemplateLibrary
                .map(library => ({ ...library, enabledChannelIds: { string: 'c-started' } })) } };
        },
    });
    const suggested = '.cmdk-opt[data-group="Suggested"]';
    const libraries = () => screen.queryAllByText('code template library', { selector: suggested + ' .cmdk-hint' });
    await waitFor(() => expect(document.querySelectorAll(suggested)).toHaveLength(1));
    expect(libraryReads).toBe(0);
    update([]);
    await waitFor(() => expect(libraries()).toHaveLength(1));
    expect(libraryReads).toBe(1);
    update([...denied, 'channel/doEditChannel']);
    expect(document.querySelectorAll(suggested)).toHaveLength(0);
    expect(libraryReads).toBe(1);
    update([]);
    await waitFor(() => expect(libraries()).toHaveLength(1));
    expect(libraryReads).toBe(2);
});
