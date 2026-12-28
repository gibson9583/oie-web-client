// @vitest-environment jsdom
import { onTestFinished, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { Platform } from '@oie/web-shell';
import { mountApp } from './app.jsx';
import { action, button, bundled, choose, dialog, fill, gate, show, visible } from './admin-actions.js';

const mutationTasks = ['doSave', 'doStart', 'doStop'].map(task => 'settings_Data Pruner/' + task);
const prunerStatus = (running: boolean) => ({ map: { entry: [{ string: ['isRunning', String(running)] }] } });
const size = () => screen.getByText('Block Size').closest('.field')!.querySelector('input')!;

async function pruner(denied: string[] = [], status: unknown = prunerStatus(false), reload?: () => Promise<unknown>) {
    const id = 'test-permissions';
    const entry = `/plugins/${id}/entry.js`;
    vi.doMock(entry, () => ({ register(p: Platform) {
        p.setAuthorizationController({ checkTask: (group, task) => !denied.includes(group + '/' + task) });
    } }));
    const requests: string[] = [];
    const { platform } = await mountApp('/settings?tab=datapruner', { plugins: [...bundled, { id, entry }], fixtures: {
        'GET /extensions/Data%20Pruner/properties': () => {
            const refresh = requests.includes('read');
            requests.push('read');
            if (refresh && reload) return reload();
            return { properties: { property: [
                { '@name': 'pruningBlockSize', $: '1000' }, { '@name': 'maxEventAge', $: '30' }
            ] } };
        },
        'PUT /extensions/Data%20Pruner/properties': () => { requests.push('save'); return ''; },
        'GET /extensions/datapruner/status': () => typeof status === 'function' ? status() : status,
        'POST /extensions/datapruner/_start': () => { requests.push('start'); return ''; },
        'POST /extensions/datapruner/_stop': () => { requests.push('stop'); return ''; },
    } });
    const update = (next: string[], notify = true) => {
        denied = next;
        if (notify) act(() => { platform.store.setState('webPlugins', [...(platform.store.getState('webPlugins') || [])]); });
    };
    await waitFor(() => expect(size().value).toBe('1000'));
    expect((await button('Refresh')).disabled).toBe(false);
    return { requests, update };
}

test('view-only Data Pruner offers Refresh, read-only fields and no forbidden mutations or Events', async () => {
    const { requests } = await pruner([...mutationTasks, 'view/doShowEvents']);
    for (const name of ['Save', 'Prune Now', 'Stop Pruner', 'View Events']) {
        expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(size().matches(':disabled')).toBe(true);
    await action('Refresh');
    await waitFor(() => expect(requests).toEqual(['read', 'read']));
});

test('Data Pruner rechecks stale Save and confirmation permissions before sending requests', async () => {
    const { requests, update } = await pruner();
    fill(size(), '2500');
    update(['settings_Data Pruner/doSave'], false);
    await action('Save');
    expect(requests).toEqual(['read']);
    await action('Prune Now');
    visible(await dialog('Prune Now'));
    update(mutationTasks, false);
    await choose('Prune Now', 'Start');
    expect(screen.queryByRole('dialog', { name: 'Prune Now' })).toBeNull();
    expect(requests).toEqual(['read']);
});

for (const status of [{}, { __status: 503 }]) {
    test(`Data Pruner refuses Start and Stop with ${'__status' in status ? 'failed' : 'unknown'} status`, async () => {
        const { requests } = await pruner([], status);
        for (const name of ['Prune Now', 'Stop Pruner']) {
            const control = await button(name);
            expect(control.disabled).toBe(true);
            fireEvent.click(control);
        }
        expect(requests).toEqual(['read']);
    });
}

test('Data Pruner settles a revoked pending properties read and can refresh after recovery', async () => {
    const pending = gate();
    onTestFinished(pending.release);
    const reload = vi.fn(async () => {
        await pending.promise;
        return { properties: { property: [{ '@name': 'pruningBlockSize', $: '9999' }] } };
    });
    const { update } = await pruner([], prunerStatus(false), reload);
    await action('Refresh');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    update(['settings_Data Pruner/doRefresh']);
    await pending.finish();
    await show('You do not have permission to view Data Pruner settings.');
    expect(document.querySelector('.loading-block')).toBeNull();
    expect((await button('Prune Now')).disabled).toBe(true);
    expect((await button('Save')).disabled).toBe(true);
    update([]);
    await action('Refresh');
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect((await button('Prune Now')).disabled).toBe(false);
    expect(size().value).toBe('9999');
});

test('Data Pruner settles a revoked pending status read and can refresh after recovery', async () => {
    const pending = gate();
    onTestFinished(pending.release);
    let reads = 0;
    const { update } = await pruner([], async () => {
        if (reads++ > 0) await pending.promise;
        return prunerStatus(false);
    });
    expect(reads).toBe(1);
    await action('Refresh');
    await waitFor(() => expect(reads).toBe(2));
    update(['settings_Data Pruner/doRefresh']);
    await pending.finish();
    await show('You do not have permission to view Data Pruner status.');
    expect(document.querySelector('.loading-block')).toBeNull();
    expect((await button('Prune Now')).disabled).toBe(true);
    update([]);
    await action('Refresh');
    await waitFor(() => expect(reads).toBe(3));
    expect((await button('Prune Now')).disabled).toBe(false);
    expect(size().value).toBe('1000');
});
