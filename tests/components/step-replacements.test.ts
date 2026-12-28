// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { click, dialog, fill } from './channel-import.js';
import { editor } from './connector-panel.js';
import { press, tab, visibleField } from './editor-controls.js';
import type { EngineRequest } from '../engine.js';

const PAIR = 'org.apache.commons.lang3.tuple.ImmutablePair';
const pair = (left: string, right: string) => ({ left: { '@class': 'string', $: left }, right: { '@class': 'string', $: right } });

test.each(['messagebuilder.MessageBuilderStep', 'mapper.MapperStep'])('%s singleton replacements survive a failed save and preview after retry', async type => {
    const id = 'replacement-retry';
    const className = `com.mirth.connect.plugins.${type}`;
    let channel = makeChannel(id);
    const singleton = { [PAIR]: pair('"^s3://"', '"/SharedData/"') };
    channel.sourceConnector.transformer.elements = { [className]: {
        '@version': '4.6.0', name: 'Singleton', sequenceNumber: 0, enabled: true,
        ...(type.startsWith('mapper') ? { variable: 'folder', scope: 'CHANNEL' } : { messageSegment: "tmp['folder']" }),
        mapping: "'s3://sample'", defaultValue: '', replacements: singleton
    } };
    const attempts: any[] = [];
    await editor(channel, 'transformer/0', {
        [`GET /channels/${id}`]: () => ({ channel }),
        [`PUT /channels/${id}`]: (request: EngineRequest) => {
            attempts.push(request.postDataJSON().channel);
            if (attempts.length === 1) return { __status: 500, body: { message: 'Save failed' } };
            channel = request.postDataJSON().channel;
            return true;
        }
    });
    const group = () => within(screen.getByRole('group', { name: 'String Replacement' }));
    await screen.findByRole('group', { name: 'String Replacement' });
    expect(group().getByRole<HTMLInputElement>('textbox', { name: 'Regular Expression 1' }).value).toBe('"^s3://"');
    expect(group().queryByRole('textbox', { name: 'Regular Expression 2' })).toBeNull();
    const enabled = within(await visibleField('tr[data-path]')).getByRole<HTMLInputElement>('checkbox');
    expect(enabled.checked).toBe(true);
    await press(enabled);
    await click('Save Channel');
    expect(attempts).toHaveLength(1);
    const error = await dialog('Error');
    expect(error.textContent).toContain('Save failed');
    await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
    await click('Save Channel');
    expect(attempts).toHaveLength(2);
    for (const sent of attempts) expect(sent.sourceConnector.transformer.elements[className][0].replacements).toEqual(singleton);
    fill(group().getByRole('textbox', { name: 'Replace With 1' }), '"/changed/"');
    await tab('Generated Script');
    const preview = screen.getByRole('tabpanel', { name: 'Generated Script' });
    await waitFor(() => expect(preview.querySelector<HTMLTextAreaElement>('textarea.ce-area')!.value)
        .toContain('new Array(new Array("^s3://", "/changed/"))'));
    await tab('Step');
    await click('Save Channel');
    expect(attempts).toHaveLength(3);
    expect(attempts[2].sourceConnector.transformer.elements[className][0].replacements).toEqual({ [PAIR]: [pair('"^s3://"', '"/changed/"')] });
});
