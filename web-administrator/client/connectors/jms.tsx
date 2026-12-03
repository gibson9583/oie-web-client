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
import { parseMessageDocument, readXStreamElement } from '../core/message-xml.js';
import { toXStreamXml } from '../core/xstream-xml.js';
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

const templatesPath = '/connectors/jms/templates';
const writeResponse = { accept: 'application/xml', raw: true };
type Templates = Map<string, Element | null>;

async function readTemplates(): Promise<Templates> {
    const root = parseMessageDocument(await api.getXml(templatesPath)).documentElement;
    const templates: Templates = new Map();
    const invalid = () => new Error('Engine returned invalid JMS template XML.');
    if (root.tagName !== 'linked-hash-map') throw invalid();
    for (const entry of root.children) {
        const [key, value] = entry.children;
        if (entry.tagName !== 'entry' || entry.children.length !== 2 || key.tagName !== 'string' || key.children.length) throw invalid();
        templates.set(key.textContent ?? '', value.tagName === 'null' ? null : value);
    }
    return templates;
}

// When OIE writes a restored template graph with shared objects, XStream uses
// relative paths, including indexed siblings. Resolve just the bean and map
// we are copying. A synchronized map's mutex points back to its owner.
function dereference(node: Element): Element {
    const seen = new Set<Element>();
    while (node.hasAttribute('reference')) {
        const path = node.getAttribute('reference')!;
        if (seen.has(node) || !/^\/?(?:\.\.?|[\w.-]+(?:\[\d+\])?)(?:\/(?:\.\.?|[\w.-]+(?:\[\d+\])?))*$/.test(path)) break;
        seen.add(node);
        const target = node.ownerDocument.evaluate(path, node, null, XPathResult.FIRST_ORDERED_NODE_TYPE).singleNodeValue;
        if (!(target instanceof Element)) break;
        node = target;
    }
    if (node.hasAttribute('reference')) throw new Error('The JMS template refers to connection settings that could not be found.');
    return node;
}

function templateMap(element: Element | undefined): any {
    if (!element) return { '@class': 'linked-hash-map' };
    let map = dereference(element);
    const seen = new Set<Element>();
    while (/^java\.util\.Collections\$(?:Synchronized|Unmodifiable|Checked)(?:Sorted|Navigable)?Map$/.test(map.getAttribute('class') ?? '')) {
        const child = map.querySelector(':scope > m, :scope > * > default > m');
        if (!child || seen.has(map)) throw new Error('The JMS template has unreadable connection properties.');
        seen.add(map);
        map = dereference(child);
    }
    if (map.querySelector('[reference]')) throw new Error('The JMS template contains unresolved connection properties.');
    const props: any = readXStreamElement(map);
    const unreadable = () => new Error('The JMS template has a connection property format this editor cannot copy.');
    if (props?.['@class'] === 'java.util.IdentityHashMap') {
        const fields = props['java.util.IdentityHashMap'];
        const strings = api.asList<string>(fields?.string);
        if (!fields || fields.int !== String(strings.length / 2) || strings.some(value => typeof value !== 'string')) throw unreadable();
        const entries = [];
        for (let i = 0; i < strings.length; i += 2) entries.push({ string: [strings[i], strings[i + 1]] });
        return { '@class': 'linked-hash-map', ...(entries.length ? { entry: entries } : {}) };
    }
    if (['properties', 'java.util.Properties'].includes(props?.['@class'])) {
        if (!Array.from(map.children).every(row => row.tagName === 'property' && row.hasAttribute('name'))) throw unreadable();
        const entries = api.asList<any>(props.property).map(row => ({ string: [row['@name'], row.$ ?? ''] }));
        return { '@class': 'linked-hash-map', ...(entries.length ? { entry: entries } : {}) };
    }
    if (map.children.length && !Array.from(map.children).every(child => child.tagName === 'entry' && child.children.length === 2 && Array.from(child.children).every(item => item.tagName === 'string'))) {
        throw unreadable();
    }
    return { '@class': 'linked-hash-map', ...(props?.entry ? { entry: props.entry } : {}) };
}

const connectionKeys = ['useJndi', 'jndiProviderUrl', 'jndiInitialContextFactory', 'jndiConnectionFactoryName', 'connectionFactoryClass'];

function connectionFields(properties: any) {
    return {
        useJndi: asBool(properties.useJndi),
        jndiProviderUrl: String(properties.jndiProviderUrl ?? ''),
        jndiInitialContextFactory: String(properties.jndiInitialContextFactory ?? ''),
        jndiConnectionFactoryName: String(properties.jndiConnectionFactoryName ?? ''),
        connectionFactoryClass: String(properties.connectionFactoryClass ?? '')
    };
}

function templateSettings(bean: Element) {
    const resolved = dereference(bean);
    const fields: Record<string, string> = {};
    let properties: Element | undefined;
    for (const field of resolved.children) {
        if (field.tagName === 'connectionProperties') properties = field;
        else if (connectionKeys.includes(field.tagName)) fields[field.tagName] = dereference(field).textContent ?? '';
    }
    return { ...connectionFields(fields), connectionProperties: templateMap(properties) };
}

// A reopened source/destination panel must observe a preceding template write.
let requests: { context: string; pending: Promise<unknown> };

function connectionTemplatesField() {
    const context = engineContext();
    if (requests?.context !== context) requests = { context, pending: Promise.resolve() };
    const queue = requests;
    function serialized<T>(operation: () => Promise<T>): Promise<T> {
        const next = queue.pending.then(() => { session(); return operation(); });
        queue.pending = next.catch(() => {});
        return next;
    }
    let writeDispatched = false;
    const write = (operation: () => Promise<unknown>) => serialized(() => {
        writeDispatched = true;
        return operation();
    });
    let lifecycle: AbortController;
    let templates: Templates = new Map();
    let selected = '', busy = true;
    const wrap = h('div', { class: 'flex items-center gap-1.5 flex-wrap' });
    let properties: any, ctx: { onChange(): void; repaint(): void };
    const names = () => [...PREDEFINED_NAMES, ...Array.from(templates.keys()).filter(name => !isPredefined(name))];
    const picker = select([], '', { 'aria-label': 'Connection Template', style: { width: '240px' },
        onChange: () => { selected = picker.value; controls(); } });
    const load = h('button.btn', { type: 'button', onClick: () => run(applyTemplate) }, 'Load') as HTMLButtonElement;
    const save = h('button.btn', { type: 'button', onClick: () => run(saveTemplate, save) }, 'Save') as HTMLButtonElement;
    const del = h('button.btn', { type: 'button', onClick: () => run(deleteTemplate) }, icon('x'), 'Delete') as HTMLButtonElement;
    wrap.append(picker, load, save, del);
    function controls() {
        picker.disabled = save.disabled = busy;
        load.disabled = busy || !selected;
        del.disabled = load.disabled || isPredefined(selected);
    }
    function paint() {
        const options = names();
        if (!options.includes(selected)) selected = '';
        picker.replaceChildren(h('option', { value: '' }, '— Select a template —'),
            ...options.map(name => h('option', { value: name }, templateLabel(name))));
        picker.value = selected;
        controls();
    }
    const session = captureEngineSession();
    const currentSession = () => {
        try { session(); return true; } catch { return false; }
    };
    const active = () => wrap.isConnected && !lifecycle.signal.aborted && currentSession();
    async function run(action: () => Promise<void>, returnFocus?: HTMLButtonElement) {
        if (busy || !active()) return;
        const { signal } = lifecycle;
        busy = true; controls();
        try { await action(); }
        catch (error) {
            // A submitted write may finish after the user opens a different panel.
            if (active() || (writeDispatched && currentSession())) toast(apiErrorMessage(error), 'error');
        }
        finally {
            writeDispatched = false; busy = false; paint();
            // Chained dialogs can capture the previous dialog as their opener.
            // Restore Save after dismissal, without taking focus from later edits.
            if (returnFocus) requestAnimationFrame(() => {
                if (!signal.aborted && active() && !returnFocus.disabled && document.activeElement === document.body) {
                    returnFocus.focus({ preventScroll: true });
                }
            });
        }
    }
    async function applyTemplate() {
        const name = selected;
        const { signal } = lifecycle;
        if (!(await confirmDialog('Load Template', `Overwrite the current connection settings with the template "${templateLabel(name)}"?`, { okLabel: 'Load', signal })) || !active()) return;
        const bean = templates.get(name);
        if (!isPredefined(name) && !bean) throw new Error('That template has no connection settings.');
        const settings = bean && !isPredefined(name) ? templateSettings(bean) : structuredClone(PREDEFINED_TEMPLATES[name]);
        Object.assign(properties, settings);
        ctx.onChange(); ctx.repaint();
    }
    async function saveTemplate() {
        const { signal } = lifecycle;
        let initial = isPredefined(selected) ? '' : selected.replaceAll('\n', ' ');
        let name: string;
        for (;;) {
            const raw = await promptDialog('Save Connection Template', 'Template name', initial, { signal, preserveInitialValue: true });
            name = raw?.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '') ?? '';
            if (!name || !active()) return;
            if (!isPredefined(name)) break;
            await new Promise<void>(resolve => modal({
                title: 'Warning', signal, onClose: resolve,
                body: h('div', { style: { overflowWrap: 'anywhere' } }, `"${name}" is a reserved template and cannot be overwritten. Please enter a different template name.`),
                buttons: [{ label: 'OK', primary: true }]
            }));
            if (!active()) return;
            initial = '';
        }
        if (name === '.' || name === '..') throw new Error(`Choose a different template name from "${name}".`);
        const body = { ...connectionFields(properties), connectionProperties: properties.connectionProperties ?? { '@class': 'linked-hash-map' } };
        const encode = (data: unknown) => toXStreamXml(TEMPLATE_CLASS, data, 'JMS template', { allowXStreamCharacterReferences: true });
        const submitted = parseMessageDocument(encode(body)).documentElement;
        const xml = encode(templateSettings(submitted));
        // Snapshot settings before waiting. Another administrator may have created this name since the panel opened.
        templates = await serialized(readTemplates);
        if (!active()) return;
        if (templates.has(name) && !(await confirmDialog('Save Connection Template', `Overwrite the existing template "${templateLabel(name)}"?`, { danger: true, okLabel: 'Overwrite', signal }))) return;
        if (!active()) return;
        await write(() => api.put(templatesPath + '/' + encodeURIComponent(name), xml, { contentType: 'application/xml', ...writeResponse }));
        templates.set(name, parseMessageDocument(xml).documentElement);
        selected = name;
        if (active()) toast('Connection template saved');
    }
    async function deleteTemplate() {
        const name = selected;
        const { signal } = lifecycle;
        if (!name || isPredefined(name)) return;
        if (name === '.' || name === '..') throw new Error('Use the Swing Administrator to delete a dot-segment template name.');
        if (!(await confirmDialog('Delete Template', `Delete the connection template "${templateLabel(name)}"?`, { danger: true, okLabel: 'Delete', signal })) || !active()) return;
        await write(() => api.del(templatesPath + '/' + encodeURIComponent(name), undefined, writeResponse));
        const index = names().indexOf(name);
        templates.delete(name);
        selected = names()[Math.min(index, names().length - 1)];
    }
    paint();
    return {
        label: 'Connection Template', type: 'custom' as const, span: true,
        render: (p: any, context: typeof ctx) => { properties = p; ctx = context; return wrap; },
        mount() {
            const controller = lifecycle = new AbortController();
            let mounted = true;
            busy = true; controls();
            serialized(() => mounted ? readTemplates() : Promise.resolve(new Map())).then(list => { if (mounted) templates = list; })
                .catch(error => { if (mounted && active()) toast(apiErrorMessage(error), 'error'); })
                .finally(() => { if (mounted) { busy = false; paint(); } });
            return () => { mounted = false; controller.abort(); };
        }
    };
}

/* Connection fields shared by listener and sender. */
function JmsConnectionForm({ properties, onChange, fields }: React.ComponentProps<typeof ConnectorForm>) {
    const templateField = React.useMemo(() => properties['@reference'] == null ? connectionTemplatesField() : null, [properties]);
    React.useEffect(() => templateField?.mount(), [templateField]);
    return <ConnectorForm properties={properties} onChange={onChange} fields={[
        { section: 'Connection Settings' },
        templateField ?? { label: 'Connection Template', type: 'display', compute: () => 'These connection settings are shared. Use the original connector to load or save a template.' },
        { key: 'useJndi', label: 'Use JNDI', type: 'radio', options: YES_NO, refresh: true },
        { key: 'jndiProviderUrl', label: 'Provider URL', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiInitialContextFactory', label: 'Initial Context Factory', type: 'text', width: '420px', disabled: (p: any) => !usingJndi(p) },
        { key: 'jndiConnectionFactoryName', label: 'Connection Factory Name', type: 'text', width: '320px', disabled: (p: any) => !usingJndi(p) },
        { key: 'connectionFactoryClass', label: 'Connection Factory Class', type: 'text', width: '420px', disabled: usingJndi },
        { key: 'connectionProperties', label: 'Connection Properties', type: 'keyvalue' },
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
