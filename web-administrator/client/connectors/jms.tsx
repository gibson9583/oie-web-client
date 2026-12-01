/*
 * JMS Listener (JmsReceiverProperties) / JMS Sender (JmsDispatcherProperties).
 * Field names and defaults mirror server/src/com/mirth/connect/connectors/jms
 * (both extend JmsConnectorProperties).
 *
 * React port: def.render(host, ctx) -> def.component(ctx) => JSX. The shared
 * connection-field schema and defaults are reused VERBATIM.
 */

import { React } from './react-platform.js';
import { h, select, icon, checkbox, toast, confirmDialog, promptDialog } from '@oie/web-ui';
import * as api from '../core/api.js';
import type { ConnectorPanel } from '../core/platform.js';
import { captureEngineSession } from '../core/engine-fetch.js';
import { parseStringObjectMapXml, toXStreamXml } from '../core/message-xml.js';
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
const cloneMap = (m: any) => (m && typeof m === 'object' ? JSON.parse(JSON.stringify(m)) : { '@class': 'linked-hash-map' });

function templateSettings(p: any) {
    return {
        useJndi: asBool(p.useJndi),
        jndiProviderUrl: p.jndiProviderUrl ?? '',
        jndiInitialContextFactory: p.jndiInitialContextFactory ?? '',
        jndiConnectionFactoryName: p.jndiConnectionFactoryName ?? '',
        connectionFactoryClass: p.connectionFactoryClass ?? '',
        connectionProperties: cloneMap(p.connectionProperties)
    };
}

type ServerTemplates = ReturnType<typeof parseStringObjectMapXml>;
let serverTemplates: ServerTemplates = new Map();
let latestRead: Promise<ServerTemplates>;
let reading = false;
let lastWrite: Promise<void> = Promise.resolve();
const subscribers = new Set<() => void>();
const templateSnapshot = () => serverTemplates;
function subscribeTemplates(listener: () => void) {
    subscribers.add(listener);
    return () => { subscribers.delete(listener); };
}

function readTemplates(afterWrite = false): Promise<ServerTemplates> {
    if (reading && !afterWrite) return latestRead;
    const request: Promise<ServerTemplates> = api.getXml('/connectors/jms/templates').then(parseStringObjectMapXml).then(list => {
        if (request !== latestRead) return latestRead;
        reading = false;
        serverTemplates = list;
        for (const notify of subscribers) notify();
        return list;
    }, error => {
        if (request !== latestRead) return latestRead;
        reading = false;
        throw error;
    });
    reading = true;
    return latestRead = request;
}

// The engine orders writes by arrival. Send them in the order confirmed in this tab.
function writeTemplate(assertSession: () => void, write: () => Promise<unknown>) {
    const result = lastWrite.then(() => { assertSession(); return write(); });
    lastWrite = result.then(() => {}, () => {});
    return result;
}

type EditorLock = Parameters<ConnectorPanel['component']>[0]['withEditorLock'];
function useConnectionTemplatesField(withEditorLock: EditorLock) {
    const templates = React.useSyncExternalStore(subscribeTemplates, templateSnapshot);
    const [choice, setChoice] = React.useState('');
    const intent = React.useRef<symbol | null>(null);
    const mounted = React.useRef(false);
    const selected = isPredefined(choice) || templates.has(choice) ? choice : '';
    React.useEffect(() => {
        mounted.current = true;
        void readTemplates().catch(() => {}); // A missing JMS service still permits predefined templates.
        return () => { mounted.current = false; intent.current = null; };
    }, []);
    return {
        label: 'Connection Template', type: 'custom', span: true,
        render: (p: any, ctx: any) => {
            const wrap = h('div', { class: 'flex items-center gap-1.5 flex-wrap' });
            const names = PREDEFINED_NAMES.concat(Array.from(templates.keys()).filter(name => !isPredefined(name)));
            const sel = select(
                [{ value: '', label: '— Select a template —' }, ...names.map(name => ({ value: name, label: name }))],
                selected, { onChange: (e: any) => { intent.current = null; setChoice(e.target.value); } });
            sel.style.width = '240px';
            wrap.append(sel,
                h('button.btn', { type: 'button', disabled: !selected, onClick: applyTemplate }, 'Load'),
                h('button.btn', { type: 'button', onClick: saveTemplate }, 'Save'),
                h('button.btn', { type: 'button', disabled: !selected || isPredefined(selected), onClick: deleteTemplate }, icon('x'), 'Delete'));

            function applyTemplate() {
                if (isPredefined(selected) || !withEditorLock) return loadTemplate();
                return withEditorLock(loadTemplate, 'Loading connection template…');
            }

            async function loadTemplate() {
                const action = intent.current = Symbol();
                let tpl = PREDEFINED_TEMPLATES[selected];
                if (!isPredefined(selected)) {
                    try {
                        const before = JSON.stringify(templateSettings(p));
                        const list = await readTemplates();
                        if (action !== intent.current || list !== serverTemplates) return;
                        if (before !== JSON.stringify(templateSettings(p))) {
                            toast('Connection settings changed while loading. Load again to apply the template.', 'warn');
                            return;
                        }
                        tpl = list.get(selected);
                    } catch (e) { toast(apiErrorMessage(e), 'error'); return; }
                }
                if (!tpl) { toast('That template no longer exists on the server.', 'warn'); return; }
                p.useJndi = asBool(tpl.useJndi);
                p.jndiProviderUrl = String(tpl.jndiProviderUrl ?? '');
                p.jndiInitialContextFactory = String(tpl.jndiInitialContextFactory ?? '');
                p.jndiConnectionFactoryName = String(tpl.jndiConnectionFactoryName ?? '');
                p.connectionFactoryClass = String(tpl.connectionFactoryClass ?? '');
                p.connectionProperties = cloneMap(tpl.connectionProperties);
                ctx.onChange();
                ctx.repaint();   // re-render the form so the loaded fields + map show
            }

            async function saveTemplate() {
                const assertSession = captureEngineSession();
                const raw = await promptDialog('Save Connection Template', 'Template name', selected && !isPredefined(selected) ? selected : '');
                const name = raw ? raw.trim() : '';
                if (!name || !mounted.current) return;
                if (isPredefined(name)) { toast(`"${name}" is a reserved template and cannot be overwritten.`, 'warn'); return; }
                const action = intent.current = Symbol();
                const body = templateSettings(p);
                try {
                    await writeTemplate(assertSession, () => api.putXml(`/connectors/jms/templates/${encodeURIComponent(name)}`, toXStreamXml(TEMPLATE_CLASS, body)));
                    assertSession();
                    toast('Connection template saved');
                } catch (e) { toast(apiErrorMessage(e), 'error'); return; }
                try {
                    const list = await readTemplates(true);
                    if (action === intent.current && list === serverTemplates && list.has(name)) setChoice(name);
                } catch (e) { toast(`Could not refresh connection templates. ${apiErrorMessage(e)}`, 'warn'); }
            }

            async function deleteTemplate() {
                const name = selected;
                if (!name || isPredefined(name)) return;
                const assertSession = captureEngineSession();
                if (!(await confirmDialog('Delete Template', `Delete the connection template "${name}"?`, { danger: true, okLabel: 'Delete' }))) return;
                if (!mounted.current) return;
                const action = intent.current = Symbol();
                try {
                    await writeTemplate(assertSession, () => api.del(`/connectors/jms/templates/${encodeURIComponent(name)}`));
                    assertSession();
                } catch (e) { toast(apiErrorMessage(e), 'error'); return; }
                if (action === intent.current) setChoice(current => current === name ? '' : current);
                try { await readTemplates(true); }
                catch (e) { toast(`Could not refresh connection templates. ${apiErrorMessage(e)}`, 'warn'); }
            }
            return wrap;
        }
    };
}

/* Connection fields shared by listener and sender. */
function useJmsConnectionFields(withEditorLock: EditorLock) {
    return [
        { section: 'Connection Settings' },
        useConnectionTemplatesField(withEditorLock),
        { key: 'useJndi', label: 'Use JNDI', type: 'radio', options: YES_NO, refresh: true },
        { key: 'jndiProviderUrl', label: 'Provider URL', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', type: 'text', width: '320px', disabled: (p: any) => !usingJndi(p) },
        { key: 'connectionFactoryClass', label: 'Connection Factory Class', type: 'text', width: '420px', disabled: usingJndi },
        { key: 'connectionProperties', label: 'Connection Properties', type: 'keyvalue' },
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
    component: function JmsListenerForm({ properties, onChange, withEditorLock }: any) {
        return (
            <ConnectorForm properties={properties} onChange={onChange} fields={[
                ...useJmsConnectionFields(withEditorLock),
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
    component: function JmsSenderForm({ properties, onChange, withEditorLock }: any) {
        return (
            <ConnectorForm properties={properties} onChange={onChange} fields={[
                ...useJmsConnectionFields(withEditorLock),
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
