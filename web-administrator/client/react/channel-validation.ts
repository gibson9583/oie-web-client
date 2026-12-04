import { platform } from '@oie/web-shell';
import { destinationsOf } from '../core/oie.js';
import { validateScript } from '../core/serialize.js';

/** The registered web connector panels also validate channels outside the editor. */
export function connectorFormErrors(channel: any) {
    const errors: { transport: string; label: string; fields: string[] }[] = [];
    function check(connector: any, mode: 'SOURCE' | 'DESTINATION', label: string) {
        if (!connector?.transportName) return;
        const panel = platform.connectorPanel(connector.transportName, mode);
        const fields = panel?.validate?.(connector.properties) || [];
        if (fields.length) errors.push({ transport: connector.transportName, label, fields: fields.map((field: any) => field.label) });
    }
    check(channel.sourceConnector, 'SOURCE', `Source (${channel.sourceConnector?.transportName || 'Source'})`);
    for (const destination of destinationsOf(channel)) {
        if (!destination || destination.enabled === false || (destination.enabled as any) === 'false') continue;
        check(destination, 'DESTINATION', destination.name ? `${destination.name} (${destination.transportName})` : destination.transportName || 'Destination');
    }
    return errors;
}

export async function validateChannelForms(channel: any, assertSession: () => void): Promise<string> {
    let errors = connectorFormErrors(channel).map(error => `Error in the form for connector "${error.transport}".\n\n`).join('');
    // Web Support, when installed, exposes the same Rhino validation as ScriptPanel.
    for (const [key, label] of [['deployScript', 'Deploy'], ['preprocessingScript', 'Preprocessor'],
            ['postprocessingScript', 'Postprocessor'], ['undeployScript', 'Undeploy']]) {
        if (!channel[key]?.trim()) continue;
        const result = await validateScript(channel[key]);
        assertSession();
        if (result.ok === false) errors += `Error in channel script "${label}":\n${result.message}\n\n`;
    }
    return errors;
}
