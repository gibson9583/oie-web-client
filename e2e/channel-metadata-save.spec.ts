import type { Page, Request } from '@playwright/test';
import { test, expect } from './base.js';
import { fixtureXml, mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const lossWarning = (page: Page) => page.getByRole('dialog', { name: 'Custom Metadata Data Loss', exact: true });
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes', exact: true });

async function revert(page: Page) {
    await page.getByRole('button', { name: 'Revert', exact: true }).click();
    await page.getByRole('dialog', { name: 'Revert Custom Metadata', exact: true })
        .getByRole('button', { name: 'Revert', exact: true }).click();
}

const invalidMetadataPlaceholder = '<channel version="4.6.0"><id>metadata</id><name>Missing JMS</name><revision>3</revision>'
    + '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>'
    + '<nextMetaDataId>1</nextMetaDataId><sourceConnector><filter/><transformer/></sourceConnector>'
    + '<destinationConnectors/><properties><metaDataColumns/></properties>'
    + '<exportData><metadata><enabled>false</enabled><userId>1</userId></metadata></exportData></channel>';

function invalidMetadataSummary(...names: string[]) {
    const original = makeChannel('metadata');
    original.name = 'Missing JMS';
    original.properties.metaDataColumns = { metaDataColumn: names.map(name => ({ name, type: 'STRING', mappingName: `mirth_${name.toLowerCase()}` })) };
    return '<list><channelSummary><channelId>metadata</channelId><channelStatus>'
        + fixtureXml('channel', original) + '</channelStatus></channelSummary></list>';
}

test('an invalid channel with an old blank column can be repaired without losing named metadata', async ({ page }) => {
    const replacement = makeChannel('metadata');
    let persisted = invalidMetadataPlaceholder;
    let reads = 0, writes = 0, deploys = 0;
    await mockEngine(page, {
        'GET /channels/metadata': () => persisted,
        'POST /channels/_getSummary?ignoreNewChannels=true': () => { reads++; return invalidMetadataSummary('SOURCE', ''); },
        'PUT /channels/metadata': (request: Request) => {
            writes++;
            const channel = request.postDataJSON().channel;
            expect(channel.properties.metaDataColumns.metaDataColumn).toEqual([
                { name: 'SOURCE', type: 'STRING', mappingName: 'mirth_source' }
            ]);
            persisted = fixtureXml('channel', channel);
            return true;
        },
        'POST /channels/metadata/_deploy': () => { deploys++; return ''; },
    });
    await page.goto('/channels/metadata/edit');
    const metadata = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
    await metadata.getByRole('button', { name: 'Add', exact: true }).click();
    await metadata.locator('input[type=text]').first().fill('ROUTE');
    await metadata.locator('input[type=text]').last().fill('mirth_route');
    // Keep the placeholder's identity and exercise the shared save path with usable connectors.
    await page.evaluate(({ sourceConnector, destinationConnectors }) => {
        return import(String('/core/store.js')).then(store => Object.assign(store.getState('editingChannel'), { sourceConnector, destinationConnectors }));
    }, replacement);
    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
    await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
    await page.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    const warning = lossWarning(page);
    await expect(warning).toContainText('SOURCE (STRING, removed)');
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect({ reads, writes, deploys }).toEqual({ reads: 2, writes: 0, deploys: 0 });

    await revert(page);
    await expect(metadata.locator('input[value=SOURCE]')).toBeVisible();
    await expect(metadata.locator('input[value=mirth_source]')).toBeVisible();
    await save(page).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Custom metadata column names cannot be blank');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(writes).toBe(0);
    await metadata.getByTitle('Remove column', { exact: true }).last().click();
    await save(page).click();
    await expect.poll(() => writes).toBe(1);
    expect(reads).toBe(4);
    await expect(warning).toHaveCount(0);
});

for (const scenario of ['missing schema', 'missing name', 'forbidden summary', 'session lost'] as const) {
    test(`an imported replacement of an invalid channel stops on ${scenario}`, async ({ page }) => {
        let reads = 0, writes = 0;
        await mockEngine(page, {
            'GET /channels/metadata': invalidMetadataPlaceholder,
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                reads++;
                if (scenario === 'forbidden summary') return { __status: 403 };
                if (scenario === 'missing schema') return invalidMetadataSummary().replace('<metaDataColumns/>', '');
                if (scenario === 'missing name') return invalidMetadataSummary('ARCHIVE').replace('<name>ARCHIVE</name>', '');
                return invalidMetadataSummary('ARCHIVE');
            },
            'PUT /channels/metadata': () => { writes++; return true; },
        });
        await page.goto('/channels');
        const result = await page.evaluate(async ({ replacement, scenario }) => {
            const { beginImportedChannelEdit, saveChannelModel } = await import(String('/core/channel-save.js'));
            const { discardEngineResponses } = await import(String('/core/engine-fetch.js'));
            beginImportedChannelEdit(replacement);
            try {
                await saveChannelModel(replacement, {
                    userId: 1, confirmConflict: async () => true, confirmMetaDataLoss: async () => {
                        if (scenario === 'session lost') discardEngineResponses();
                        return true;
                    }
                });
            } catch (error: any) { return error.message; }
            return '';
        }, { replacement: makeChannel('metadata'), scenario });
        expect(result).toContain(scenario === 'session lost' ? 'previous session' : 'Cannot verify the original custom metadata columns');
        expect({ reads, writes }).toEqual({ reads: 1, writes: 0 });
    });
}

for (const initial of ['ordinary', 'invalid'] as const) {
    test(`an overwrite after a rejected ${initial} update rechecks concealed metadata after consent`, async ({ page }) => {
        const ordinary = makeChannel('metadata');
        ordinary.name = 'Missing JMS';
        let afterRejectReads = 0;
        const attempts: string[] = [];
        await mockEngine(page, {
            'GET /channels/metadata': () => initial === 'invalid' || attempts.length ? invalidMetadataPlaceholder : { channel: ordinary },
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                if (!attempts.length) return invalidMetadataSummary('SOURCE');
                return invalidMetadataSummary(++afterRejectReads === 1 ? 'LATE' : 'NEW');
            },
            'PUT /channels/metadata': (request: Request) => {
                attempts.push(new URL(request.url()).searchParams.get('override')!);
                return attempts.length > 1;
            },
        });
        await page.goto('/channels');
        const result = await page.evaluate(async replacement => {
            const { loadChannelForEdit, saveChannelModel } = await import(String('/core/channel-save.js'));
            const draft = await loadChannelForEdit('metadata');
            Object.assign(draft, replacement);
            const warnings: string[][] = [];
            try {
                await saveChannelModel(draft, {
                    userId: 1, confirmConflict: async () => true,
                    confirmMetaDataLoss: async (losses: { name: string }[]) => { warnings.push(losses.map(loss => loss.name)); return true; }
                });
            } catch (error: any) { return { error: error.message, warnings }; }
            return { error: '', warnings };
        }, ordinary);
        expect(result).toEqual({ error: expect.stringContaining('The saved channel changed'), warnings: [['LATE']] });
        expect(attempts).toEqual(['false']);
        expect(afterRejectReads).toBe(2);
    });
}

test('custom metadata warnings survive a classic-to-guided handoff, cancellation and a failed save', async ({ page }) => {
    let channel = makeChannel('metadata');
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/metadata': () => ({ channel }),
        'PUT /channels/metadata': (request: Request) => {
            if (++writes === 1) return { __status: 503, body: { error: 'Save unavailable' } };
            channel = request.postDataJSON().channel;
            return true;
        },
    });
    await page.goto('/channels/metadata/edit');
    await page.locator('input[value=SOURCE]').fill('ROUTE');
    await page.getByRole('button', { name: 'Open in Wizard', exact: true }).click();

    await save(page).click();
    const warning = lossWarning(page);
    await expect(warning).toContainText('SOURCE (STRING, removed)');
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes).toBe(0);

    await save(page).click();
    await warning.getByRole('button', { name: 'Save Anyway', exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('Save unavailable');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await save(page).click();
    await expect(warning).toContainText('SOURCE (STRING, removed)');
    await warning.getByRole('button', { name: 'Save Anyway', exact: true }).click();
    await expect.poll(() => writes).toBe(2);
    await expect(save(page)).toBeHidden();

    await page.locator('input[value=ROUTE]').fill('UNSAVED');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
    await revert(page);
    await expect(page.locator('input[value=ROUTE]')).toBeVisible();
    await page.locator('input[value=mirth_source]').fill('new_mapping');
    await save(page).click();
    await expect.poll(() => writes).toBe(3);
    await expect(warning).toHaveCount(0);
});

test('custom metadata warns for removed and retyped columns but Revert restores the saved schema', async ({ page }) => {
    const channel = makeChannel('metadata');
    channel.properties.metaDataColumns.metaDataColumn.push({ name: 'ARCHIVE', type: 'STRING', mappingName: 'mirth_archive' });
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/metadata': { channel },
        'PUT /channels/metadata': () => { writes++; return true; },
    });
    await page.goto('/channels/metadata/guided');
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    const fields = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Add column', exact: true }) });
    await fields.getByRole('combobox').first().selectOption('NUMBER');
    await fields.locator('button.btn-danger').nth(1).click();
    await save(page).click();
    const warning = lossWarning(page);
    await expect(warning).toContainText('SOURCE (STRING → NUMBER)');
    await expect(warning).toContainText('ARCHIVE (STRING, removed)');
    await warning.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes).toBe(0);

    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await revert(page);
    await expect(page.locator('input[value=ARCHIVE]')).toBeVisible();
    await expect(page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) })
        .getByRole('combobox').first()).toHaveValue('STRING');
});

test('empty metadata stays empty across guided handoff, failed readback and Revert', async ({ page }) => {
    const channel = makeChannel('empty');
    channel.properties.metaDataColumns = null;
    let writes = 0;
    await mockEngine(page, {
        'GET /channels/empty': () => writes ? { __status: 503 } : { channel },
        'PUT /channels/empty': () => { writes++; return true; },
    });
    await page.goto('/channels/empty/guided');
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await expect(page.getByText(/No custom columns/)).toBeVisible();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    const empty = page.getByText('No custom metadata columns', { exact: true });
    await expect(empty).toBeVisible();
    await page.locator('.view-body input').first().fill('Updated name');
    await save(page).click();
    await expect.poll(() => writes).toBe(1);
    await expect(save(page)).toBeHidden();
    const panel = page.locator('.panel').filter({ has: page.getByRole('button', { name: 'Revert', exact: true }) });
    await panel.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByTitle('Remove column', { exact: true })).toBeVisible();
    await revert(page);
    await expect(empty).toBeVisible();
});

test('Revert restores the initial metadata columns and mappings on a new channel', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    await page.getByRole('button', { name: 'New Channel', exact: true }).first().click();
    await page.getByText('Classic editor', { exact: true }).click();
    await page.locator('input[value=SOURCE]').fill('UNSAVED');
    await page.locator('input[value=mirth_type]').fill('new_mapping');
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();

    await revert(page);
    await expect(page.locator('input[value=SOURCE]')).toBeVisible();
    await expect(page.locator('input[value=TYPE]')).toBeVisible();
    await expect(page.locator('input[value=mirth_type]')).toBeVisible();
});
