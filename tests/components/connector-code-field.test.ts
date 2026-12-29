// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import { fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { click } from './channel-import.js';
import { connector, editor, field, openPanel } from './connector-panel.js';
import { press, tab, visibleField } from './editor-controls.js';
import { mountApp } from './app.jsx';

test('generic code views insert their supplied variables literally regardless of language', async () => {
    await mountApp('/channels');
    await screen.findAllByRole('button', { name: 'New Channel' });
    const { createCodeEditor } = await import('../../web-administrator/client/core/codeeditor.js');
    const { DESTINATION_MAPPINGS } = await import('../../web-administrator/client/core/mappings.js');
    for (const language of ['default', 'javascript', 'js', 'rhino', 'custom']) {
        const variables: [string, string][] = language === 'custom' ? [['Channel ID', '${channelId}'], ['Count', '${COUNT}']] : DESTINATION_MAPPINGS;
        const editor = createCodeEditor({
            language: language === 'default' ? undefined : language === 'custom' ? 'javascript' : language,
            maximizable: true,
            popoutVars: variables,
        });
        document.body.appendChild(editor.el);
        try {
            const expected = variables.find(([label]) => label === 'Channel ID')![1];
            await press(editor.el.querySelector<HTMLElement>('.ce-pop-btn')!);
            const overlay = await visibleField<HTMLElement>('.ce-popout-overlay');
            const channelId = within(overlay).getByText('Channel ID', { selector: '.ce-popout-var' });
            expect(channelId.title).toBe(expected);
            expect(within(overlay).getAllByText('Count', { selector: '.ce-popout-var' })).toHaveLength(1);
            await press(channelId);
            expect(overlay.querySelector('textarea')!.value).toBe(expected);
            await click('Back', overlay);
        } finally {
            editor.dispose();
            editor.el.remove();
        }
    }
});

for (const surface of ['classic', 'guided']) {
    for (const [action, expected] of [
        ['pass through', '    initial'],
        ['type', 'updated${channelId}'],
        ['select', '${channelId}'],
        ['indent', '    \n    ${channelId}initial'],
    ]) {
        test(`${surface} File Writer maps to the chosen field after ${action} in expanded Template`, async () => {
            const props = { host: '/out', outputPattern: 'out.txt', template: '    initial' };
            const { writes } = surface === 'classic' ? await openPanel('File Writer', props)
                : await editor(makeChannel('expanded', { destination: connector('File Writer', props) }), 'guided');
            if (surface === 'guided') await press(await screen.findByText('Destinations', { selector: '.wiz-step *' }));
            const area = await visibleField<HTMLTextAreaElement>('[data-fkey="template"] textarea.ce-area');
            const filename = field('outputPattern');
            const expand = field('template').querySelector<HTMLButtonElement>('.ce-pop-btn')!;
            // jsdom has no layout. Both fields must pass the visibility check.
            for (const el of [filename, area]) {
                Object.defineProperty(el, 'getClientRects', { value: () => [new DOMRect(0, 0, 100, 20)] });
            }
            act(() => filename.focus());
            fireEvent.keyDown(filename, { key: 'Home' });
            filename.setSelectionRange(0, 0);
            fireEvent.keyDown(filename, { key: 'Tab' });
            act(() => area.focus());
            fireEvent.keyDown(area, { key: 'm', ctrlKey: true });
            expect(fireEvent.keyDown(area, { key: 'Tab' })).toBe(true);
            act(() => expand.focus());
            await press(expand);
            expect(document.activeElement).toBe(area);

            if (action === 'type') {
                fireEvent.input(area, { target: { value: 'updated' } });
                await click('Back', screen.getByRole('dialog', { name: 'Template' }));
            } else {
                if (action === 'select') {
                    fireEvent.keyDown(area, { key: 'a', ctrlKey: true });
                    area.select();
                } else if (action === 'indent') {
                    area.setSelectionRange(4, 4);
                    fireEvent.keyDown(area, { key: 'Enter' }); // onChange without a DOM input event
                }
                fireEvent.keyDown(area, { key: 'Escape' });
            }
            expect(document.activeElement).toBe(expand);
            const mappings = screen.getByRole('group', { name: 'Destination mappings' });
            const channelId = within(mappings).getByRole('button', { name: 'Channel ID' });
            act(() => channelId.focus());
            expect(fireEvent.keyDown(channelId, { key: 'Enter' })).toBe(true);
            await press(channelId); // jsdom does not activate buttons on Enter
            await press((await screen.findAllByRole('button', { name: 'Save Changes' }))[0]);
            expect(writes).toHaveLength(1);
            expect(fixtureDestinations(writes[0].postDataJSON().channel)[0].properties).toMatchObject({
                outputPattern: action === 'pass through' ? '${channelId}out.txt' : 'out.txt', template: expected,
            });
        });
    }
}

for (const name of ['JavaScript Reader', 'Database Reader', 'HTTP Listener']) {
    test(`${name} textarea: source code views do not offer destination-only mappings`, async () => {
        const id = 'source-mapping-context';
        const source = connector(name, name === 'Database Reader' ? { useScript: true, updateMode: 3, select: 'return [];', update: 'return;' } : {});
        if (name === 'HTTP Listener') source.properties.pluginProperties = {
            'com.mirth.connect.plugins.httpauth.javascript.JavaScriptHttpAuthProperties': {
                '@version': '4.6.0', authType: 'JAVASCRIPT', script: 'return AUTHORIZED;',
            },
        };
        await editor(makeChannel(id, { source }));
        await tab('Source');
        const editors = document.querySelectorAll('.ce');
        expect(editors).toHaveLength(name === 'Database Reader' ? 2 : 1);
        for (const host of editors) {
            expect(isInaccessible(host.querySelector('textarea.ce-area')!)).toBe(false);
            await press(host.querySelector<HTMLElement>('.ce-pop-btn')!);
            const overlay = await visibleField<HTMLElement>('.ce-popout-overlay');
            expect(overlay.querySelector('.ce-popout-vars')).toBeNull();
            await click('Back', overlay);
        }
    });
}
