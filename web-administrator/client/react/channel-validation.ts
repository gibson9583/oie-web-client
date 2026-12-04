import { platform } from '@oie/web-shell';
import type { ConnectorMode } from '@oie/web-shell';
import { asBool } from '../connectors/forms.js';
import { asList } from '../core/api.js';
import { decodeJavaInt } from '../core/channel-save.js';
import { destinationsOf, elementsToArray } from '../core/oie.js';
import { isValidQuartzCron } from '../core/quartz-cron.js';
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

const validPollingTime = (hour: number, minute: number) => hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59;

function sourceSettingsErrors(connector: any): string {
    const properties = connector?.properties;
    if (!properties) return '';
    const errors: string[] = [];
    // Older models may omit these values. Use the editor and engine defaults
    // for missing settings while preserving an explicitly stored zero.
    const threads = decodeJavaInt(properties.sourceConnectorProperties?.processingThreads ?? 1);
    if (!(threads > 0)) errors.push('Max Processing Threads must be greater than zero.');
    const poll = properties.pollConnectorProperties;
    const type = poll?.pollingType ?? 'INTERVAL';
    if (poll && type === 'INTERVAL') {
        const frequency = decodeJavaInt(poll.pollingFrequency ?? 5000);
        if (!(frequency > 0 && frequency < 86_400_000)) {
            errors.push('Polling Frequency must be greater than zero and less than 24 hours.');
        }
    }
    if (poll && type === 'TIME'
        && !validPollingTime(decodeJavaInt(poll.pollingHour ?? 0), decodeJavaInt(poll.pollingMinute ?? 0))) {
        errors.push('Polling Time must use an hour from 0 to 23 and a minute from 0 to 59.');
    }
    const advanced = poll?.pollConnectorPropertiesAdvanced;
    if (advanced && (type === 'INTERVAL' || type === 'TIME')) {
        const inactiveDays = asList(advanced.inactiveDays?.boolean);
        // Java Calendar indexes Sunday through Saturday as 1 through 7.
        if (asBool(advanced.weekly ?? true) && [1, 2, 3, 4, 5, 6, 7].every(day => asBool(inactiveDays[day]))) {
            errors.push('Select at least one active day of the week.');
        }
        if (type === 'INTERVAL' && !asBool(advanced.allDay ?? true)) {
            const startHour = decodeJavaInt(advanced.startingHour ?? 8);
            const startMinute = decodeJavaInt(advanced.startingMinute ?? 0);
            const endHour = decodeJavaInt(advanced.endingHour ?? 17);
            const endMinute = decodeJavaInt(advanced.endingMinute ?? 0);
            if (!validPollingTime(startHour, startMinute) || !validPollingTime(endHour, endMinute)) {
                errors.push('Active Time must use hours from 0 to 23 and minutes from 0 to 59.');
            } else if (startHour === endHour && startMinute >= endMinute) {
                // TriggerFactory treats an earlier end hour as an overnight
                // window. It does not do that for two times in the same hour.
                errors.push('Within the same hour, Active Time must end after it starts.');
            }
        }
    }
    if (type === 'CRON') {
        const jobs = asList<{ expression?: string }>(poll.cronJobs?.cronProperty);
        if (!jobs.length) errors.push('Add at least one Cron Job.');
        for (const [index, job] of jobs.entries()) {
            if (!isValidQuartzCron(job?.expression)) errors.push(`Cron Job ${index + 1} must have a valid Quartz cron expression.`);
        }
    }
    if (!errors.length) return '';
    return `Error in the form for connector "${connector.transportName}":\n${errors.join('\n')}\n\n`;
}

function connectorPropertiesErrors(connector: any, mode: ConnectorMode): string {
    if (!connector?.transportName || !connector.properties?.pluginProperties) return '';
    const errors: string[] = [];
    for (const panel of platform.connectorPropertiesPanels()) {
        if (typeof panel.validateForm !== 'function' || !panel.isSupported?.(connector.transportName, mode, connector)) continue;
        const fields = panel.validateForm(connector);
        if (fields.length) {
            const name = connector.transportName;
            errors.push(`Error in the form for connector "${name}" (${panel.title}):\n${fields.join('\n')}\n\n`);
        }
    }
    return errors.join('');
}

export async function validateChannelForms(channel: any, assertSession: () => void): Promise<string> {
    let errors = sourceSettingsErrors(channel.sourceConnector);
    errors += connectorFormErrors(channel).map(error => `Error in the form for connector "${error.transport}".\n\n`).join('');
    errors += connectorPropertiesErrors(channel.sourceConnector, 'SOURCE');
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
        errors += connectorPropertiesErrors(destination, 'DESTINATION');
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
