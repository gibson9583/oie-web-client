// Capture the enclosing widget while the opener is still mounted. A command
// may replace its row, the whole table or even the route before it closes.
export function rememberOpener() {
    const source = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const opener = source?.closest('[role=menu]') ? document.querySelector<HTMLElement>('.user-chip[data-state=open]') : source;
    const scope = opener?.closest('.dt-wrap,[data-region],.rail-pane,.view-body');
    const parent = opener?.closest('[role=dialog]');
    const main = document.querySelector('main');
    const usable = (node?: HTMLElement | null): node is HTMLElement => !!node?.isConnected &&
        !node.closest('[hidden],[inert]') && !node.matches(':disabled') && !!node.getClientRects().length;
    return () => {
        const active = document.activeElement;
        if (active && active !== document.body && active !== source && !active.closest('[role=menu],[role=dialog][data-state=closed]')) return;
        const dialog = Array.from(document.querySelectorAll('[role=dialog][data-state=open]')).at(-1);
        if (dialog && dialog !== parent) return;
        // A busy invoker may be disabled until a chain of prompts finishes
        // (JMS template Save). Its own completion restores focus. Choosing a
        // different control here would preempt that handoff.
        if (opener?.isConnected && opener.matches(':disabled')) return;
        const successor = scope?.querySelector<HTMLElement>('[data-row-key][tabindex="0"],tr[tabindex="0"],.dt-empty[tabindex]')
            ?? scope?.querySelector<HTMLElement>('button:enabled:not([tabindex="-1"])');
        // A dirty tab switch opens its prompt from the proposed tab.
        // If cancelled, refocusing it would activate it and prompt again.
        const selected = opener?.matches('[role=tab][aria-selected=false]')
            ? opener.closest('[role=tablist]')?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') : null;
        if (usable(selected)) selected.focus();
        else if (usable(opener)) opener.focus();
        else if (usable(successor)) successor.focus();
        else if (parent?.isConnected) parent.querySelector<HTMLElement>('button:enabled')?.focus();
        else if (usable(main)) main.focus();
    };
}
