// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { mountApp } from '../components/app.jsx';

function holdRead() {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    return { pending, release };
}

test('Channels retains a single display observer through refresh and releases it on departure', async () => {
    let reads = 0;
    const firstReturn = holdRead(), secondReturn = holdRead();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
        await mountApp('/channels', { fixtures: {
            'GET /channels': async () => {
                const read = ++reads;
                if (read === 3) await firstReturn.pending;
                if (read === 4) await secondReturn.pending;
                return { list: { channel: [
                    { '@version': '4.6.0', id: 'cached', revision: 1, name: 'Snapshot ' + read },
                ] } };
            },
        } });
        const { queryClient } = await import('../../web-administrator/client/react/queries.js');
        const { navigate, setOutlet } = await import('../../web-administrator/client/core/router.js');
        const cache = () => queryClient.getQueryCache().find({ queryKey: ['channels', 'listDisplay'] });
        const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        const row = (snapshot: number) => screen.getAllByText('Snapshot ' + snapshot);
        const depart = async () => {
            // Users keeps the read counter specific to the Channels view.
            act(() => navigate('/users'));
            await vi.waitFor(() => expect(cache()?.getObserversCount()).toBe(0));
        };
        const revisit = async (snapshot: number, expectedReads: number) => {
            act(() => navigate('/channels'));
            await vi.waitFor(() => {
                expect(reads).toBe(expectedReads);
                row(snapshot);
            });
            expect(cache()?.getObserversCount()).toBe(1);
            expect(screen.queryByText('Loading channels…')).toBeNull();
        };

        await vi.waitFor(() => row(1), { timeout: 4_000 });
        expect(cache()?.getObserversCount()).toBe(1);
        await advance(290_000);
        expect(reads).toBe(1);
        fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
        await vi.waitFor(() => row(2));
        expect(cache()?.getObserversCount()).toBe(1);
        await advance(11_000);
        expect(reads).toBe(2);

        await depart();
        await advance(240_000);
        expect(reads).toBe(2);
        await revisit(2, 3);
        await act(async () => { firstReturn.release(); });
        await vi.waitFor(() => row(3));

        await depart();
        await advance(120_000);
        expect(reads).toBe(3);
        await revisit(3, 4);

        // Start the final expiry timer with the live read still pending.
        act(() => setOutlet(null));
        expect(cache()?.getObserversCount()).toBe(0);
        await advance(299_999);
        expect(cache()?.state.data).toBeDefined();
        await advance(1);
        expect(cache()).toBeUndefined();
    } finally {
        firstReturn.release();
        secondReturn.release();
        vi.useRealTimers();
    }
});
