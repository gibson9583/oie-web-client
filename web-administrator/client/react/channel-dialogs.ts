import { h, modal } from '@oie/web-ui';
import { GroupSaveRejectedError } from '../core/channel-groups.js';
import { alertThrowable } from './channel-transfer-error.js';

function showMessage(title: string, message: string): Promise<void> {
    return new Promise(resolve => modal({
        title, defaultButton: 'OK',
        body: h('div', { style: 'white-space: pre-wrap' }, message),
        onClose: resolve,
        buttons: [{ label: 'OK', primary: true, onClick: resolve }]
    }));
}

export const alertWarning = (message: string) => showMessage('Warning', message);
export const alertInformation = (message: string) => showMessage('Information', message);
export const alertError = (message: string) => showMessage('Error', message);

export function channelValidationError(action: 'save' | 'enable', details: string): Promise<void> {
    const message = action === 'save'
        ? 'There was an error in the validation of your channel.  It has been DISABLED and saved.  Before you can deploy you must fix the following error(s):'
        : 'The channel was not configured properly.  Please fix the following problem(s) in the channel before trying to enable it again:';
    return new Promise(resolve => modal({
        title: 'Error(s)', defaultButton: 'Close',
        body: h('div', h('p', { style: 'white-space: pre-wrap' }, message), h('pre', { class: 'whitespace-pre-wrap' }, details)),
        buttons: [{ label: 'Close', primary: true, onClick: resolve }], onClose: resolve
    }));
}

export function optionYesNo(title: string, message: string): Promise<boolean> {
    return new Promise(resolve => modal({
        title, defaultButton: 'Yes', body: h('div', { style: 'white-space: pre-wrap' }, message),
        onClose: () => resolve(false),
        buttons: [
            { label: 'Yes', primary: true, onClick: () => resolve(true) },
            { label: 'No', onClick: () => resolve(false) }
        ]
    }));
}

export function confirmGroupOverwrite() {
    return optionYesNo('Select an Option',
        'One or more channel groups have been modified since you last refreshed.\nDo you want to overwrite the changes?');
}

export function alertGroupSaveFailure(error: unknown) {
    if (error instanceof GroupSaveRejectedError) return alertError(error.message);
    return alertThrowable(error, 'Unable to save channel groups: ' + (error instanceof Error ? error.message : String(error)));
}
