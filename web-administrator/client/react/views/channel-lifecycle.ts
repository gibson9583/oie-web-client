import { h, modal, toast } from '@oie/web-ui';
import api from '@oie/web-api';
import { captureEngineSession } from '../../core/engine-fetch.js';
import { acknowledgedEnabledWrites, hasLocalChannelDisable, pendingChannelOperation, runChannelOperation, withDeployBlockedChannels } from '../channel-persistence.js';

export type LifecycleAction = 'deploy' | 'start' | 'stop' | 'pause' | 'halt' | 'undeploy';

function shouldInclude(action: LifecycleAction, status: any): boolean {
    if (!status) return false;
    const state = String(status.state || '').toUpperCase();
    if (action === 'start') return state !== 'STARTED';
    if (action === 'stop') return state !== 'STOPPED';
    if (action === 'pause') return state !== 'PAUSED' && state !== 'STOPPED';
    return true;
}

export function expandLifecycleIds(action: Exclude<LifecycleAction, 'deploy'>, selectedIds: string[], statuses: any[], dependencies: any[]) {
    const selected = new Set(selectedIds.map(String));
    const expanded = new Set(selected);
    if (action === 'halt') return { ids: [...expanded], additional: [] as string[] };

    const statusById = new Map(statuses.map(status => [String(status.channelId), status]));
    const nextById = new Map<string, string[]>();
    for (const dependency of dependencies) {
        const dependent = String(dependency.dependentId);
        const prerequisite = String(dependency.dependencyId);
        const from = action === 'start' ? dependent : prerequisite;
        const to = action === 'start' ? prerequisite : dependent;
        const next = nextById.get(from) || [];
        next.push(to);
        nextById.set(from, next);
    }

    const visit = (id: string) => {
        for (const relatedId of nextById.get(id) || []) {
            if (expanded.has(relatedId) || !shouldInclude(action, statusById.get(relatedId))) continue;
            expanded.add(relatedId);
            visit(relatedId);
        }
    };
    for (const id of selected) visit(id);
    return { ids: [...expanded], additional: [...expanded].filter(id => !selected.has(id)) };
}

function expandDeployIds(selectedIds: string[], statuses: any[], dependencies: any[], isEnabled: (id: string) => boolean) {
    const selected = new Set(selectedIds.map(String));
    const expanded = new Set(selected);
    const deployed = new Set(statuses.map(status => String(status.channelId)));
    const prerequisites = new Map<string, string[]>();
    const dependents = new Map<string, string[]>();
    for (const dependency of dependencies) {
        const dependent = String(dependency.dependentId);
        const prerequisite = String(dependency.dependencyId);
        prerequisites.set(dependent, [...(prerequisites.get(dependent) || []), prerequisite]);
        dependents.set(prerequisite, [...(dependents.get(prerequisite) || []), dependent]);
    }
    const visit = (id: string) => {
        for (const dependent of dependents.get(id) || []) {
            if (!expanded.has(dependent) && isEnabled(dependent) && deployed.has(dependent)) {
                expanded.add(dependent);
                visit(dependent);
            }
        }
        for (const prerequisite of prerequisites.get(id) || []) {
            if (!expanded.has(prerequisite) && isEnabled(prerequisite)) {
                expanded.add(prerequisite);
                visit(prerequisite);
            }
        }
    };
    for (const id of selected) visit(id);
    return { ids: [...expanded], additional: [...expanded].filter(id => !selected.has(id)) };
}

function promptForRelated(action: LifecycleAction, ids: string[], statuses: any[], channels: any[]): Promise<'include' | 'selected' | null> {
    const names = new Map(channels.map(channel => [String(channel.id), channel.name || channel.id]));
    for (const status of statuses) names.set(String(status.channelId), status.name || status.channelId);
    return new Promise(resolve => modal({
        title: 'Channel dependencies',
        body: h('div',
            h('div.mb-2', `There ${ids.length === 1 ? 'is' : 'are'} ${ids.length} additional channel${ids.length === 1 ? '' : 's'} in the dependency chain:`),
            h('ul.pl-5', ids.map(id => h('li', names.get(id) || id)))),
        onClose: () => resolve(null),
        buttons: [
            { label: 'Cancel', onClick: () => resolve(null) },
            { label: 'Selected only', onClick: () => resolve('selected') },
            { label: `Include and ${action}`, primary: true, onClick: () => resolve('include') }
        ]
    }));
}

export function runLifecycle(action: LifecycleAction, selectedIds: string[], onDeployTarget?: (target: string) => void): Promise<boolean> {
    return action === 'deploy'
        ? withDeployBlockedChannels(blocked => applyLifecycle(action, selectedIds, blocked, onDeployTarget))
        : applyLifecycle(action, selectedIds);
}

async function applyLifecycle(action: LifecycleAction, selectedIds: string[], blocked?: ReadonlySet<string>,
    onDeployTarget?: (target: string) => void): Promise<boolean> {
    if (!selectedIds.length) return false;
    if (action === 'halt') {
        await api.status.haltMany(selectedIds);
        return true;
    }

    // Re-read at click time: a poll or dependency edit may land while a menu is open.
    const assertDeploySession = action === 'deploy' ? captureEngineSession() : undefined;
    const acknowledgedBeforeRead = action === 'deploy' ? acknowledgedEnabledWrites() : undefined;
    const [statuses, dependencies, channels] = await Promise.all([
        api.status.list(),
        api.server.channelDependencies(),
        action === 'deploy' ? api.channels.list() : Promise.resolve([])
    ]);
    const enabledById = (rows: typeof channels) => new Map(rows.map(channel => [String(channel.id), channel?.exportData?.metadata?.enabled]));
    let enabled = enabledById(channels);
    const canDeploy = (id: string) => {
        const saved = enabled.get(id);
        const observedWrite = saved === true ? acknowledgedBeforeRead?.get(id) : undefined;
        return saved !== false && !blocked?.has(id) && !hasLocalChannelDisable(id, observedWrite);
    };
    let actionableIds = selectedIds.map(String);
    if (action === 'deploy') {
        actionableIds = actionableIds.filter(canDeploy);
        if (actionableIds.length !== selectedIds.length) toast('Disabled channels will not be deployed.', 'warn');
        if (!actionableIds.length) return false;
    }

    const plan = action === 'deploy'
        ? expandDeployIds(actionableIds, statuses, dependencies, id => enabled.has(id) && canDeploy(id))
        : expandLifecycleIds(action, actionableIds, statuses, dependencies);
    let ids = actionableIds;
    if (plan.additional.length) {
        const choice = await promptForRelated(action, plan.additional, statuses, channels);
        if (!choice) return false;
        if (choice === 'include') ids = plan.ids;
    }

    if (assertDeploySession) {
        // The confirmation and the preceding dependency reads may outlive the first channel list.
        assertDeploySession();
        const latest = await api.channels.list(ids.length <= 50 ? ids : undefined);
        assertDeploySession();
        enabled = enabledById(latest);
        const availableIds = ids.filter(id => enabled.has(id));
        if (availableIds.length !== ids.length) toast('Unavailable channels will not be deployed.', 'warn');

        // Keep the initial write snapshot so a Disable acknowledged during this action still blocks it.
        const enabledIds = availableIds.filter(canDeploy);
        const deployIds = enabledIds.filter(id => !pendingChannelOperation(id));
        if (deployIds.length !== enabledIds.length) {
            const skipped = enabledIds.length === availableIds.length ? 'Channels' : 'Disabled channels and channels';
            toast(`${skipped} with a pending save or deployment will not be deployed.`, 'warn');
        } else if (deployIds.length !== availableIds.length) toast('Disabled channels will not be deployed.', 'warn');
        if (!deployIds.length) return false;
        return runChannelOperation(deployIds, assertDeploySession, async () => {
            onDeployTarget?.(deployIds.length === 1
                ? latest.find(channel => String(channel.id) === deployIds[0])?.name || deployIds[0]
                : `${deployIds.length} channels`);
            await api.engine.deployMany(deployIds);
            assertDeploySession();
            return true;
        });
    } else if (action === 'undeploy') await api.engine.undeployMany(ids);
    else if (action === 'start') {
        const statusById = new Map(statuses.map(status => [String(status.channelId), status]));
        const start = ids.filter(id => String(statusById.get(String(id))?.state || '').toUpperCase() !== 'PAUSED');
        const resume = ids.filter(id => String(statusById.get(String(id))?.state || '').toUpperCase() === 'PAUSED');
        if (start.length) await api.status.startMany(start);
        if (resume.length) await api.status.resumeMany(resume);
    } else {
        await (api.status as any)[`${action}Many`](ids);
    }
    return true;
}
