// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen } from '@testing-library/react';
import { CHANNEL_ID, FULL_CHANNEL } from '../../e2e/channel-roundtrip-fixture.js';
import type { EngineRequest } from '../engine.js';
import { mountApp } from './app.jsx';
import { change, click, shown, visibleField } from './channel-controls.js';

test('a channel with no stored last-modified still attempts a guarded save', async () => {
    const { exportData, ...channel } = FULL_CHANNEL;
    const puts: EngineRequest[] = [];
    await mountApp(`/channels/${CHANNEL_ID}/edit`, { fixtures: {
        [`GET /channels/${CHANNEL_ID}`]: { channel },
        [`PUT /channels/${CHANNEL_ID}`]: (req: EngineRequest) => { puts.push(req); return true; },
    } });
    const name = await visibleField('.panel input[type=text]');
    expect(name.value).toBe('RT Channel');
    change(name, 'RT Channel EDITED');
    await click('Save Changes');
    await shown('Saved RT Channel EDITED');
    expect(puts).toHaveLength(1);
    expect(new URL(puts[0].url()).searchParams.get('override')).toBe('false');
    expect(screen.queryByText(/This channel has been modified/)).toBeNull();
    expect(puts[0].postDataJSON().channel.exportData.metadata.lastModified.time).toBeGreaterThan(0);
});
