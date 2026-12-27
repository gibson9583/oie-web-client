// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import { at, click, decision, fill, visible } from './channel-import.js';
import { press, visibleField } from './editor-controls.js';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';

const button = (name: string) => screen.queryByRole('button', { name });
const libraries = DEFAULT_FIXTURES['GET /codeTemplateLibraries'];

for (const target of [
    { query: 'libraryId=lib-1', task: 'Export Library' },
    { query: 'libraryId=lib-1&templateId=tpl-1', task: 'Export Code Template' },
    { query: 'templateId=tpl-1', task: 'Export Code Template' }
]) {
    test(`code template link selects its target after loading: ${target.query}`, async () => {
        const pending = gate();
        await mountApp('/code-templates?' + target.query, { fixtures: {
            'GET /codeTemplateLibraries': async () => { await pending.hold(); return libraries; },
        } });
        await pending.started;
        await screen.findByRole('button', { name: 'Refresh' });
        expect(button(target.task)).toBeNull();
        await act(async () => pending.release());
        await screen.findByRole('button', { name: target.task });
        expect(button('Save Changes')).toBeNull();
    });
}

for (const query of ['libraryId=missing', 'libraryId=lib-1&templateId=missing', 'libraryId=missing&templateId=tpl-1', 'libraryId=lib-1&templateId=']) {
    test(`code template link does not select a fallback for an invalid target: ${query}`, async () => {
        await mountApp('/code-templates?' + query);
        await visible('1 Library, 1 Code Template');
        expect(button('Export Library')).toBeNull();
        expect(button('Export Code Template')).toBeNull();
        await visible('Select a library or code template to edit it.');
    });
}

test('refresh preserves subsequent selection and clears a removed target without restoring the original link', async () => {
    let response: any = libraries;
    await mountApp('/code-templates?libraryId=lib-1&templateId=tpl-1', {
        fixtures: { 'GET /codeTemplateLibraries': () => response },
    });
    await screen.findByRole('button', { name: 'Export Code Template' });
    await press(within(screen.getByRole('treegrid')).getByText('Demo Library'));
    await click('Refresh');
    await screen.findByRole('button', { name: 'Export Library' });
    expect(button('Export Code Template')).toBeNull();
    response = { list: { codeTemplateLibrary: [] } };
    await click('Refresh');
    await visible('0 Libraries, 0 Code Templates');
    response = libraries;
    await click('Refresh');
    await visible('1 Library, 1 Code Template');
    expect(button('Export Library')).toBeNull();
    expect(button('Export Code Template')).toBeNull();
});

test('a deep-linked library retains the existing unsaved-navigation guard', async () => {
    await mountApp('/code-templates?libraryId=lib-1');
    await screen.findByRole('button', { name: 'Export Library' });
    fill(await visibleField<HTMLTextAreaElement>('textarea'), 'Unsaved library description');
    await click('Dashboard');
    await decision('Unsaved Changes', 'Cancel');
    await at(/\/code-templates\?libraryId=lib-1$/);
    expect((await visibleField('textarea')).value).toBe('Unsaved library description');
    expect(button('Export Library')).toBeTruthy();
});

test('failed refresh keeps the library model and unsaved edits retryable', async () => {
    let fail = false;
    await mountApp('/code-templates?libraryId=lib-1', { fixtures: {
        'GET /codeTemplateLibraries': () => fail ? { __status: 500 } : libraries,
    } });
    const refresh = async () => {
        await click('Refresh');
        await decision('Refresh', 'Refresh');
    };
    await screen.findByRole('button', { name: 'Export Library' });
    fill(await visibleField('textarea'), 'Unsaved diagnostic edit');
    fail = true;
    await refresh();
    const error = await screen.findByRole('dialog', { name: 'Error' });
    expect(error.textContent).toContain('HTTP 500.');
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect((await visibleField('textarea')).value).toBe('Unsaved diagnostic edit');
    await screen.findByRole('button', { name: 'Save Changes' });
    await visible('1 Library, 1 Code Template');
    expect(button('New Library')?.matches(':disabled')).toBe(false);
    const changed = 'Edits remain available after the failed refresh';
    fill(await visibleField('textarea'), changed);
    expect((await visibleField('textarea')).value).toBe(changed);
    fail = false;
    await refresh();
    await screen.findByRole('button', { name: 'Export Library' });
    await waitFor(() => expect(button('Save Changes')).toBeNull());
    expect((await visibleField('textarea')).value).not.toBe(changed);
});
