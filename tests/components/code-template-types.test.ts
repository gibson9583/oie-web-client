// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { at, click, fill, visible } from './channel-import.js';
import { select } from './connector-panel.js';
import { press } from './editor-controls.js';
import { fixtures, pluginSource, templateEngine } from '../../e2e/template-provider-fixtures.js';
import { mountApp } from './app.jsx';
import { readParts } from './import-file.js';

const entry = '/api/webplugins/template-test/web/plugin.js';
const field = (name: string) => screen.getByText(name, { selector: '.field > label' }).parentElement!;
const type = () => field('Type').querySelector('select')!;

afterEach(() => {
    vi.doUnmock(entry);
    for (const key of Object.keys(window)) {
        if (key.startsWith('__template') || key === '__finishTemplateValidation') Reflect.deleteProperty(window, key);
    }
});

async function open(id = 'sample-1', libraries = fixtures()) {
    vi.doMock(entry, async () => import(/* @vite-ignore */ 'data:text/javascript;base64,' + Buffer.from(pluginSource).toString('base64')));
    const { state, routes } = templateEngine(libraries, true, readParts);
    const { platform } = await mountApp('/code-templates?templateId=' + id, { fixtures: routes });
    await screen.findByRole('button', { name: 'Export Code Template' });
    expect(Reflect.get(window, '__templateProviderReady')).toBe(true);
    return { platform, state };
}

async function save() {
    await click('Save Changes');
    await screen.findAllByText('Code templates saved');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull());
}

test('switching back to JavaScript saves all original context selections', async () => {
    const libraries = fixtures();
    const original = ['SOURCE_RECEIVER', 'SOURCE_FILTER_TRANSFORMER', 'DESTINATION_FILTER_TRANSFORMER',
        'DESTINATION_DISPATCHER', 'DESTINATION_RESPONSE_TRANSFORMER'];
    libraries[0].codeTemplates.codeTemplate[1].contextSet.delegate.contextType = original;
    const { state } = await open('js-1', libraries);
    await select(type(), 'sample-function-test');
    await select(type(), 'FUNCTION');
    await save();
    expect(state.writes[0].updatedCodeTemplates.list.codeTemplate).toEqual([]);
    fill(field('Name').querySelector('input')!, 'Renamed JavaScript Helper');
    await save();
    const saved = state.writes[1].updatedCodeTemplates.list.codeTemplate[0];
    expect(saved.contextSet.delegate.contextType).toEqual(original);
    expect(saved.properties.code).toBe('function js_helper() { return "original"; }');
});

test('async provider validation cannot report success after navigating away and back', async () => {
    const { state } = await open();
    const validate = async (count: number) => {
        await click('Validate Script');
        expect(Reflect.get(window, '__templateValidationStarted')).toBe(count);
    };
    const finish = async () => {
        await act(async () => { Reflect.get(window, '__finishTemplateValidation')(null); });
        expect(Reflect.get(window, '__templateValidationSettled')).toBe(true);
    };
    await validate(1);
    await click('Dashboard');
    await at(/\/dashboard$/);
    await visible('Demo Started');
    await click('Code Templates');
    await press(await within(await screen.findByRole('treegrid')).findByText('Sample Helper'));
    await screen.findByRole('textbox', { name: 'Sample source' });
    await finish();
    expect(screen.queryByText('Code template validated successfully')).toBeNull();
    await validate(2);
    await finish();
    await visible('Code template validated successfully');
    expect(state.jsValidations).toBe(0);
});

test('custom editors receive read-only state after save permission is revoked', async () => {
    const { platform, state } = await open();
    await act(async () => {
        platform.setAuthorizationController({ checkTask: (_group, task) => task !== 'doSaveCodeTemplates' });
    });
    expect(screen.getByLabelText('Sample source').getAttribute('readonly')).toBe('');
    expect(screen.getByLabelText('Sample function name').getAttribute('readonly')).toBe('');
    expect(type().disabled).toBe(true);
    expect(state.writes).toHaveLength(0);
});

test('schema failures prevent all writes while incomplete custom source remains saveable', async () => {
    const { state } = await open();
    fill(await screen.findByLabelText('Sample function name'), 'invalid-name');
    await click('Save Changes');
    const error = await screen.findByRole('dialog', { name: 'Error' });
    expect(error.textContent).toContain('Enter a valid function name');
    expect(state.writes).toHaveLength(0);
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    fill(screen.getByLabelText('Sample function name'), 'valid_name');
    fill(screen.getByLabelText('Sample source'), 'command incomplete(');
    await save();
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].updatedCodeTemplates.list.codeTemplate[0].properties.customSource).toBe('command incomplete(');
    expect(Reflect.get(window, '__templateValidationStarted') || 0).toBe(0);
});
