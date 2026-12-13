import { React, useEffect, useState } from './react-platform.js';
import { CHARSETS } from './forms.js';
import * as api from '../core/api.js';
import { subscribe } from '../core/store.js';

// All session exits clear the user. Editing a profile replaces the user
// object without ending the session, so keep the list through that refresh.
let charsetRequest: Promise<typeof CHARSETS> | undefined;
subscribe('user', user => {
    if (!user) charsetRequest = undefined;
});

function loadCharsets() {
    if (charsetRequest) return charsetRequest;
    const request = api.server.charsets().then(names => {
        const unique = new Set(names.filter(name => typeof name === 'string' && name.trim()));
        unique.delete('DEFAULT_ENCODING');
        if (unique.size) return [CHARSETS[0], ...Array.from(unique, value => ({ value, label: value }))];
        return CHARSETS;
    }).catch(() => CHARSETS);
    charsetRequest = request;
    // Retry on the next mount if the server was unavailable or returned no list.
    void request.then(options => {
        if (options === CHARSETS && charsetRequest === request) charsetRequest = undefined;
    });
    return request;
}

// Swing inserts None immediately after Default for HTTP Sender only.
function withNone(options: typeof CHARSETS) {
    return [options[0], { value: 'NONE', label: 'None' }, ...options.slice(1)];
}

// Internal to the built-in connectors. The public CHARSETS list stays unchanged.
export const HTTP_SENDER_CHARSETS = withNone(CHARSETS);

type CharsetProps = React.SelectHTMLAttributes<HTMLSelectElement> & { isSender: boolean };

export function CharsetSelect({ value, isSender, ...props }: CharsetProps) {
    const [options, setOptions] = useState(CHARSETS);
    useEffect(() => {
        let active = true;
        void loadCharsets().then(list => { if (active) setOptions(list); });
        return () => { active = false; };
    }, []);

    // Keep saved aliases and unsupported names local to this field, including
    // while loading. A late response must never overwrite a user's selection.
    const saved = String(value || 'DEFAULT_ENCODING');
    const current = isSender && saved.toUpperCase() === 'NONE' ? 'NONE' : saved;
    const choices = isSender ? withNone(options) : options;
    return (
        <select {...props} value={current}>
            {choices.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            {!choices.some(opt => opt.value === current) && <option value={current}>{current}</option>}
        </select>
    );
}
