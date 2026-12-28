// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, waitFor } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { combo, connector, editor, openPanel, select, showPanel } from './connector-panel.js';
import { tab } from './editor-controls.js';

async function openReader(encoding: string, charsets: () => unknown) {
    const channel = makeChannel('encodings', {
        source: connector('File Reader', { charsetEncoding: encoding }),
        destination: connector('TCP Sender', { charsetEncoding: 'DEFAULT_ENCODING' }),
    });
    const app = await editor(channel, 'edit', { 'GET /server/charsets': charsets });
    await tab('Source');
    return app;
}

const encoding = () => combo('charsetEncoding');
const options = (field: HTMLSelectElement) => Array.from(field.options, option => option.textContent);

test('server encodings are shared across panels while saved aliases stay local', async () => {
    let reads = 0;
    const { save } = await openReader('Cp437', () => {
        reads++;
        return { list: { string: ['IBM437', 'UTF-8', 'windows-1252'] } };
    });
    await waitFor(() => expect(options(encoding())).toEqual(['Default', 'IBM437', 'UTF-8', 'windows-1252', 'Cp437']));
    expect(encoding().value).toBe('Cp437');
    await select(encoding(), 'IBM437');
    await showPanel('TCP Sender');
    expect(options(encoding())).toEqual(['Default', 'IBM437', 'UTF-8', 'windows-1252']);
    expect(encoding().value).toBe('DEFAULT_ENCODING');
    expect(reads).toBe(1);
    expect((await save()).sourceConnector.properties.charsetEncoding).toBe('IBM437');
});

test('a late charset response preserves edits made during loading', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await openReader('IBM437', async () => {
        await gate;
        return { list: ['IBM437', 'UTF-8', 'windows-1252'] };
    });
    expect(encoding().value).toBe('IBM437');
    await select(encoding(), 'UTF-8');
    await act(async () => release());
    expect(options(encoding())).toEqual(['Default', 'IBM437', 'UTF-8', 'windows-1252']);
    expect(encoding().value).toBe('UTF-8');
});

test('HTTP Sender recognizes mixed-case None when the charset request fails', async () => {
    const { requests } = await openPanel('HTTP Sender', { charset: 'None' }, { 'GET /server/charsets': { __status: 500 } });
    expect(requests.some(r => r.path === '/api/server/charsets')).toBe(true);
    expect(options(combo('charset'))).toEqual(['Default', 'None', 'UTF-8', 'ISO-8859-1', 'US-ASCII', 'UTF-16']);
    expect(combo('charset').value).toBe('NONE');
});
