// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { fixtureDestinations } from '../../e2e/connector-fixtures.js';
import { click, fill, visible } from './channel-import.js';
import { choose, combo, field, openPanel, radio, select } from './connector-panel.js';

// A single fill hides both a stale controlled value and a replaced input.
function typeText(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
    input.focus();
    for (const char of text) {
        fireEvent.input(input, { target: { value: input.value + char } });
        expect(document.activeElement).toBe(input);
    }
    expect(input.value).toBe(text);
}

test.each([['HTTP Listener', 'BASIC'], ['Web Service Listener', 'DIGEST']])(
    '%s keeps the full credentials variable while typing and saving', async (name, mode) => {
        const { save } = await openPanel(name);
        await select(screen.getByText('Authentication Type').parentElement!.querySelector('select')!, mode);
        fireEvent.click(screen.getByRole('radio', { name: 'Variable' }));
        typeText(screen.getByText('Credentials Variable:').nextElementSibling!.querySelector('input')!, 'users');
        const plugins = (await save()).sourceConnector.properties.pluginProperties;
        expect(Object.values(plugins)).toContainEqual(expect.objectContaining({ authType: mode, credentialsVariable: 'users' }));
    });

test.each(['File Reader', 'File Writer'])('%s keeps focus across FTP command lines', async name => {
    const { save } = await openPanel(name);
    await select(combo('scheme'), 'FTP');
    typeText(screen.getByPlaceholderText<HTMLTextAreaElement>(/One FTP command/), 'NOOP\nTYPE I');
    const channel = await save();
    const connector = name === 'File Reader' ? channel.sourceConnector : fixtureDestinations(channel)[0];
    expect(connector.properties.schemeProperties.initialCommands.string).toEqual(['NOOP', 'TYPE I']);
});

test('HTTP Sender: Charset Encoding stays settable for application/x-www-form-urlencoded', async () => {
    await openPanel('HTTP Sender');
    // Default method is POST; switching the content type to form-urlencoded must
    // NOT disable the charset (the engine uses it for the form entity).
    fill(field('contentType'), 'application/x-www-form-urlencoded');
    expect(field('charset').matches(':disabled')).toBe(false);
});

test('File Reader: S3 "Use Temporary Credentials" is disabled when Anonymous', async () => {
    await openPanel('File Reader');
    await select(combo('scheme'), 'S3');
    await choose('anonymous', 'Yes');
    expect(within(field('schemeProperties.useTemporaryCredentials')).getAllByRole('radio')[0].matches(':disabled')).toBe(true);
});

test('Database Reader: post-process options relabel under Aggregate Results', async () => {
    await openPanel('Database Reader');
    await visible('After each message');
    await choose('aggregateResults', 'Yes');
    await visible('For each row');
    expect(screen.queryByText('After each message')).toBeNull();
});

test('Database Reader: the fallback editor retains post-process SQL across mode changes', async () => {
    const { save } = await openPanel('Database Reader', { updateMode: '1' });
    const update = field('update').querySelector('textarea')!;
    expect(update.readOnly).toBe(true);
    await choose('updateMode', 'Once after all messages');
    expect(update.readOnly).toBe(false);
    const statement = 'UPDATE jobs SET done = 1';
    typeText(update, statement);
    await choose('updateMode', 'Never');
    expect(update.readOnly).toBe(true);
    expect(update.value).toBe(statement);
    await choose('updateMode', 'After each message');
    expect(update.readOnly).toBe(false);
    expect((await save()).sourceConnector.properties).toMatchObject({ update: statement, updateMode: 3 });
});

test('Document Writer: "Test Write" is disabled when Output is Attachment', async () => {
    await openPanel('Document Writer');
    expect(screen.getByRole('button', { name: 'Test Write' }).matches(':disabled')).toBe(false);
    await choose('output', 'Attachment');
    expect(screen.getByRole('button', { name: 'Test Write' }).matches(':disabled')).toBe(true);
});

test('TCP Sender: Test Connection / Ports in Use grey by mode + local binding', async () => {
    await openPanel('TCP Sender');
    // Default is Client mode with no override: Test Connection on, Ports in Use off.
    expect(screen.getByRole('button', { name: 'Test Connection' }).matches(':disabled')).toBe(false);
    expect(screen.getByRole('button', { name: 'Ports in Use' }).matches(':disabled')).toBe(true);
    // Server mode: Test Connection off (no remote to test), Ports in Use on (local bind).
    await choose('serverMode', 'Server');
    expect(screen.getByRole('button', { name: 'Test Connection' }).matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Ports in Use' }).matches(':disabled')).toBe(false);
});

test('TCP Listener: a saved Client-mode listener (wire-string boolean) keeps its remote fields editable', async () => {
    await openPanel('TCP Listener', { serverMode: 'false' });
    expect(radio('serverMode', 'Client').checked).toBe(true);
    expect(field('remoteAddress').matches(':disabled')).toBe(false);
    expect(field('remotePort').matches(':disabled')).toBe(false);
    expect(field('maxConnections').matches(':disabled')).toBe(true);
});

test('Polling connector: Advanced Settings reveals the Active Days / Active Time editor', async () => {
    await openPanel('File Reader');
    await click('Advanced Settings');
    await visible('Active Days');
    await visible('Active Time');
});
