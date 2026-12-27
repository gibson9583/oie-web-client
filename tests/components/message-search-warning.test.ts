// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { cell, click, dialog, fill } from './message-actions.js';

const path = '/channels/c-started/messages';

test('unavailable database information still allows confirmed plain text searches', async () => {
    const queries: URLSearchParams[] = [];
    await mountApp('/messages/c-started', { fixtures: {
        'GET /server/about': { __status: 503, body: 'Unavailable' },
        [`GET ${path}/maxMessageId`]: { long: 1000 },
        [`GET ${path}`]: (req: EngineRequest) => {
            const params = new URL(req.url()).searchParams;
            queries.push(params);
            const offset = Number(params.get('offset'));
            return { list: { message: Array.from({ length: 21 - offset }, (_, i) => ({
                messageId: String(1000 - offset - i), channelId: 'c-started',
                connectorMessages: { entry: { int: 0, connectorMessage: { metaDataId: 0, connectorName: 'Source', status: 'RECEIVED' } } }
            })) } };
        },
    } });
    await cell('1000');
    expect(screen.getByRole('checkbox', { name: 'Regex' }).matches(':disabled')).toBe(true);
    fill(screen.getByPlaceholderText('Search message content…'), 'ADT');
    await click('Search');
    await click('Yes', await dialog('Select an Option'));
    expect(queries).toHaveLength(2);
    expect(queries[1].get('textSearch')).toBe('ADT');
    expect(queries[1].has('textSearchRegex')).toBe(false);
});
