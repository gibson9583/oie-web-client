import type { OieObject } from '../core/wire-types.js';
import { validateScript } from '../core/serialize.js';
import { webSupportBase } from '../core/websupport.js';

export const CHANNEL_SCRIPTS = [
    { key: 'deployScript', label: 'Deploy', hint: 'Runs once when the channel is deployed', context: 'CHANNEL_DEPLOY' },
    { key: 'undeployScript', label: 'Undeploy', hint: 'Runs once when the channel is undeployed', context: 'CHANNEL_UNDEPLOY' },
    { key: 'preprocessingScript', label: 'Preprocessor', hint: 'Runs before every message is processed', context: 'CHANNEL_PREPROCESSOR' },
    { key: 'postprocessingScript', label: 'Postprocessor', hint: 'Runs after every message is processed', context: 'CHANNEL_POSTPROCESSOR' }
];

// Editable imports may carry XStream text elements with type attributes.
export function normalizeImportedChannelScripts(channel: OieObject): void {
    for (const { key } of CHANNEL_SCRIPTS) {
        const raw = channel[key];
        const script = Array.isArray(raw) && raw.length <= 1 ? raw[0] ?? '' : raw;
        if (script == null || Array.isArray(script)) continue;
        if (typeof script !== 'object') {
            channel[key] = String(script);
        } else if (!Object.hasOwn(script, '@reference') && Object.keys(script).every(k => k.startsWith('@') || k === '$')) {
            if (script['@class'] === 'null') delete channel[key];
            else channel[key] = String(script.$ ?? '');
        }
    }
}

export function channelScripts(channel: OieObject) {
    return CHANNEL_SCRIPTS.map(({ key, label }) => ({ key, label, text: String(channel[key] ?? '') }));
}

export function channelScriptsMatch(channel: OieObject, scripts: ReturnType<typeof channelScripts>): boolean {
    return scripts.every(({ key, text }) => String(channel[key] ?? '') === text);
}

export async function validateChannelScripts(scripts: ReturnType<typeof channelScripts>, assertSession: () => void) {
    const errors: string[] = [];
    const unavailable: string[] = [];
    const pending = scripts.filter(script => script.text.trim());
    if (!pending.length) return { errors, unavailable, unsupported: false };

    assertSession();
    let base: string | null;
    try {
        base = await webSupportBase();
    } catch (e) {
        assertSession();
        unavailable.push(`Script validation unavailable: ${(e as Error)?.message || e}`);
        return { errors, unavailable, unsupported: false };
    }
    assertSession();
    // Only confirmed missing endpoints establish the optional capability is
    // absent. An installed validator's failure is a separate result.
    if (base === null) return { errors, unavailable, unsupported: true };

    const results = await Promise.all(pending.map(script => validateScript(script.text)));
    assertSession();
    results.forEach((result, index) => {
        const label = pending[index].label;
        if (result.ok === false && result.message !== 'Unknown error occurred during validation.') errors.push(`${label} script: ${result.message}`);
        else if (result.ok !== true) unavailable.push(`Validation unavailable for the ${label} script: ${result.message}`);
    });
    return { errors, unavailable, unsupported: false };
}
