import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

const JMS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const templatesPath = '/connectors/jms/templates';
const predefined = ['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ'];
const template = (factory: string, properties: string[][] = []) => ({
    useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '', jndiConnectionFactoryName: '',
    connectionFactoryClass: factory,
    connectionProperties: {
        '@class': 'linked-hash-map',
        ...(properties.length ? { entry: properties.map(string => ({ string })) } : {})
    }
});
type Templates = Map<string, ReturnType<typeof template>>;
type Connector = 'JMS Listener' | 'JMS Sender';
const requestName = (req: Request) => decodeURIComponent(new URL(req.url()).pathname.split('/').pop()!);

async function openPanel(page: Page, connector: Connector, templates: Templates) {
    const c = CASES.find(x => x.name === connector)!;
    const source = c.mode === 'SOURCE';
    const id = 'jms-templates';
    const channel = makeChannel(id, { [source ? 'source' : 'destination']: { transportName: connector, properties: c.properties() } });
    await mockEngine(page, {
        [`GET /channels/${id}`]: { channel },
        [`GET ${templatesPath}`]: (req: Request) => {
            expect(req.headers().accept).toContain('application/xml');
            return { 'linked-hash-map': { entry: Array.from(templates, ([name, value]) =>
                ({ string: name, [JMS]: { '@version': '4.7.0', ...value } })) } };
        },
        [`PUT ${templatesPath}/*`]: (req: Request) => {
            templates.set(requestName(req), req.postDataJSON()[JMS]);
            return { set: { string: [...templates.keys()] } };
        },
        [`DELETE ${templatesPath}/*`]: (req: Request) => {
            templates.delete(requestName(req)); // The engine also succeeds for a missing name.
            return { set: { string: [...templates.keys()] } };
        }
    });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: source ? 'Source' : 'Destinations', exact: true }).click();
    if (!source) await page.getByRole('cell', { name: connector, exact: true }).first().click();
    return page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a template' }) });
}

for (const connector of ['JMS Listener', 'JMS Sender'] as const) {
    test(`${connector} preserves exact template names, saved order and connection settings`, async ({ page }) => {
        const names = ['Broker', '7', '1', '1.0', 'null', '9007199254740993', 'true', 'entry', 'toString', '__proto__'];
        const templates: Templates = new Map(names.map(name => [name, template(`cf.${name}`)]));
        const pairs = [['clientID', '1.00'], ['brokerName', 'null'], ['1.0', '9007199254740993'], ['A&B', ' true ']];
        const broker = { ...template('cf.Broker', pairs), useJndi: true, jndiProviderUrl: 'null',
            jndiInitialContextFactory: '1.00', jndiConnectionFactoryName: '9007199254740993' };
        templates.set('Broker', broker);
        const sel = await openPanel(page, connector, templates);
        const options = sel.locator('option');
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        const dialog = page.getByRole('dialog');
        const field = (key: string) => page.locator(`[data-fkey="${key}"]`).first();
        const load = async (name: string) => {
            await sel.selectOption(name);
            await button('Load').click();
            await dialog.getByRole('button', { name: 'Load', exact: true }).click();
        };
        await expect(options).toHaveText([...predefined, ...names]);
        await load('1');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1');
        await load('1.0');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1.0');
        await load('Broker');
        await expect(field('jndiProviderUrl')).toHaveValue('null');
        await expect(field('jndiInitialContextFactory')).toHaveValue('1.00');
        await expect(field('jndiConnectionFactoryName')).toHaveValue('9007199254740993');
        for (const [i, [name, value]] of pairs.entries()) {
            await expect(page.getByPlaceholder('Name', { exact: true }).nth(i)).toHaveValue(name);
            await expect(page.getByPlaceholder('Value', { exact: true }).nth(i)).toHaveValue(value);
        }

        const copy = 'Broker & copy';
        await button('Save').click();
        await dialog.getByRole('textbox').fill(copy);
        await dialog.getByRole('button', { name: 'OK', exact: true }).click();
        await expect(sel).toHaveValue(copy);
        expect(templates.get(copy)).toEqual(broker);
        await expect(options).toHaveText([...predefined, ...names, copy]);

        await sel.selectOption('1.0');
        await button('Delete').click();
        const deleted = page.waitForRequest(req => req.method() === 'DELETE');
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
        expect(new URL((await deleted).url()).pathname).toBe(`/api${templatesPath}/1.0`);
        await expect(options).toHaveText([...predefined, ...names.filter(name => name !== '1.0'), copy]);
        await expect(sel).toHaveValue('null');
        await load('1');
        await expect(field('connectionFactoryClass')).toHaveValue('cf.1');
    });
}

test('deleting the last saved template refreshes the dropdown to the predefined templates', async ({ page }) => {
    const templates: Templates = new Map([['only_one', template('cf.only_one')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    await expect(sel.locator('option')).toHaveText([...predefined, 'only_one']);
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Load', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.only_one');
    await sel.selectOption('only_one');
    await sel.locator('..').getByRole('button', { name: 'Delete', exact: true }).click();
    const refreshed = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === `/api${templatesPath}`);
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await refreshed;
    await expect(sel.locator('option')).toHaveText(predefined);
    await expect(sel).toHaveValue('JBoss Messaging / MQ');
    await expect(sel.locator('..').getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
    expect(templates.size).toBe(0);
});

test('Load and Save confirm before they replace connection settings or a saved template', async ({ page }) => {
    const templates: Templates = new Map([['Broker', template('cf.broker')]]);
    const sel = await openPanel(page, 'JMS Listener', templates);
    const dialog = page.getByRole('dialog');
    const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
    const field = page.locator('[data-fkey="connectionFactoryClass"]').first();
    const puts: string[] = [];
    page.on('request', req => { if (req.method() === 'PUT') puts.push(requestName(req)); });

    await sel.selectOption('ActiveMQ');
    await button('Load').click();
    await expect(dialog).toContainText('Overwrite the current connection settings with the template "ActiveMQ"?');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue('org.example.CF');
    await sel.selectOption('Broker');
    await button('Load').click();
    await dialog.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(field).toHaveValue('cf.broker');

    await field.fill('changed.Factory');
    for (const [submit, choice] of [['OK', 'Cancel'], ['Enter', 'Overwrite']]) {
        await button('Save').click();
        await expect(dialog.getByRole('textbox')).toHaveValue('Broker');
        if (submit === 'Enter') await dialog.getByRole('textbox').press('Enter');
        else await dialog.getByRole('button', { name: submit, exact: true }).click();
        await expect(dialog).toContainText('Overwrite the existing template "Broker"?');
        await dialog.getByRole('button', { name: choice, exact: true }).click();
    }
    await expect.poll(() => templates.get('Broker')?.connectionFactoryClass).toBe('changed.Factory');
    expect(puts).toEqual(['Broker']);

    await button('Save').click();
    await dialog.getByRole('textbox').fill('Fresh');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(sel).toHaveValue('Fresh');
    expect(puts).toEqual(['Broker', 'Fresh']);
});

for (const action of ['Load', 'Delete'] as const) {
    test(`${action} uses the confirmed name when a pending Save selects another template`, async ({ page }) => {
        const templates: Templates = new Map([['Retired', template('cf.retired')]]);
        const sel = await openPanel(page, 'JMS Sender', templates);
        await sel.selectOption('Retired');
        const dialog = page.getByRole('dialog');
        const button = (name: string) => sel.locator('..').getByRole('button', { name, exact: true });
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        await page.route(url => url.pathname === '/api' + templatesPath, async route => {
            await pending;
            await route.fallback();
        }, { times: 1 });
        try {
            await button('Save').click();
            await dialog.getByRole('textbox').fill('Replacement');
            const refresh = page.waitForRequest(req => new URL(req.url()).pathname === '/api' + templatesPath);
            await dialog.getByRole('button', { name: 'OK', exact: true }).click();
            await refresh;
            await button(action).click();
            await expect(dialog).toContainText('"Retired"');
            release();
            await expect(sel).toHaveValue('Replacement');
            await dialog.getByRole('button', { name: action, exact: true }).click();
            if (action === 'Load') await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.retired');
            else await expect(sel.locator('option')).toHaveText([...predefined, 'Replacement']);
            await expect(sel).toHaveValue('Replacement');
            expect([...templates.keys()]).toEqual(action === 'Load' ? ['Retired', 'Replacement'] : ['Replacement']);
        } finally { release(); }
    });
}
