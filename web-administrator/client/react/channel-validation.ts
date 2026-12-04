import { platform } from '@oie/web-shell';
import { asBool } from '../connectors/forms.js';
import { destinationsOf, elementsToArray } from '../core/oie.js';
import { validateScript } from '../core/serialize.js';
import { generateElementScript } from '../core/step-script.js';
import { childrenOf, elementFieldErrors, hydrateChildren } from './filter-transformer-validation.js';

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
    async function checkElements(connector: any, key: 'filter' | 'transformer' | 'responseTransformer') {
        const elements = elementsToArray(connector?.[key]?.elements);
        hydrateChildren(elements);
        const kind = key === 'filter' ? 'filter rule' : key === 'transformer' ? 'transformer step' : 'response transformer step';
        const describe = (element: any, message: string) =>
            `Error in connector "${connector.name}" at ${kind} ${element.sequenceNumber ?? ''} ("${element.name || element.__type}"):\n${message}\n\n`;
        const errors: string[] = [];
        for (const element of elements) {
            const fields = elementFieldErrors([element], key === 'filter', describe);
            if (fields.length) {
                errors.push(...fields);
                continue;
            }
            const script = generateElementScript(element, childrenOf);
            if (script == null) continue;
            const result = await validateScript(script);
            assertSession();
            if (result.ok === false) errors.push(describe(element, result.message || 'Invalid script.'));
        }
        return errors.join('');
    }
    async function checkConnectorScripts(connector: any): Promise<string> {
        const properties = connector?.properties;
        if (!properties) return '';
        const scripts: [script: unknown, label: string][] = [];
        // Swing compiles only the active JavaScript fields of these transports.
        switch (connector.transportName) {
            case 'JavaScript Reader':
            case 'JavaScript Writer':
                scripts.push([properties.script, 'JavaScript']);
                break;
            case 'Database Reader':
                if (asBool(properties.useScript)) {
                    scripts.push([properties.select, 'JavaScript']);
                    if (Number(properties.updateMode) !== 1) scripts.push([properties.update, 'On-Update JavaScript']);
                }
                break;
            case 'Database Writer':
                if (asBool(properties.useScript)) scripts.push([properties.query, 'JavaScript']);
                break;
        }
        const name = connector.name ? `${connector.name} (${connector.transportName})` : connector.transportName;
        let errors = '';
        for (const [script, label] of scripts) {
            if (typeof script !== 'string' || !script.trim()) continue;
            const result = await validateScript(script);
            assertSession();
            if (result.ok === false) errors += `Error in connector "${name}" at ${label}:\n${result.message || 'Invalid script.'}\n\n`;
        }
        return errors;
    }
    errors += await checkElements(channel.sourceConnector, 'filter');
    errors += await checkElements(channel.sourceConnector, 'transformer');
    errors += await checkConnectorScripts(channel.sourceConnector);
    for (const destination of destinationsOf(channel)) {
        if (!destination || String(destination.enabled) === 'false') continue;
        errors += await checkElements(destination, 'filter');
        errors += await checkElements(destination, 'transformer');
        errors += await checkElements(destination, 'responseTransformer');
        errors += await checkConnectorScripts(destination);
    }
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
