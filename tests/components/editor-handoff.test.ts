// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { handoff } from '../../e2e/editor-handoff-fixture.js';
import { mountApp } from './app.jsx';
import { change, click, dirty, visibleField } from './channel-controls.js';

for (const [kind, back] of [['channels', false], ['alerts', false], ['alerts', true]] as const) {
    test(`F10: ${kind} retains dirty protection after classic to wizard${back ? ' to classic' : ''}`, async () => {
        await mountApp('/' + kind + '/handoff/edit', { fixtures: handoff });
        const name = await visibleField('.view-body input[type="text"]');
        change(name, 'Unsaved handoff');
        fireEvent.blur(name);
        await click('Open in Wizard');
        await screen.findByRole('button', { name: 'Classic editor' });
        expect(location.pathname).toBe('/' + kind + '/handoff/guided');
        expect((await visibleField('.view-body input')).value).toBe('Unsaved handoff');
        if (back) {
            await click('Classic editor');
            await screen.findByRole('button', { name: 'Open in Wizard' });
            expect(location.pathname).toBe('/alerts/handoff/edit');
        }
        expect(dirty()).toBe(true);
        await click('Dashboard');
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toMatch(/unsaved|save|Save/);
        await click('Cancel', dialog);
        await waitFor(() => expect(location.pathname).toBe('/' + kind + '/handoff/' + (back ? 'edit' : 'guided')));
    });
}
