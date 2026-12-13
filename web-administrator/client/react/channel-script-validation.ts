import type { OieObject } from '../core/wire-types.js';
import { validateScript } from '../core/serialize.js';
import { webSupportBase } from '../core/websupport.js';

const SCRIPT_FIELDS = [
    ['deployScript', 'Deploy'],
    ['undeployScript', 'Undeploy'],
    ['preprocessingScript', 'Preprocessor'],
    ['postprocessingScript', 'Postprocessor']
] as const;

export function channelScripts(channel: OieObject) {
    return SCRIPT_FIELDS.map(([key, label]) => ({ key, label, text: String(channel[key] ?? '') }));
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
