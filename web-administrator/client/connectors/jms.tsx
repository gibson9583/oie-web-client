/*
 * JMS Listener (JmsReceiverProperties) / JMS Sender (JmsDispatcherProperties).
 * Field names and defaults mirror server/src/com/mirth/connect/connectors/jms
 * (both extend JmsConnectorProperties).
 *
 * React port: def.render(host, ctx) -> def.component(ctx) => JSX. The shared
 * connection-field schema and defaults are reused VERBATIM.
 */

import { React } from './react-platform.js';
import { h, clear, select, icon, checkbox, toast, modal, confirmDialog, promptDialog } from '@oie/web-ui';
import * as api from '../core/api.js';
import { captureEngineSession, engineContext } from '../core/engine-fetch.js';
import { toXStreamXml } from '../core/xstream-xml.js';
import { parseMessageDocument, parseStringObjectMapXml } from '../core/message-xml.js';
import {
    ConnectorForm, asBool, YES_NO, mapEntries, writeMapEntries, apiErrorMessage,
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
function cloneMap(map: any) {
    // Swing copies the property-table rows into a LinkedHashMap. For imports
    // with repeated keys, that keeps the first position and the last value.
    return writeMapEntries(null, Array.from(new Map(mapEntries(map))), 'string', true);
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

// The engine's JSON-to-XML bridge normalizes raw CR. A character reference on
// the XML wire preserves CR and CRLF in a copied factory field or map entry.
function containsCarriageReturn(value: unknown): boolean {
    if (typeof value === 'string') return value.includes('\r');
    return value !== null && typeof value === 'object' && Object.values(value).some(containsCarriageReturn);
}

type ServerTemplates = ReturnType<typeof parseStringObjectMapXml>;
let templateModel: { context: string; templates: ServerTemplates; pending: Promise<void>; writing: Set<string>; uncertain: Set<string> };

async function readTemplates(): Promise<ServerTemplates> {
    const xml = await api.getXml('/connectors/jms/templates');
    return parseStringObjectMapXml(xml, 'linked-hash-map');
}

async function readStoredTemplates(): Promise<ServerTemplates> {
    // The JMS list endpoint initializes missing settings. Verification must only
    // read, including when the database reader does not yet see the write.
    const xml = await api.getXml('/extensions/JMS/properties', { propertyKeys: 'templates' });
    const root = parseMessageDocument(xml).documentElement;
    const property = root.tagName === 'properties'
        && Array.from(root.children).find(child => child.tagName === 'property' && child.getAttribute('name') === 'templates');
    if (!property || property.children.length || !property.textContent) {
        throw new Error('The engine did not return its saved JMS template list. Retry the template list to check the result.');
    }
    return parseStringObjectMapXml(property.textContent, 'linked-hash-map');
}

/* "Connection Templates" control: a template dropdown + Load / Save / Delete. */
function connectionTemplatesField() {
    const context = engineContext();
    if (templateModel?.context !== context) {
        templateModel = { context, templates: new Map(), pending: Promise.resolve(), writing: new Set(), uncertain: new Set() };
    }
    const model = templateModel;
    let wrap: HTMLElement;
    return {
        label: 'Connection Template', type: 'custom', span: true,
        render: (p: any, ctx: any) => {
            if (wrap) return wrap; // Keep the mounted control when another form field changes.
            wrap = h('div', { class: 'flex items-center gap-1.5 flex-wrap' });
            let selected = '';
            let ready = false;
            let refreshFailed = false;
            let pendingUpdates = 0;
            const assertSession = captureEngineSession();
            const names = () => PREDEFINED_NAMES.concat(Array.from(model.templates.keys()).filter(name => !isPredefined(name)));
            const templateFor = (name: string) => (isPredefined(name) ? PREDEFINED_TEMPLATES[name] : model.templates.get(name));
            const available = (name: string) => !!templateFor(name) && !model.writing.has(name) && !model.uncertain.has(name);

            function selectAfterRemoval(index: number) {
                if (!selected || templateFor(selected)) return;
                const remaining = names();
                selected = remaining[Math.min(index, remaining.length - 1)] ?? '';
            }

            async function refreshTemplates(read = model.uncertain.size ? readStoredTemplates : readTemplates) {
                try {
                    const templates = await read();
                    const index = names().indexOf(selected);
                    model.templates = templates;
                    selectAfterRemoval(index);
                } catch (e) {
                    refreshFailed = true;
                    throw e;
                }
                model.uncertain.clear();
                refreshFailed = false;
            }

            function reportError(e: unknown) {
                // Session expiry already explains the failure on the sign-in screen.
                try { assertSession(); } catch { return false; }
                toast(apiErrorMessage(e), 'error');
                return true;
            }

            // The JMS servlet returns names from its in-memory map, even if the
            // database rejects the write. An error can also follow a committed
            // write. Read the persisted map before using the affected name again.
            async function writeTemplate(name: string, request: Promise<unknown>): Promise<ServerTemplates | undefined> {
                try {
                    await request;
                } catch (e) {
                    if (!reportError(e)) return;
                    model.uncertain.add(name);
                    try { await refreshTemplates(readStoredTemplates); } catch { /* Retry is available on the panel. */ }
                    return;
                }
                model.uncertain.add(name);
                await refreshTemplates(readStoredTemplates);
                return model.templates;
            }

            // Swing finishes each servlet call before the next panel reads or changes its shared list.
            function updateModel(action: () => Promise<void>, name?: string) {
                if (name) {
                    if (model.writing.has(name)) return;
                    model.writing.add(name);
                }
                pendingUpdates++;
                paint();
                model.pending = model.pending.then(() => {
                    assertSession();
                    return action();
                }).catch(e => {
                    if (name || wrap.isConnected) reportError(e);
                }).finally(() => {
                    if (name) model.writing.delete(name);
                    ready = true;
                    pendingUpdates--;
                    paint();
                });
                return model.pending;
            }

            function paint() {
                clear(wrap);
                const sel = select(
                    [{ value: '', label: '— Select a template —' }, ...names().map(name => ({ value: name, label: name }))],
                    selected, { disabled: !ready, onChange: (e: any) => { selected = e.target.value; paint(); } });
                sel.style.width = '240px';
                wrap.append(
                    sel,
                    h('button.btn', { type: 'button', disabled: !available(selected), onClick: applyTemplate }, 'Load'),
                    h('button.btn', { type: 'button', disabled: pendingUpdates > 0, onClick: saveTemplate }, 'Save'),
                    h('button.btn', { type: 'button', disabled: !available(selected) || isPredefined(selected), onClick: deleteTemplate }, icon('x'), 'Delete'));
                if (refreshFailed || model.uncertain.size) {
                    wrap.append(h('button.btn', { type: 'button', disabled: pendingUpdates > 0, onClick: () => updateModel(refreshTemplates) }, 'Retry template list'));
                }
            }

            async function applyTemplate() {
                const name = selected;
                if (!available(name)) return;
                if (!(await confirmDialog('Load Template', `Overwrite the current connection settings with the template "${name}"?`, { okLabel: 'Load' }))) return;
                if (!wrap.isConnected || model.writing.has(name) || model.uncertain.has(name)) return;
                const tpl = templateFor(name);
                if (!tpl) { toast('That template no longer exists on the server.', 'warn'); return; }
                Object.assign(p, connectionFields(tpl));
                p.connectionProperties = cloneMap(tpl.connectionProperties);
                ctx.onChange();
                ctx.repaint();   // re-render the form so the loaded fields + map show
            }

            async function saveTemplate() {
                if (pendingUpdates || !wrap.isConnected) return;
                let name = selected && !isPredefined(selected) ? selected : '';
                for (;;) {
                    const raw = await promptDialog('Save Connection Template', 'Template name', name);
                    // Swing uses Java String.trim(), which preserves nonbreaking spaces in a name.
                    name = raw?.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '') ?? '';
                    if (!name || !wrap.isConnected) return;
                    if (!isPredefined(name)) break;
                    await new Promise<void>(resolve => modal({
                        title: 'Warning',
                        body: `"${name}" is a reserved template and cannot be overwritten. Please enter a different template name.`,
                        buttons: [{ label: 'OK', primary: true }],
                        onClose: resolve
                    }));
                    if (!wrap.isConnected) return;
                    // Signing out dismisses session dialogs before the editor necessarily unmounts.
                    try { assertSession(); } catch { return; }
                    name = '';
                }
                const fields = connectionFields(p);
                const properties = cloneMap(p.connectionProperties);
                const body = { ...fields, connectionProperties: properties };
                await updateModel(async () => {
                    // Another editor may have created this name since the last good list.
                    if (!model.templates.has(name) || model.uncertain.has(name)) await refreshTemplates();
                    if (model.templates.has(name)) {
                        if (!wrap.isConnected) return;
                        const overwrite = await confirmDialog('Save Connection Template', `Overwrite the existing template "${name}"?`, { danger: true, okLabel: 'Overwrite' });
                        if (!overwrite || !wrap.isConnected) return;
                    }
                    assertSession();
                    const path = `/connectors/jms/templates/${encodeURIComponent(name)}`;
                    const request = containsCarriageReturn(body)
                        ? api.putXml(path, toXStreamXml(TEMPLATE_CLASS, body, 'JMS template'))
                        : api.put(path, body, { wrapKey: TEMPLATE_CLASS });
                    const persisted = await writeTemplate(name, request);
                    if (!persisted) return;
                    const saved = persisted.get(name);
                    if (!saved) throw unverified(name, `The engine did not list template "${name}" after Save.`);
                    const savedFields = connectionFields(saved);
                    if (Object.entries(fields).some(([key, value]) => savedFields[key] !== value)
                        || JSON.stringify(mapEntries(saved.connectionProperties)) !== JSON.stringify(mapEntries(properties))) {
                        throw unverified(name, `The engine returned different settings for template "${name}" after Save.`);
                    }
                    selected = name;
                    toast('Connection template saved');
                }, name);
            }

            async function deleteTemplate() {
                const name = selected;
                if (!available(name) || isPredefined(name)) return;
                if (!(await confirmDialog('Delete Template', `Delete the connection template "${name}"?`, { danger: true, okLabel: 'Delete' }))) return;
                if (!wrap.isConnected || !available(name)) return;
                await updateModel(async () => {
                    if (!model.templates.has(name) || model.uncertain.has(name)) return;
                    const persisted = await writeTemplate(name, api.del(`/connectors/jms/templates/${encodeURIComponent(name)}`));
                    if (persisted?.has(name)) throw unverified(name, `The engine still lists template "${name}" after Delete.`);
                }, name);
            }

            function unverified(name: string, message: string) {
                model.uncertain.add(name);
                return new Error(`${message} Retry the template list to check the result.`);
            }

            updateModel(refreshTemplates);
            return wrap;
        }
    };
}

/* Connection fields shared by listener and sender. */
function jmsConnectionFields() {
    return [
        { section: 'Connection Settings' },
        connectionTemplatesField(),
        { key: 'useJndi', label: 'Use JNDI', type: 'radio', options: YES_NO, refresh: true },
        { key: 'jndiProviderUrl', label: 'Provider URL', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', type: 'text', width: '320px', disabled: (p: any) => !usingJndi(p) },
        { key: 'connectionFactoryClass', label: 'Connection Factory Class', type: 'text', width: '420px', disabled: usingJndi },
        { key: 'connectionProperties', label: 'Connection Properties', type: 'keyvalue', uniquePropertyNames: true },
        { key: 'username', label: 'Username', type: 'text', width: '220px' },
        { key: 'password', label: 'Password', type: 'password', width: '220px' }
    ];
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
            <ConnectorForm properties={properties} onChange={onChange} fields={[
                ...jmsConnectionFields(),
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
            <ConnectorForm properties={properties} onChange={onChange} fields={[
                ...jmsConnectionFields(),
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
