// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, screen } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog, fill } from './message-actions.js';
import { selectAnyConnector } from './message-connector-links.js';
import { message } from '../../e2e/message-bulk-fixtures.js';

for (const action of ['Remove Results', 'Reprocess Results']) {
    for (const [boundary, expires] of [['count', false], ['count', true], ['operation', true]] as const) {
        test(`${action} ${boundary} continuation ${expires ? 'stops after expiry' : 'finishes normally'}`, async () => {
            const pending = gate();
            let writes = 0, searches = 0;
            const scopes: string[][] = [];
            const operation = async (req: EngineRequest) => {
                scopes.push(new URL(req.url()).searchParams.getAll('includedMetaDataId'));
                writes++;
                if (boundary === 'operation') await pending.hold();
                return '';
            };
            const { expire } = await mountApp('/messages/c-started?metaDataId=0', { fixtures: {
                'GET /channels/c-started/messages': () => {
                    searches++;
                    return { list: { message: Array.from({ length: 21 }, (_, i) => message(100 + i)) } };
                },
                'GET /channels/c-started/messages/count': async (req: EngineRequest) => {
                    scopes.push(new URL(req.url()).searchParams.getAll('includedMetaDataId'));
                    if (boundary === 'count') await pending.hold();
                    return { long: 21 };
                },
                'DELETE /channels/c-started/messages': operation,
                'POST /channels/c-started/messages/_reprocess': operation,
            } });
            async function confirmAction() {
                const remove = action === 'Remove Results';
                if (remove) await click('Remove', await dialog(action));
                else await click('OK', await dialog('Reprocessing Options'));
                const confirm = await dialog(action);
                fill(confirm.querySelector('input')!, remove ? 'REMOVEALL' : 'REPROCESSALL');
                await click('OK', confirm);
            }
            try {
                await cell('100');
                selectAnyConnector();
                await click(action);
                if (boundary === 'operation') await confirmAction();
                await pending.started;
                if (expires) await expire();
                await act(async () => pending.release());
                if (expires) {
                    expect(writes).toBe(boundary === 'operation' ? 1 : 0);
                    expect(searches).toBe(1);
                    expect(document.querySelector('.toast-msg')).toBeNull();
                } else {
                    await confirmAction();
                    expect(writes).toBe(1);
                    expect(searches).toBe(2);
                }
                expect(screen.queryByRole('dialog')).toBeNull();
                expect(scopes).toEqual(writes ? [['0'], ['0']] : [['0']]);
            } finally { pending.release(); }
        });
    }
}
