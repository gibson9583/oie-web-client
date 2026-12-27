// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { isInaccessible, screen, within } from '@testing-library/react';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { click } from './channel-import.js';
import { connector, editor } from './connector-panel.js';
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
