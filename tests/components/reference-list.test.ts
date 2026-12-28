// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, isInaccessible, screen, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { fill } from './channel-import.js';
import { bundled } from './admin-actions.js';
import { select } from './connector-panel.js';
import { tab, visibleField } from './editor-controls.js';
import { CHANNEL_ID, FIXTURES, JS_CHANNEL_ID, PLUGIN } from '../../e2e/reference-list-fixtures.js';
import { mountApp } from './app.jsx';
import { gate } from '../extract/gate.js';

const entry = '/plugins/test-references/entry.js';
afterEach(() => { vi.doUnmock(entry); });

async function open(path: string, overrides = {}) {
    vi.doMock(entry, async () => import(/* @vite-ignore */ 'data:text/javascript;base64,' + Buffer.from(PLUGIN).toString('base64')));
    await mountApp(path, {
        plugins: [...bundled, { id: 'test-references', version: '1.0.0', entry }],
        fixtures: { ...FIXTURES, ...overrides }
    });
}

async function panel() {
    const label = await screen.findByText('Category', { selector: '.field label' });
    return label.closest<HTMLElement>('div.p-3')!;
}
async function categories(path: string) {
    await open(`/channels/${CHANNEL_ID}/${path}`);
    const root = await panel();
    const option = await within(root).findByRole('option', { name: 'Demo Lib' });
    const category = option.closest('select')!;
    const rows = () => Array.from(root.querySelectorAll('.step-item .truncate'), row => row.textContent);
    return { root, category, rows };
}

test('source transformer: context-filtered catalog, library and plugin references in Swing order', async () => {
    const { category, rows, root } = await categories('transformer/0');
    expect(Array.from(category.options, option => option.textContent)).toEqual([
        'All', 'Conversion Functions', 'Logging and Alerts', 'Database Functions', 'Utility Functions',
        'Date Functions', 'Message Functions', 'Map Functions', 'Channel Functions',
        'Demo Lib',
        'Alpha Functions', 'File Reader Functions', 'HTTP Listener Functions', 'HTTP Sender Functions', 'Zeta Functions'
    ]);

    await select(category, 'Conversion Functions');
    for (const name of ['Convert Demo to XML', 'Convert XML to JSON']) {
        expect(rows().filter(text => text === name)).toHaveLength(1);
    }
    await select(category, 'Demo Lib');
    expect(rows()).toEqual(['Src Helper']);
    await select(category, '');
    fill(within(root).getByPlaceholderText('Filter…'), 'Merged Connector');
    expect(isInaccessible(within(root).getByText('No matches'))).toBe(false);
});

test('response transformer: response entries in, source-only library and plugin entries out', async () => {
    const { category, rows } = await categories('response/1');
    expect(Array.from(category.options, option => option.textContent)).toEqual([
        'All', 'Conversion Functions', 'Logging and Alerts', 'Database Functions', 'Utility Functions',
        'Date Functions', 'Message Functions', 'Response Transformer', 'Map Functions', 'Channel Functions',
        'Demo Lib',
        'File Reader Functions', 'HTTP Listener Functions', 'HTTP Sender Functions', 'Zeta Functions'
    ]);

    await select(category, 'Demo Lib');
    expect(rows()).toEqual(['Resp Helper']);
});

test('filter reference lists map keys from every enabled filter rule', async () => {
    const channel = makeChannel(CHANNEL_ID);
    const type = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
    channel.sourceConnector.filter.elements = { [type]: [
        { '@version': '4.6.0', name: 'First', enabled: true, sequenceNumber: 0, script: 'return true;' },
        { '@version': '4.6.0', name: 'Later', enabled: true, sequenceNumber: 1, operator: 'AND', script: "channelMap.put('laterKey', 1); return true;" }
    ] };
    await mountApp(`/channels/${CHANNEL_ID}/filter/0`, { plugins: bundled, fixtures: { [`GET /channels/${CHANNEL_ID}`]: { channel } } });
    expect(isInaccessible(await within(await panel()).findByText('laterKey'))).toBe(false);
});

test('opening an empty filter excludes its connector’s transformer outputs', async () => {
    const channel = makeChannel(CHANNEL_ID);
    const js = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
    channel.sourceConnector.transformer.elements = { [js]: { enabled: true, script: "$c('laterStep', 1);" } };
    await mountApp(`/channels/${CHANNEL_ID}/filter/0`, { plugins: bundled, fixtures: { [`GET /channels/${CHANNEL_ID}`]: { channel } } });
    const refs = within(await panel());
    expect(isInaccessible(await refs.findByText('Available Variables'))).toBe(false);
    expect(refs.queryByText('laterStep')).toBeNull();
});

test('a template load that finishes after the scope is cleared does not restore it', async () => {
    const pending = gate();
    await open(`/channels/${JS_CHANNEL_ID}/edit`, {
        'GET /codeTemplateLibraries': async () => {
            await pending.hold();
            return FIXTURES['GET /codeTemplateLibraries'];
        }
    });
    const scope = await import('../../web-administrator/client/core/script-completions.js');
    await tab('Scripts');
    await select(await visibleField<HTMLSelectElement>('select:has(option[value="postprocessingScript"])'), 'postprocessingScript');
    await pending.started;
    await tab('Source');
    await act(async () => { pending.release(); });
    expect(scope.getActiveReferences()).toEqual([]);
    expect(scope.getActiveCompletions()).toEqual([]);
});
