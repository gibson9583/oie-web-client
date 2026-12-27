import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const PAIR = 'org.apache.commons.lang3.tuple.ImmutablePair';
const pair = (left: string, right: string) => ({ left: { '@class': 'string', $: left }, right: { '@class': 'string', $: right } });
const surfaces = [
    { label: 'source', route: 'transformer/0', connector: 0, target: 'transformer' },
    { label: 'destination', route: 'transformer/1', connector: 1, target: 'transformer' },
    { label: 'response', route: 'response/1', connector: 1, target: 'responseTransformer' }
];

for (const type of ['mapper.MapperStep', 'messagebuilder.MessageBuilderStep']) {
    for (const surface of surfaces) {
        test(`${type} replacements in ${surface.label} survive editing, save and reload`, async ({ page }, testInfo) => {
            const id = 'replacement-edit';
            const className = `com.mirth.connect.plugins.${type}`;
            let channel = makeChannel(id);
            const connector = (c: any) => surface.connector === 0 ? c.sourceConnector : [c.destinationConnectors.connector].flat()[0];
            const element = {
                '@version': '4.6.0', name: 'Folder mapping', sequenceNumber: 0, enabled: true,
                ...(type.startsWith('mapper') ? { variable: 'folder', scope: 'CHANNEL' } : { messageSegment: "tmp['folder']" }),
                mapping: "'s3://bucket/sample'", defaultValue: '',
                replacements: { [PAIR]: [pair('"^s3://bucket/"', '"/SharedData/"'), pair('"sample$"', '"result"')] }
            };
            connector(channel)[surface.target].elements = { [className]: element };
            const written: any[] = [];
            await mockEngine(page, {
                [`GET /channels/${id}`]: () => ({ channel }),
                [`PUT /channels/${id}`]: (request: any) => {
                    channel = request.postDataJSON().channel;
                    written.push(structuredClone(channel));
                    return true;
                }
            });
            const open = async () => {
                await page.goto(`/channels/${id}/${surface.route}`);
                await expect(page.getByRole('group', { name: 'String Replacement', exact: true })).toBeVisible();
            };
            await open();
            const group = page.getByRole('group', { name: 'String Replacement', exact: true });
            const regex = (index: number) => group.getByRole('textbox', { name: `Regular Expression ${index}`, exact: true });
            const replacement = (index: number) => group.getByRole('textbox', { name: `Replace With ${index}`, exact: true });
            await expect(regex(1)).toHaveValue('"^s3://bucket/"');
            await expect(replacement(2)).toHaveValue('"result"');
            await expect(group.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();

            // Selecting an editor and toggling Enabled must leave native pairs untouched.
            await page.locator('tr[data-path]').first().getByRole('checkbox').uncheck();
            await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
            await expect.poll(() => written.length).toBe(1);
            expect(connector(written[0])[surface.target].elements[className][0].replacements).toEqual(element.replacements);

            await replacement(1).fill('"/changed/"');
            await regex(2).focus();
            await group.getByRole('button', { name: 'Delete', exact: true }).click();
            await expect(regex(2)).toHaveCount(0);
            await group.getByRole('button', { name: 'New', exact: true }).click();
            await expect(regex(2)).toHaveValue('');
            await expect(replacement(2)).toHaveValue('');
            await regex(2).fill('"/changed/"');
            await replacement(2).fill('"/final/"');
            await group.getByRole('button', { name: 'New', exact: true }).click(); // Unfinished regex is omitted like Swing.
            await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
            await expect.poll(() => written.length).toBe(2);
            expect(connector(written[1])[surface.target].elements[className][0].replacements).toEqual({ [PAIR]: [
                pair('"^s3://bucket/"', '"/changed/"'), pair('"/changed/"', '"/final/"')
            ] });
            await open();
            await expect(regex(2)).toHaveValue('"/changed/"');
            await expect(replacement(2)).toHaveValue('"/final/"');
            await expect(regex(3)).toHaveCount(0);
            if (surface.label === 'source') {
                await page.screenshot({ path: testInfo.outputPath('replacements-desktop.png') });
                await page.getByRole('button', { name: 'Toggle light/dark mode', exact: true }).click();
                await regex(1).scrollIntoViewIfNeeded();
                await page.screenshot({ path: testInfo.outputPath('replacements-dark.png') });
                await page.getByRole('button', { name: 'Hide navigation', exact: true }).click();
                await page.setViewportSize({ width: 600, height: 900 });
                await regex(1).scrollIntoViewIfNeeded();
                await expect(regex(1)).toBeInViewport();
                await page.screenshot({ path: testInfo.outputPath('replacements-narrow.png') });
                await page.setViewportSize({ width: 1280, height: 720 });
            }
            // Deleting the final pair writes an empty collection, never null.
            for (let count = 2; count > 0; count--) {
                await regex(1).focus();
                await group.getByRole('button', { name: 'Delete', exact: true }).click();
            }
            await expect(group.getByText('No replacements — use New')).toBeVisible();
            await expect(group.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
            await page.getByRole('button', { name: 'Save Channel', exact: true }).click();
            await expect.poll(() => written.length).toBe(3);
            expect(connector(written[2])[surface.target].elements[className][0].replacements).toBe('');
        });
    }
}
