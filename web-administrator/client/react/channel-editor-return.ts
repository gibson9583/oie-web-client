import { replaceCurrentEntry, type RouteContext } from '../core/router.js';
import type { OieObject } from '../core/wire-types.js';

// Navigation state belongs to this open draft and never enters the channel payload.
export const channelEditorOrigin = new WeakMap<object, { tab?: string; destinationId?: number | string }>();

// Only registered channel editor routes can take ownership of the working copy.
export const channelEditorRoutes = new WeakMap<RouteContext['meta'], { wizard?: boolean }>();

export function freshChannelWizard(query: RouteContext['query'], channel: OieObject | null): boolean {
    const previousId = history.state?.oieChannelWizardId;
    return query.fresh === '1' || (previousId != null && previousId !== channel?.id);
}

// An anonymous wizard URL can occur several times in history for different drafts.
export function rememberNewChannelWizard(channel: OieObject): void {
    replaceCurrentEntry({ ...history.state, oieChannelWizardId: channel.id });
}

export function retainsChannelDraft(ctx: RouteContext, channel: OieObject | null): boolean {
    const route = channelEditorRoutes.get(ctx.meta);
    if (!route || !channel?.id || !channel.sourceConnector) return false;
    const id = ctx.params.channelId;
    return route.wizard && (!id || id === 'new')
        ? !freshChannelWizard(ctx.query, channel)
        : id === String(channel.id);
}
