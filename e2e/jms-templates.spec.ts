import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CASES, makeChannel } from './connector-fixtures.js';

/*
 * JMS Connection Templates (issue #184). GET /connectors/jms/templates returns a
 * LinkedHashMap<String, JmsConnectorProperties> in XStream form:
 * {"linked-hash-map":{"entry":[{"string":name,"<FQCN>":{...}}]}}. The dropdown
 * must list the template names, not the "entry" wrapper key.
 */
const JMS = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const template = (cls: string) => ({
    '@version': '4.7.0', useJndi: false, jndiProviderUrl: '', jndiInitialContextFactory: '',
    jndiConnectionFactoryName: '', connectionFactoryClass: cls, connectionProperties: { '@class': 'linked-hash-map' }
});
const wire = (names: string[]) => ({
    'linked-hash-map': names.length === 0 ? ''
        : names.length === 1 ? { entry: { string: names[0], [JMS]: template(`cf.${names[0]}`) } }
            : { entry: names.map(n => ({ string: n, [JMS]: template(`cf.${n}`) })) }
});

async function openListener(page: any, overrides: Record<string, unknown>) {
    const c = CASES.find(x => x.name === 'JMS Listener')!;
    const id = 'jms-templates';
    await mockEngine(page, { [`GET /channels/${id}`]: { channel: makeChannel(id, { source: { transportName: c.name, properties: c.properties() } }) }, ...overrides });
    await page.goto(`/channels/${id}/edit`);
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await expect(page.locator('.cform-section').first()).toBeVisible();
    return page.locator('select').filter({ has: page.locator('option', { hasText: 'Select a template' }) });
}

const optionLabels = (sel: any) => sel.locator('option').allTextContents();

test('JMS templates: multi-entry map lists names; Load, Save and Delete work', async ({ page }) => {
    const names = ['RabbitMQ', 'ibm_mq'];
    const sel = await openListener(page, {
        'GET /connectors/jms/templates': () => wire(names),
        'PUT /connectors/jms/templates/*': (req: any) => {
            names.push(decodeURIComponent(req.url().split('/').pop()));
            return { set: { string: [...names] } };
        },
        'DELETE /connectors/jms/templates/*': (req: any) => {
            names.splice(names.indexOf(decodeURIComponent(req.url().split('/').pop())), 1);
            return { set: { string: [...names] } };
        }
    });

    await expect.poll(() => optionLabels(sel)).toEqual(['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ', 'RabbitMQ', 'ibm_mq']);

    await sel.selectOption('RabbitMQ');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.RabbitMQ');

    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type=text]').fill('ibm_test_123');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect.poll(() => optionLabels(sel)).toContain('ibm_test_123');
    await expect(sel).toHaveValue('ibm_test_123');
    await expect(sel.locator('option', { hasText: /^entry$/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => optionLabels(sel)).toEqual(['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ', 'RabbitMQ', 'ibm_mq']);
});

test('JMS templates: a single saved template (singleton entry) is listed and loadable', async ({ page }) => {
    const sel = await openListener(page, { 'GET /connectors/jms/templates': wire(['only_one']) });
    await expect.poll(() => optionLabels(sel)).toEqual(['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ', 'only_one']);
    await sel.selectOption('only_one');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.locator('[data-fkey="connectionFactoryClass"]').first()).toHaveValue('cf.only_one');
});

test('JMS templates: an empty map lists only the predefined templates', async ({ page }) => {
    const sel = await openListener(page, { 'GET /connectors/jms/templates': wire([]) });
    await expect.poll(() => optionLabels(sel)).toEqual(['— Select a template —', 'ActiveMQ', 'JBoss Messaging / MQ']);
});
