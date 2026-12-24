import { focusRow, movementIndex, rowKeyAllowed } from './row-navigation.js';

/** One Tab stop for a vertical list of native actions. The button itself is
 * the identity, so filtering/reordering keyed children keeps the active item.
 * Rebind on a React commit that changes the members. */
export function actionList(list: HTMLElement): () => void {
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>(':scope > button:enabled'));
    const activate = (next: HTMLButtonElement) => {
        for (const button of buttons) button.tabIndex = button === next ? 0 : -1;
    };
    const onFocus = (event: FocusEvent) => {
        if (event.target instanceof HTMLButtonElement && buttons.includes(event.target)) activate(event.target);
    };
    const onKey = (event: KeyboardEvent) => {
        if (!rowKeyAllowed(event) || event.shiftKey || !(event.target instanceof HTMLButtonElement)) return;
        const current = buttons.indexOf(event.target);
        if (current < 0) return;
        const next = movementIndex(event.key, current, buttons.length, event.target);
        if (next === null) return;
        event.preventDefault();
        focusRow(buttons[next]);
    };
    if (buttons.length) activate(buttons.find(b => b === document.activeElement)
        ?? buttons.find(b => b.getAttribute('tabindex') === '0')
        ?? buttons.find(b => b.getAttribute('aria-pressed') === 'true') ?? buttons[0]);
    list.addEventListener('focusin', onFocus);
    list.addEventListener('keydown', onKey);
    return () => {
        list.removeEventListener('focusin', onFocus);
        list.removeEventListener('keydown', onKey);
    };
}
