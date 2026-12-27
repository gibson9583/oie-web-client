// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { cell } from './message-actions.js';
import { CID, FIXTURES } from '../../e2e/message-actions-fixtures.js';

test('an RBAC controller hides a plugin message action by its task', async () => {
    const { platform } = await mountApp(`/messages/${CID}`, { fixtures: FIXTURES });
    const row = await cell('12345');
    platform.setAuthorizationController({ checkTask: (g, t) => !(g === 'message' && t === 'doDemoAction') });
    platform.registerMessageAction({ id: 'gated', label: 'Gated Action', icon: 'puzzle', task: 'doDemoAction', onInvoke: () => {} });
    expect(platform.messageActions().some(a => a.id === 'gated')).toBe(true);
    fireEvent.click(row);
    await screen.findByRole('button', { name: 'Reprocess Message' });
    expect(screen.queryByRole('button', { name: 'Gated Action' })).toBeNull();

    fireEvent.contextMenu(await cell('12345'));
    const menu = within(await screen.findByRole('menu'));
    await menu.findByRole('menuitem', { name: 'Reprocess Message' });
    expect(menu.queryByRole('menuitem', { name: 'Gated Action' })).toBeNull();
});
