import api, { type DashboardStatus } from '@oie/web-api';
import { checkbox, h, modal, toast } from '@oie/web-ui';
import { describeTargets } from './action-targets.js';

export function openClearStatisticsDialog(channels: DashboardStatus[], refresh: () => void) {
    if (!channels.length) return;

    // Swing snapshots the selected channel rows and their connector rows together.
    // The engine stores the channel total (null) separately from source and destinations.
    const targets = Object.fromEntries(channels.map(channel => {
        const children = api.asList<DashboardStatus>(channel.childStatuses, 'dashboardStatus');
        return [channel.channelId, [null, ...children.map(child => child.metaDataId!)]];
    }));
    const counters = ['Received', 'Filtered', 'Sent', 'Errored'].map(label => checkbox(label));
    modal({
        title: 'Clear Statistics',
        body: h('div',
            h('div.mb-[13px]', { style: { overflowWrap: 'anywhere' } },
                `Clear the selected statistics for ${describeTargets('channel', channels)}? This cannot be undone.`),
            h('div', { class: 'flex flex-col gap-1.5' }, ...counters.map(counter => counter.el)),
            h('button.btn.mt-2', { type: 'button', onClick: () => {
                for (const { input } of counters) input.checked = !input.checked;
            } }, 'Invert Selection'),
            h('div.hint.mt-[13px]', 'Queued statistics cannot be cleared.')),
        buttons: [
            { label: 'Cancel' },
            { label: 'Clear', primary: true, onClick: async () => {
                const flags = counters.map(({ input }) => input.checked);
                if (!flags.some(Boolean)) {
                    toast('Select at least one statistic to clear', 'warn');
                    return false;
                }
                try {
                    await api.statistics.clear(targets, ...flags);
                    toast('Statistics cleared');
                } catch (error) {
                    toast(`Clear statistics failed: ${error instanceof Error ? error.message : error}`, 'error');
                    return false;
                } finally {
                    refresh();
                }
            } }
        ]
    });
}
