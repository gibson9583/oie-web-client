// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { mountApp } from '../components/app.jsx';

// The Node tests check the exact 300s boundary with a controlled clock.
// This check would fail if the view stopped retaining the cache on mount.
test('Channels retains a single display observer through refresh and releases it on departure', async () => {
    let reads = 0;
    await mountApp('/channels', { fixtures: {
        'GET /channels': () => ({ list: { channel: [
            { '@version': '4.6.0', id: 'cached', revision: 1, name: 'Snapshot ' + ++reads },
        ] } }),
    } });
    const { queryClient } = await import('../../web-administrator/client/react/queries.js');
    const { setOutlet } = await import('../../web-administrator/client/core/router.js');
    const retained = () => queryClient.getQueryCache().find({ queryKey: ['channels', 'listDisplay'] })?.getObserversCount();
    await screen.findAllByText('Snapshot 1');
    expect(retained()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findAllByText('Snapshot 2');
    expect(retained()).toBe(1);
    expect(reads).toBe(2);
    act(() => setOutlet(null));
    await waitFor(() => expect(retained()).toBe(0));
});
