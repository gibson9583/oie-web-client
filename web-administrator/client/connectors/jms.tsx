/*
 * JMS Listener (JmsReceiverProperties) / JMS Sender (JmsDispatcherProperties).
 * Field names and defaults mirror server/src/com/mirth/connect/connectors/jms
 * (both extend JmsConnectorProperties).
 *
 * React port: def.render(host, ctx) -> def.component(ctx) => JSX. The shared
 * connection-field schema and defaults are reused VERBATIM.
 */

import { React } from './react-platform.js';
import { h, select, icon, checkbox, toast, modal, confirmDialog, promptDialog } from '@oie/web-ui';
import * as api from '../core/api.js';
import { captureEngineSession, engineContext } from '../core/engine-fetch.js';
import { needsNativeXStreamXml, toXStreamXml } from '../core/xstream-xml.js';
import { jmsPropertyRows, unsupportedJmsPropertyMap } from './property-drafts.js';
import { parseStringObjectMapXml } from '../core/message-xml.js';
import {
    ConnectorForm, asBool, YES_NO, writeMapEntries, apiErrorMessage,
    defaultSourceProperties, defaultDestinationProperties, requireFields
} from './react-forms.js';

/* JmsConnectorProperties constructor defaults (shared by listener/sender). */
function jmsConnectorDefaults() {
    return {
        useJndi: false,
        jndiProviderUrl: '',
        jndiInitialContextFactory: '',
        jndiConnectionFactoryName: '',
        connectionFactoryClass: '',
        connectionProperties: { '@class': 'linked-hash-map' },
        username: '',
        password: '',
        destinationName: '',
        topic: false,
        clientId: ''
    };
}

const usingJndi = (p: any) => asBool(p.useJndi);

/* ---- Connection Templates (Swing JmsTemplateListModel + /connectors/jms/templates) ----
   ActiveMQ + JBoss are predefined/read-only; user templates persist server-side.
   A template carries ONLY the connection fields (JNDI + factory class + the
   connection-properties map); Load leaves credentials/destination untouched,
   matching JmsConnectorPanel.loadTemplateButtonActionPerformed. */
const TEMPLATE_CLASS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const PREDEFINED_TEMPLATES: Record<string, any> = {
    'ActiveMQ': {
        useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
        connectionFactoryClass: 'org.apache.activemq.ActiveMQConnectionFactory',
        connectionProperties: writeMapEntries({ '@class': 'linked-hash-map' }, [
            ['brokerURL', 'failover:(tcp://localhost:61616)?maxReconnectAttempts=0'],
            ['closeTimeout', '15000'],
            ['useCompression', 'no']
        ], 'string')
    },
    'JBoss Messaging / MQ': {
        useJndi: true,
        jndiProviderUrl: 'jnp://localhost:1099',
        jndiInitialContextFactory: 'org.jnp.interfaces.NamingContextFactory',
        jndiConnectionFactoryName: 'java:/ConnectionFactory',
        connectionFactoryClass: '',
        connectionProperties: { '@class': 'linked-hash-map' }
    }
};
const PREDEFINED_NAMES = Object.keys(PREDEFINED_TEMPLATES);
const isPredefined = (name: any) => Object.prototype.hasOwnProperty.call(PREDEFINED_TEMPLATES, name);
const isDotSegment = (name: string) => name === '.' || name === '..';
function cloneMap(map: any) {
    // Swing copies the property-table rows into a LinkedHashMap. For imports
    // with repeated keys, that keeps the first position and the last value.
    const rows = jmsPropertyRows(map);
    return rows && writeMapEntries(null, rows, 'string', true);
}

function connectionFields(properties: Record<string, unknown>): Record<string, string | boolean> {
    return {
        useJndi: asBool(properties.useJndi),
        jndiProviderUrl: String(properties.jndiProviderUrl ?? ''),
        jndiInitialContextFactory: String(properties.jndiInitialContextFactory ?? ''),
        jndiConnectionFactoryName: String(properties.jndiConnectionFactoryName ?? ''),
        connectionFactoryClass: String(properties.connectionFactoryClass ?? '')
    };
}

type ServerTemplates = ReturnType<typeof parseStringObjectMapXml>;
type TemplateRead = { subscribers: number; result: Promise<void> };
let templateModel: {
    context: string;
    templates: ServerTemplates;
    listReadSucceeded: boolean;
    pending: Promise<void>;
    reading?: TemplateRead;
    writing: Set<string>;
};

async function readTemplates(): Promise<ServerTemplates> {
    const xml = await api.getXml('/connectors/jms/templates');
    return parseStringObjectMapXml(xml, 'linked-hash-map');
}

// Write responses include every saved name. Swing's XML response preserves
// names that the engine's JSON bridge cannot serialize.
const templateWriteResponse = { accept: 'application/xml', raw: true };

// Native options and dialog text collapse whitespace. Use readable markers for
// unusual whitespace. Escape brackets before both literal and generated markers.
function templateLabel(name: string): string {
    const whitespaceOrMarker = /\[(?=\[|(?:space|\d+ spaces|tab|line feed|carriage return|nonbreaking space|zero width space|U\+[0-9A-F]{4})\]| {2}| $|(?! )[\p{White_Space}\u200b\ufeff])| +|[\p{White_Space}\u200b\ufeff]/gu;
    return name.replace(whitespaceOrMarker, (part, offset: number) => {
        if (part === '[') return '[[';
        if (part[0] === ' ') {
            if (part.length === 1 && offset > 0 && offset < name.length - 1) return part;
            return part.length === 1 ? '[space]' : `[${part.length} spaces]`;
        }
        switch (part) {
            case '\t': return '[tab]';
            case '\n': return '[line feed]';
            case '\r': return '[carriage return]';
            case '\u00a0': return '[nonbreaking space]';
            case '\u200b': return '[zero width space]';
            default: return `[U+${part.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`;
        }
    });
}

/* "Connection Templates" control: a template dropdown + Load / Save / Delete. */
function connectionTemplatesField() {
    const context = engineContext();
    if (templateModel?.context !== context) {
        templateModel = { context, templates: new Map(), listReadSucceeded: false, pending: Promise.resolve(), writing: new Set() };
    }
    const model = templateModel;
    async function refreshTemplates() {
        model.listReadSucceeded = false;
        model.templates = await readTemplates();
        model.listReadSucceeded = true;
    }
    let wrap: HTMLElement;
    let subscribe: () => () => void;
    return {
        label: 'Connection Template', type: 'custom' as const, span: true,
        mount: () => subscribe(),
        render: (p: any, ctx: any) => {
            if (wrap) return wrap; // Keep the mounted control when another form field changes.
            wrap = h('div', { class: 'flex items-center gap-1.5 flex-wrap' });
            let selected = '';
            let ready = false;
            let pendingUpdates = 0;
            let lifecycle: AbortController;
            const assertSession = captureEngineSession();
            const names = () => PREDEFINED_NAMES.concat(Array.from(model.templates.keys()).filter(name => !isPredefined(name)));
            const templateFor = (name: string) => (isPredefined(name) ? PREDEFINED_TEMPLATES[name] : model.templates.get(name));
            const available = (name: string) => (isPredefined(name) || model.templates.has(name)) && !model.writing.has(name);
            const sel = select([], '', {
                'aria-label': 'Connection Template',
                style: { width: '240px' },
                onChange: () => { selected = sel.value; syncControls(); }
            });
            const load = h('button.btn', { type: 'button', onClick: applyTemplate }, 'Load') as HTMLButtonElement;
            const save = h('button.btn', { type: 'button', onClick: saveTemplate }, 'Save') as HTMLButtonElement;
            const del = h('button.btn', { type: 'button', onClick: deleteTemplate }, icon('x'), 'Delete') as HTMLButtonElement;
            wrap.append(sel, load, save, del);

            function showError(e: unknown) {
                // Session expiry already explains the failure on the sign-in screen.
                try { assertSession(); } catch { return; }
                toast(apiErrorMessage(e), 'error');
            }

            // Swing finishes each servlet call before the next panel reads or changes its shared list.
            function updateModel(action: () => Promise<void>, name: string) {
                if (model.writing.has(name)) return;
                model.writing.add(name);
                model.reading = undefined;
                pendingUpdates++;
                syncControls();
                model.pending = model.pending.then(() => {
                    assertSession();
                    return action();
                }).catch(showError).finally(() => {
                    model.writing.delete(name);
                    pendingUpdates--;
                    syncOptions();
                });
                return model.pending;
            }

            function syncControls() {
                sel.disabled = !ready;
                load.disabled = !available(selected);
                save.disabled = !ready || pendingUpdates > 0;
                del.disabled = !available(selected) || isPredefined(selected);
            }

            function syncOptions() {
                const options = names();
                sel.replaceChildren(
                    h('option', { value: '' }, '— Select a template —'),
                    ...options.map(name => h('option', { value: name }, templateLabel(name)))
                );
                sel.value = options.includes(selected) ? selected : '';
                selected = sel.value;
                syncControls();
            }

            function active(signal: AbortSignal) {
                if (signal.aborted || !wrap.isConnected) return false;
                try { assertSession(); return true; } catch { return false; }
            }

            function warn(body: string, signal: AbortSignal): Promise<void> {
                return new Promise(resolve => modal({
                    title: 'Warning', body, buttons: [{ label: 'OK', primary: true }], onClose: resolve, signal
                }));
            }

            async function applyTemplate() {
                const { signal } = lifecycle;
                const name = selected;
                if (!active(signal) || !available(name)) return;
                if (!(await confirmDialog('Load Template', `Overwrite the current connection settings with the template "${templateLabel(name)}"?`, { okLabel: 'Load', signal }))) return;
                if (!active(signal) || model.writing.has(name)) return;
                const tpl = templateFor(name);
                if (!tpl) { await warn(`The template "${templateLabel(name)}" no longer exists on the server.`, signal); return; }
                if (tpl['@reference'] != null) {
                    await warn('The web client cannot resolve the connection settings referenced by this template.', signal);
                    return;
                }
                const connectionProperties = cloneMap(tpl.connectionProperties);
                if (!connectionProperties) { await warn(unsupportedJmsPropertyMap, signal); return; }
                Object.assign(p, connectionFields(tpl), { connectionProperties });
                ctx.onChange();
                ctx.repaint();   // re-render the form so the loaded fields + map show
            }

            async function saveTemplate() {
                const { signal } = lifecycle;
                if (!ready || pendingUpdates || !active(signal)) return;
                let name = selected && !isPredefined(selected) ? selected : '';
                for (;;) {
                    // Swing's single-line text field replaces line feeds with spaces.
                    const initialName = name.replaceAll('\n', ' ');
                    const displayedName = templateLabel(initialName);
                    const label = displayedName === initialName ? 'Template name' : `Template name (${displayedName})`;
                    const raw = await promptDialog('Save Connection Template', label, initialName, { signal, preserveInitialValue: true });
                    if (raw === null || !active(signal)) return;
                    // Swing uses Java String.trim(), which preserves nonbreaking spaces in a name.
                    name = raw.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
                    if (!name) return;
                    const reserved = isPredefined(name);
                    // Browsers remove dot segments before the request reaches the engine.
                    if (!reserved && !isDotSegment(name)) break;
                    await warn(reserved
                        ? `"${name}" is a reserved template and cannot be overwritten. Please enter a different template name.`
                        : `The browser cannot save a template named "${name}". Please enter a different template name.`, signal);
                    if (!active(signal)) return;
                    name = '';
                }
                let canceledOverwrite = false;
                await updateModel(async () => {
                    // After a failed list read, a missing name in the cache may already exist on the engine.
                    if (!model.listReadSucceeded && !model.templates.has(name)) {
                        if (!active(signal)) return;
                        await refreshTemplates();
                        if (!active(signal)) return;
                    }
                    if (model.templates.has(name)) {
                        if (!active(signal)) return;
                        const overwrite = await confirmDialog('Save Connection Template', `Overwrite the existing template "${templateLabel(name)}"?`, { danger: true, okLabel: 'Overwrite', signal });
                        canceledOverwrite = !overwrite;
                        if (!overwrite || !active(signal)) return;
                    }
                    assertSession();
                    const connectionProperties = cloneMap(p.connectionProperties);
                    if (!connectionProperties) throw new Error(unsupportedJmsPropertyMap);
                    const body = { ...connectionFields(p), connectionProperties };
                    const path = `/connectors/jms/templates/${encodeURIComponent(name)}`;
                    if (needsNativeXStreamXml(body)) {
                        const xml = toXStreamXml(TEMPLATE_CLASS, body, 'JMS template', { allowXStreamCharacterReferences: true });
                        await api.put(path, xml, { ...templateWriteResponse, contentType: 'application/xml' });
                    } else {
                        await api.put(path, body, { ...templateWriteResponse, wrapKey: TEMPLATE_CLASS });
                    }
                    // Swing updates its local list using the submitted settings.
                    model.templates.set(name, body);
                    selected = name;
                }, name);
                if (canceledOverwrite) {
                    // The confirmation may have captured focus from the name prompt.
                    // Wait until the dialog has closed and Save is enabled again.
                    requestAnimationFrame(() => {
                        if (active(signal) && !save.disabled && document.activeElement === document.body) {
                            save.focus({ preventScroll: true });
                        }
                    });
                }
            }

            async function deleteTemplate() {
                const { signal } = lifecycle;
                const name = selected;
                if (!active(signal) || !available(name) || isPredefined(name)) return;
                if (isDotSegment(name)) {
                    await warn(`The browser cannot delete the template "${name}". Use the Swing client to delete it.`, signal);
                    return;
                }
                if (!(await confirmDialog('Delete Template', `Delete the connection template "${templateLabel(name)}"?`, { danger: true, okLabel: 'Delete', signal }))) return;
                if (!active(signal) || !available(name)) return;
                await updateModel(async () => {
                    if (!model.templates.has(name)) return;
                    await api.del(`/connectors/jms/templates/${encodeURIComponent(name)}`, undefined, templateWriteResponse);
                    const index = names().indexOf(name);
                    model.templates.delete(name);
                    if (selected === name) {
                        const remaining = names();
                        selected = remaining[Math.min(index, remaining.length - 1)];
                    }
                }, name);
            }

            subscribe = () => {
                const controller = lifecycle = new AbortController();
                // Panels that reopen before the read settles can use one snapshot.
                // Writes split the queue so later panels read after earlier writes.
                if (!model.reading) {
                    const read: TemplateRead = {
                        subscribers: 0,
                        result: model.pending.then(async () => {
                            if (!read.subscribers) return;
                            assertSession();
                            await refreshTemplates();
                        }).finally(() => {
                            if (model.reading === read) model.reading = undefined;
                        })
                    };
                    model.reading = read;
                    model.pending = read.result.catch(() => {});
                }
                const read = model.reading;
                let subscribed = true;
                read.subscribers++;
                read.result.catch(e => { if (subscribed) showError(e); }).finally(() => {
                    if (!subscribed) return;
                    ready = true;
                    syncOptions();
                });
                return () => { subscribed = false; read.subscribers--; controller.abort(); };
            };
            syncOptions();
            return wrap;
        }
    };
}

/* Connection fields shared by listener and sender. */
function JmsConnectionForm({ properties, onChange, fields }: React.ComponentProps<typeof ConnectorForm>) {
    // Channel reads retain native references for a faithful write. The engine
    // ignores any fields added beside a reference to another connector's bean.
    const templateField = React.useMemo(() => properties['@reference'] == null ? connectionTemplatesField() : null, [properties]);
    React.useEffect(() => templateField?.mount(), [templateField]);
    if (!templateField) return <p>This connector shares another connector’s settings. Edit the original connector to change the shared settings.</p>;
    return <ConnectorForm properties={properties} onChange={onChange} fields={[
        { section: 'Connection Settings' },
        templateField,
        { key: 'useJndi', label: 'Use JNDI', type: 'radio', options: YES_NO, refresh: true },
        { key: 'jndiProviderUrl', label: 'Provider URL', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', type: 'text', width: '320px', disabled: (p: any) => !usingJndi(p) },
        { key: 'connectionFactoryClass', label: 'Connection Factory Class', type: 'text', width: '420px', disabled: usingJndi },
        { key: 'connectionProperties', label: 'Connection Properties', type: 'keyvalue', uniquePropertyNames: true },
        { key: 'username', label: 'Username', type: 'text', width: '220px' },
        { key: 'password', label: 'Password', type: 'password', width: '220px' },
        ...fields
    ]} />;
}

const jmsListener = {
    defaults(version: any) {
        return Object.assign({
            '@class': 'com.mirth.connect.connectors.jms.JmsReceiverProperties',
            '@version': version,
            pluginProperties: null,
            sourceConnectorProperties: defaultSourceProperties(version),
            selector: '',
            reconnectIntervalMillis: '10000',
            durableTopic: false
        }, jmsConnectorDefaults());
    },
    component({ properties, onChange }: any) {
        return (
            <JmsConnectionForm properties={properties} onChange={onChange} fields={[
                { section: 'Destination Settings' },
                {
                    // Swing renders durableTopicCheckbox as a MirthCheckBox appended INLINE onto the
                    // Destination Type radio row (Queue / Topic / [x] Durable, one line). Mirror that
                    // with an append checkbox rather than a separate radio row. Same setEnabled gating:
                    // durable enabled only when Topic is selected (destinationTypeTopicActionPerformed
                    // enables it for the listener; destinationTypeQueueActionPerformed disables it).
                    key: 'topic', label: 'Destination Type', type: 'radio', refresh: true,
                    options: [
                        { value: false, label: 'Queue' },
                        { value: true, label: 'Topic' }
                    ],
                    append: (p: any, ctx: any) => checkbox('Durable', asBool(p.durableTopic), {
                        disabled: !asBool(p.topic),
                        onChange: (e: any) => { p.durableTopic = e.target.checked; ctx.onChange(); ctx.repaint(); }
                    }).el
                },
                { key: 'destinationName', label: 'Destination Name', type: 'text', width: '320px' },
                { key: 'clientId', label: 'Client ID', type: 'text', width: '220px' },
                { key: 'reconnectIntervalMillis', label: 'Reconnect Interval (ms)', type: 'number', width: '120px' }, //This field should be templatable according to Server but not the Swing client
                { key: 'selector', label: 'Selector', type: 'text', width: '320px' }
            ]} />
        );
    },
    // Swing JmsConnectorPanel.checkProperties (shared, connectorType == TYPE_LISTENER):
    // when JNDI -> provider URL / initial context factory / connection factory name required;
    // when not JNDI -> connection factory class required, plus client ID required only when the
    // destination is a durable Topic; destination name always required.
    validate(properties: any) {
        if (properties?.['@reference'] != null) return [];
        return requireFields(properties, [
            { key: 'jndiProviderUrl', label: 'Provider URL', when: usingJndi },
            { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', when: usingJndi },
            { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', when: usingJndi },
            { key: 'connectionFactoryClass', label: 'Connection Factory Class', when: (p: any) => !usingJndi(p) },
            { key: 'clientId', label: 'Client ID', when: (p: any) => !usingJndi(p) && asBool(p.topic) && asBool(p.durableTopic) },
            { key: 'destinationName', label: 'Destination Name' }
        ]);
    }
};

const jmsSender = {
    defaults(version: any) {
        return Object.assign({
            '@class': 'com.mirth.connect.connectors.jms.JmsDispatcherProperties',
            '@version': version,
            pluginProperties: null,
            destinationConnectorProperties: defaultDestinationProperties(version),
            template: '${message.encodedData}'
        }, jmsConnectorDefaults());
    },
    component({ properties, onChange }: any) {
        return (
            <JmsConnectionForm properties={properties} onChange={onChange} fields={[
                { section: 'Destination Settings' },
                { key: 'topic', label: 'Destination Type', type: 'radio', disabled: usingJndi, options: [
                    { value: false, label: 'Queue' },
                    { value: true, label: 'Topic' }
                ] },
                { key: 'destinationName', label: 'Destination Name', type: 'text', width: '320px' },
                { key: 'clientId', label: 'Client ID', type: 'text', width: '220px' },
                { section: 'Template' },
                { key: 'template', label: 'Template', type: 'code', minHeight: '260px' }
            ]} />
        );
    },
    // Swing JmsConnectorPanel.checkProperties (shared, connectorType == TYPE_SENDER):
    // when JNDI -> provider URL / initial context factory / connection factory name required;
    // when not JNDI -> connection factory class required; destination name always required.
    // (The durable-topic client ID requirement is listener-only.)
    validate(properties: any) {
        if (properties?.['@reference'] != null) return [];
        return requireFields(properties, [
            { key: 'jndiProviderUrl', label: 'Provider URL', when: usingJndi },
            { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', when: usingJndi },
            { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', when: usingJndi },
            { key: 'connectionFactoryClass', label: 'Connection Factory Class', when: (p: any) => !usingJndi(p) },
            { key: 'destinationName', label: 'Destination Name' },
            { key: 'template', label: 'Template' }
        ]);
    }
};

export function register(platform: any) {
    platform.registerConnectorPanel('JMS Listener', 'SOURCE', jmsListener);
    platform.registerConnectorPanel('JMS Sender', 'DESTINATION', jmsSender);
}
