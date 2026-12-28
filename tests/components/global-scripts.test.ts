// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { DEFAULT_FIXTURES } from '../../e2e/fixtures.js';
import { DEFAULT_SCRIPTS_XML, SCRIPT_KEYS, xmlScripts } from '../../e2e/global-scripts-fixtures.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { press } from './editor-controls.js';
import { chooseFile } from './import-file.js';
import { pendingPicker, pendingRead } from './pending-file.js';

const preventsClose = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const dialog = (name: string) => screen.findByRole('dialog', { name });
const chooseScripts = (xml: string) => chooseFile('Import Scripts', xml, 'scripts.xml');
const editors = () => document.querySelectorAll<HTMLTextAreaElement>('textarea.ce-area');
const content = () => document.querySelector<HTMLElement>('.content-row')!;

async function scripts(fixtures: Record<string, unknown> = {}, deniedTask?: string) {
    const entry = '/plugins/script-rbac/entry.js';
    if (deniedTask) {
        vi.doMock(entry, () => ({
            register: (p: Platform) => p.setAuthorizationController({
                checkTask: (_group: string, task: string) => task !== deniedTask,
            }),
        }));
    }
    const app = await mountApp('/global-scripts', {
        plugins: deniedTask ? [{ id: 'script-rbac', version: '1.0.0', entry }] : [],
        fixtures: { 'PUT /server/globalScripts': '', ...fixtures },
    });
    const scriptRequests = (method: string) => app.requests.filter(r => r.method === method && r.path === '/api/server/globalScripts');
    return {
        expire: app.expire,
        reads: () => scriptRequests('GET'),
        writes: () => scriptRequests('PUT').map(r => JSON.parse(String(r.body))),
        validations: (prefix = '') => app.requests.filter(r => r.method === 'POST' && r.path === '/api' + prefix + '/javascript/_validate')
            .map(r => r.body ?? ''),
    };
}

async function loaded() {
    await waitFor(() => expect(editors()[0]?.value).toBe('return;'));
    return editors()[0];
}

async function selectTab(key: string) {
    const tab = await screen.findByRole('tab', { name: key });
    fireEvent.mouseDown(tab, { button: 0 });
    await press(tab);
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    return editors()[SCRIPT_KEYS.indexOf(key)];
}

async function click(name: string, root = document.body) {
    const button = (await within(root).findAllByRole('button', { name })).at(-1)!;
    await press(button);
}

function edit(editor: HTMLTextAreaElement, value: string) {
    expect(isInaccessible(editor)).toBe(false);
    expect(editor.closest(':disabled, [readonly], [inert]')).toBeNull();
    fireEvent.input(editor, { target: { value } });
}

for (const key of SCRIPT_KEYS) {
    test(`Global Scripts rejects an invalid ${key} body before save and preserves it for correction`, async () => {
        const { writes, validations } = await scripts({
            'POST /javascript/_validate': (request: EngineRequest) => ({
                error: request.postData() === 'function {' ? 'Error on line 1: invalid syntax.' : null,
            }),
        });
        const editor = await selectTab(key);
        edit(editor, 'function {');
        await click('Save Scripts');
        const error = await dialog('Error');
        expect(error.textContent).toContain(key);
        expect(writes()).toEqual([]);
        expect(validations()).toHaveLength(4);
        await click('Close', error);
        expect(editor.value).toBe('function {');
        expect(preventsClose()).toBe(true);
        edit(editor, 'return <message/>;');
        await click('Save Scripts');
        expect(writes()).toHaveLength(1);
        expect(writes()[0].map.entry[SCRIPT_KEYS.indexOf(key)].string).toEqual([key, 'return <message/>;']);
        expect(validations()).toHaveLength(8);
        expect(validations().slice(4)).toContain('return <message/>;');
        expect(preventsClose()).toBe(false);
    });
}

for (const action of ['leave', 'export']) {
    test(`Global Scripts ${action} validates every staged script before saving`, async () => {
        const picker = vi.fn(async () => { throw new DOMException('Cancelled', 'AbortError'); });
        vi.stubGlobal('showSaveFilePicker', picker);
        const { reads, writes, validations } = await scripts({
            'GET /server/globalScripts': DEFAULT_SCRIPTS_XML,
            'POST /javascript/_validate': { error: 'Error on line 1: invalid syntax.' },
        });
        edit(await loaded(), 'function {');
        if (action === 'leave') {
            await click('Dashboard');
            await click('Save Changes', await dialog('Unsaved Changes'));
        } else {
            await click('Export Scripts');
            await click('Save and Export', await dialog('Export Scripts'));
        }
        const error = await dialog('Error');
        for (const key of SCRIPT_KEYS) expect(error.textContent).toContain(key);
        await click('Close', error);
        expect(validations()).toHaveLength(4);
        expect(writes()).toEqual([]);
        expect(reads()).toHaveLength(1);
        expect(picker).not.toHaveBeenCalled();
        expect(location.pathname).toBe('/global-scripts');
        expect(editors()[0].value).toBe('function {');
        expect(preventsClose()).toBe(true);
    });
}

for (const endpoint of ['', '/extensions/websupport']) {
    test(`Global Scripts validates all bodies through ${endpoint || 'native'} Rhino without requiring the manual validation task`, async () => {
        const bodies = ['return <message/>;', '', '123', 'null'];
        const { writes, validations } = await scripts({
            'GET /webplugins': endpoint ? { __status: 404 } : [],
            'GET /extensions/websupport/webplugins': [],
            [`POST ${endpoint}/javascript/_validate`]: { error: null },
        }, 'doValidateCurrentGlobalScript');
        await loaded();
        expect(screen.queryByRole('button', { name: 'Validate Script' })).toBeNull();
        await chooseScripts(xmlScripts(Object.fromEntries(SCRIPT_KEYS.map((key, index) => [key, bodies[index]]))));
        await click('Import', await dialog('Import Scripts'));
        await click('Save Scripts');
        expect(writes()).toEqual([{ map: { entry: SCRIPT_KEYS.map((key, index) => ({ string: [key, bodies[index]] })) } }]);
        expect(validations(endpoint).sort()).toEqual([...bodies].sort());
    });
}

for (const failure of [
    { name: 'temporary failure', response: { __status: 503, body: 'Validator unavailable' } },
    { name: 'denied validation', response: { __status: 403, body: 'Validator denied' } },
    { name: 'missing result', response: {} },
    { name: 'malformed result', response: { error: false } },
]) {
    test(`Global Scripts blocks ${failure.name} and retries validation before saving`, async () => {
        let fail = true;
        const draft = '// retain this draft\nreturn;';
        const { writes, validations } = await scripts({
            'POST /javascript/_validate': (request: EngineRequest) =>
                fail && request.postData() === draft ? failure.response : { error: null },
        });
        const editor = await loaded();
        edit(editor, draft);
        await click('Save Scripts');
        const error = await dialog('Error');
        expect(error.textContent).toContain('Validation unavailable');
        expect(validations()).toHaveLength(4);
        expect(writes()).toEqual([]);
        await click('Close', error);
        expect(editor.value).toBe(draft);
        expect(preventsClose()).toBe(true);
        fail = false;
        await click('Save Scripts');
        expect(writes()).toHaveLength(1);
        expect(writes()[0].map.entry[0].string).toEqual(['Deploy', draft]);
        expect(validations()).toHaveLength(8);
        expect(preventsClose()).toBe(false);
    });
}

test('Global Scripts requires a validator when neither engine endpoint is installed', async () => {
    const { writes } = await scripts({
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 },
    });
    const warning = await dialog('Warning');
    expect(warning.textContent).toContain('Web Support plugin is not installed');
    await click('Close', warning);
    const editor = await loaded();
    edit(editor, 'return <message/>;');
    await click('Save Scripts');
    const error = await dialog('Error');
    expect(error.textContent).toContain('Web Support plugin is not installed');
    for (const key of SCRIPT_KEYS) expect(error.textContent).toContain(key);
    await click('Close', error);
    expect(writes()).toEqual([]);
    expect(editor.value).toBe('return <message/>;');
    expect(preventsClose()).toBe(true);
});

test('F04: a delayed load cannot replace user input before editors are ready', async () => {
    const pending = gate();
    await scripts({ 'GET /server/globalScripts': async () => { await pending.hold(); return DEFAULT_SCRIPTS_XML; } });
    await pending.started;
    expect((await screen.findByRole('status')).textContent).toContain('Loading global scripts');
    expect(editors()).toHaveLength(0);
    await act(async () => { pending.release(); });
    await loaded();
});

for (const values of [
    ['123', 'false', 'true', 'null'],
    ['001', '1e3', '-0', ''],
    [' 123\n', 'if (a < 2 && b > 1) return "<&>";', '// <![CDATA[not markup]]>\nreturn;', '\treturn;\n'],
]) {
    test(`Global Scripts preserves XML string bodies: ${JSON.stringify(values)}`, async () => {
        const supplied = Object.fromEntries(SCRIPT_KEYS.map((key, i) => [key, values[i]]));
        const accepts: (string | undefined)[] = [];
        const { writes } = await scripts({
            'GET /server/globalScripts': (request: EngineRequest) => {
                accepts.push(request.headers().accept);
                return xmlScripts(supplied);
            },
        });
        for (const key of SCRIPT_KEYS) expect((await selectTab(key)).value).toBe(supplied[key]);
        expect(accepts).toEqual(['application/xml']);
        const editor = editors()[3];
        edit(editor, 'temporary edit');
        edit(editor, values[3]);
        await click('Save Scripts');
        expect(writes()).toEqual([{ map: { entry: SCRIPT_KEYS.map(key => ({ string: [key, supplied[key]] })) } }]);
    });
}

for (const event of ['error', 'abort', 'throw']) {
    test(`Global Scripts file read ${event} releases the import lock without changing drafts`, async () => {
        await scripts();
        const editor = await loaded();
        edit(editor, '// preserve draft\nreturn;');
        const read = vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
            if (event === 'throw') throw new Error('Synthetic read failure');
            this.dispatchEvent(new ProgressEvent(event));
        });
        await chooseScripts(xmlScripts({ Deploy: '123' }));
        expect(read).toHaveBeenCalledTimes(1);
        if (event !== 'abort') await click('Close', await dialog('Error'));
        await waitFor(() => expect(content().inert).toBe(false));
        expect(editor.value).toBe('// preserve draft\nreturn;');
        expect(preventsClose()).toBe(true);
    });
}

test('Global Scripts cannot save a staged import through Export when the role cannot save', async () => {
    const { writes, reads } = await scripts({ 'GET /server/globalScripts': DEFAULT_SCRIPTS_XML }, 'doSaveGlobalScripts');
    await loaded();
    await chooseScripts(xmlScripts({ Deploy: '123' }));
    await click('Import', await dialog('Import Scripts'));
    expect(screen.queryByRole('button', { name: 'Save Scripts' })).toBeNull();
    await click('Export Scripts');
    const error = await dialog('Error');
    expect(error.textContent).toContain("don't have permission to save");
    await click('Close', error);
    expect(writes()).toEqual([]);
    expect(reads()).toHaveLength(1);
    expect(editors()[0].value).toBe('123');
    expect(preventsClose()).toBe(true);
});

for (const outcome of ['load', 'error']) {
    test(`Global Scripts ignores a local file ${outcome} after forced session expiry`, async () => {
        const { expire } = await scripts();
        await loaded();
        const complete = pendingRead();
        await chooseScripts(xmlScripts({ Deploy: '123' }));
        expect(content().inert).toBe(true);
        await expire();
        await complete(outcome);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.querySelector('.shell')).toBeNull();
    });
}

test('Global Scripts ignores an export file picker completed after forced session expiry', async () => {
    const picker = pendingPicker();
    const { expire, reads } = await scripts({ 'GET /server/globalScripts': DEFAULT_SCRIPTS_XML });
    await loaded();
    await click('Export Scripts');
    await picker.started;
    expect(content().inert).toBe(true);
    await expire();
    await picker.complete();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(reads()).toHaveLength(1);
    expect(document.querySelector('.shell')).toBeNull();
});

test('F04: failed or malformed loads keep editors unavailable until a successful retry', async () => {
    let reads = 0;
    const { writes } = await scripts({
        'GET /server/globalScripts': () => ++reads === 1
            ? { __status: 503, body: { message: 'scripts unavailable' } }
            : reads === 2 ? { unexpected: 'invalid map' } : DEFAULT_FIXTURES['GET /server/globalScripts'],
    });
    for (let attempt = 1; attempt <= 2; attempt++) {
        await click('Close', await dialog('Error'));
        expect(editors()).toHaveLength(0);
        expect(screen.queryByRole('button', { name: 'Save Scripts' })).toBeNull();
        expect(writes()).toHaveLength(0);
        await click('Retry');
    }
    edit(await loaded(), '// loaded and edited\nreturn;');
    await click('Save Scripts');
    expect(writes()).toHaveLength(1);
    expect(preventsClose()).toBe(false);
});

test('Global Scripts import stages Swing drafts and preserves later edits until an explicit save', async () => {
    const { reads, writes } = await scripts({ 'GET /server/globalScripts': DEFAULT_SCRIPTS_XML });
    await loaded();
    edit(await selectTab('Preprocessor'), '// keep this unsupplied draft\nreturn message;');
    await chooseScripts(xmlScripts({ Deploy: '', Shutdown: '// com.webreach.mirth\nreturn;' }));
    const confirm = await dialog('Import Scripts');
    expect(confirm.textContent).toContain('Save Scripts applies the changes to the server');
    await click('Import', confirm);
    expect(content().hasAttribute('inert')).toBe(false);
    expect((await selectTab('Deploy')).value).toBe('');
    expect((await selectTab('Undeploy')).value).toBe('// com.mirth.connect\nreturn;');
    expect((await selectTab('Preprocessor')).value).toBe('// keep this unsupplied draft\nreturn message;');
    expect(writes()).toHaveLength(0);
    expect(reads()).toHaveLength(1);
    expect(preventsClose()).toBe(true);
    edit(await selectTab('Deploy'), '// later edit\nreturn;');
    await click('Dashboard');
    await click('Cancel', await dialog('Unsaved Changes'));
    expect(editors()[0].value).toBe('// later edit\nreturn;');
    expect(writes()).toHaveLength(0);
    await click('Save Scripts');
    expect(writes()).toEqual([{ map: { entry: [
        { string: ['Deploy', '// later edit\nreturn;'] },
        { string: ['Undeploy', '// com.mirth.connect\nreturn;'] },
        { string: ['Preprocessor', '// keep this unsupplied draft\nreturn message;'] },
        { string: ['Postprocessor', 'return;'] },
    ] } }]);
    expect(reads()).toHaveLength(1);
    expect(preventsClose()).toBe(false);
});
