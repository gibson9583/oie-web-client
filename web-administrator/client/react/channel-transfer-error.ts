import { h, modal } from '@oie/web-ui';

/** Frame.alertThrowable and ErrorDialog, using the diagnostic available to the browser. */
export function alertThrowable(error: unknown, customMessage?: string): Promise<void> {
    const cause = error instanceof Error ? error : new Error(String(error));
    const forbidden = 'status' in cause && cause.status === 403;
    const message = customMessage || cause.message;
    const details = (forbidden ? 'You are not authorized to perform this action.\n\n' : '') + message;
    // Swing appends the thrown exception and its frames below the message.
    const diagnostic = cause.stack || cause.message;
    console.error(cause);
    return new Promise(resolve => modal({
        title: 'Error', defaultButton: 'Close',
        body: h('div',
            h('p', 'An unexpected error has occurred. Check the server log and client console output for further details.'),
            h('div', { class: 'max-h-[45vh] overflow-auto' },
                h('pre', { class: 'whitespace-pre-wrap break-words select-text' }, details),
                h('pre', { class: 'whitespace-pre-wrap break-words select-text' }, diagnostic))),
        buttons: [{ label: 'Close', primary: true, onClick: resolve }],
        onClose: resolve
    }));
}
