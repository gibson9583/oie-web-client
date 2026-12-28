// @vitest-environment jsdom
import { test, expect, afterEach } from 'vitest';
import { taskButton } from '../web-administrator/client/core/ui.ts';
import { setAuthorizationController } from '../web-administrator/client/core/authorization.ts';
afterEach(() => {
    setAuthorizationController(null);
    document.body.replaceChildren();
});
for (const initiallyDisabled of [false, true])
    for (const tagged of [false, true]) {
        test('initiallyDisabled=' + initiallyDisabled + ' tagged=' + tagged, () => {
            let allowed = true;
            const receivers: boolean[] = [];
            setAuthorizationController({
                checkTask: (group, task) => group !== 'test-plugin' || task !== 'doRun' || allowed,
            });
            const button = taskButton(
                'Plugin action',
                'play',
                function (this: HTMLButtonElement, event) {
                    receivers.push(this === event.currentTarget);
                    this.disabled = true;
                },
                { disabled: initiallyDisabled, ...(tagged ? { group: 'test-plugin', task: 'doRun' } : {}) },
            ) as HTMLButtonElement;
            document.body.appendChild(button);
            const synthetic = (node: Element = button) =>
                node.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            expect(button.disabled).toBe(initiallyDisabled);
            if (initiallyDisabled) {
                synthetic();
                expect(receivers).toHaveLength(0);
                button.disabled = false;
            }
            synthetic(button.querySelector('svg')!);
            expect(receivers).toEqual([true]);
            expect(button.disabled).toBe(true);
            for (let i = 1; i <= 2; i++) {
                button.disabled = true;
                synthetic();
                expect(receivers).toHaveLength(i);
                button.disabled = false;
                button.click();
                expect(receivers).toHaveLength(i + 1);
            }
            allowed = false;
            button.disabled = false;
            button.click();
            button.disabled = false;
            synthetic();
            expect(receivers).toHaveLength(tagged ? 3 : 5);
            allowed = true;
            button.disabled = false;
            button.click();
            expect(receivers).toEqual(Array(tagged ? 4 : 6).fill(true));
        });
    }
