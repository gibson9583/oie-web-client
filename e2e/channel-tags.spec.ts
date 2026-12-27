import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import { ENGINE_TAGS_XML, taggedChannel } from './channel-tags-fixture.js';

for (const surface of ['edit', 'guided']) {
    for (const origin of ['server-and-export', 'export-only']) {
        test(`${surface}: numeric tags from ${origin} retain names, IDs and membership across saves`, async ({ page }) => {
            const id = 'numeric-tags';
            let channel = makeChannel(id);
            const tags = [
                { id: 'tag-123', name: 123, channelIds: { string: [id, 'other-channel'] } },
                { id: 'tag-zero', name: 0, channelIds: { string: [id] } },
                { id: 'tag-leading', name: '00123', channelIds: { string: [id] } },
                { id: 'tag-text', name: 'production', channelIds: { string: [id] } },
            ].map(tag => ({ ...tag, name: origin === 'export-only' ? String(tag.name) : tag.name }));
            channel.exportData = { ...channel.exportData, channelTags: { channelTag: structuredClone(tags) } };
            const writes: any[] = [];
            await mockEngine(page, {
                'GET /channels/numeric-tags': () => ({ channel }),
                'GET /server/channelTags': { set: { channelTag: origin === 'export-only' ? [] : tags } },
                'PUT /channels/numeric-tags': (req: any) => {
                    channel = req.postDataJSON().channel;
                    writes.push(structuredClone(channel));
                    return true;
                },
            });
            const errors: string[] = [];
            page.on('pageerror', error => errors.push(error.message));
            const save = async (expectedWrites: number) => {
                await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
                if (surface === 'guided') {
                    // The wizard returns to Channels. Wait for its list reads before navigating again.
                    await expect(page).toHaveURL(/\/channels$/);
                    await expect(page.getByRole('gridcell', { name: 'Demo Started', exact: true })).toBeVisible();
                }
                await expect.poll(() => writes.length).toBe(expectedWrites);
            };
            await page.goto(`/channels/${id}/${surface}`);
            await page.locator('.view-body input').first().fill('Numeric tags edited');
            if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
            await expect(page.getByTitle('Remove tag')).toHaveCount(4);
            // Numeric server and stringified exported names refer to the same tag.
            await page.getByTitle('Remove tag').locator('..').filter({ hasText: /^\s*123/ }).getByTitle('Remove tag').click();
            await expect(page.getByTitle('Remove tag')).toHaveCount(3);
            const input = page.getByPlaceholder('Add tag…');
            await input.fill('123');
            await input.press('Enter');
            // WebKit commits a native input change on blur rather than Enter.
            await input.blur();
            await expect(page.getByTitle('Remove tag')).toHaveCount(4);
            await save(1);
            const assertTags = (saved: any) => {
                const result = saved.exportData.channelTags.channelTag;
                expect(result).toHaveLength(4);
                expect(result.map((t: any) => t.name).sort()).toEqual(['0', '00123', '123', 'production']);
                const numeric = result.find((t: any) => t.name === '123');
                expect(numeric.id).toBe('tag-123');
                expect([...numeric.channelIds.string].sort()).toEqual([id, 'other-channel']);
                expect(result.find((t: any) => t.name === '0').id).toBe('tag-zero');
            };
            assertTags(writes[0]);
            // A subsequent edit/save must not duplicate or detach normalized tags.
            await page.goto(`/channels/${id}/${surface}`);
            await page.locator('.view-body input').first().fill('Numeric tags saved again');
            if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
            await expect(page.getByTitle('Remove tag')).toHaveCount(4);
            await save(2);
            assertTags(writes[1]);
            expect(errors).toEqual([]);
        });
    }
}

for (const surface of ['edit', 'guided']) {
    test(`${surface}: Channel View preserves and adds tags without Tags View permission`, async ({ page }) => {
        let channel = taggedChannel();
        const writes: any[] = [];
        let detailReads = 0;
        await mockEngine(page, {
            'GET /channels/xml-tags': () => { detailReads++; return { channel }; },
            'GET /server/channelTags': { __status: 403 },
            'PUT /channels/xml-tags': (req: any) => { channel = req.postDataJSON().channel; writes.push(channel); return true; }
        });
        await page.goto(`/channels/xml-tags/${surface}`);
        if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
        await expect(page.getByTitle('Remove tag')).toHaveCount(2);
        expect(detailReads).toBe(1);
        const input = page.getByPlaceholder('Add tag…');
        await input.fill('1e5');
        await input.press('Enter');
        await input.blur();
        await expect(page.getByTitle('Remove tag')).toHaveCount(3);
        if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Basics' }).click();
        await page.locator('.view-body input').first().fill('Tags preserved');
        // A different administrator renamed an assigned tag after this editor opened.
        channel.exportData.channelTags.channelTag[1].name = 'renamed-tag';
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await page.getByRole('dialog', { name: 'Channel Modified' }).getByRole('button', { name: 'Overwrite' }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].exportData.channelTags.channelTag.map((tag: any) => tag.name)).toEqual(['-0', 'renamed-tag', '1e5']);
    });

    test(`${surface}: unverifiable tags block save and retain edits for retry ("<set><channelTag>")`, async ({ page }) => {
        let channel = taggedChannel();
        let failing = false;
        const writes: any[] = [];
        await mockEngine(page, {
            'GET /channels/xml-tags': () => failing
                ? '<set><channelTag>' : { channel },
            'GET /server/channelTags': () => failing ? { __status: 503 } : ENGINE_TAGS_XML,
            'PUT /channels/xml-tags': (req: any) => { channel = req.postDataJSON().channel; writes.push(channel); return true; }
        });
        await page.goto(`/channels/xml-tags/${surface}`);
        await page.locator('.view-body input').first().fill('Retained tag edit');
        failing = true;
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toBeVisible();
        expect(writes).toHaveLength(0);
        await expect(page.locator('.view-body input').first()).toHaveValue('Retained tag edit');
        await error.getByRole('button', { name: 'Close', exact: true }).last().click();
        failing = false;
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].exportData.channelTags.channelTag.map((tag: any) => tag.name)).toEqual(['-0', 'null']);
    });
}

test('tag API rejects invalid XML instead of returning an empty set ("<set><channelTag>")', async ({ page }) => {
    await mockEngine(page, { 'GET /server/channelTags': '<set><channelTag>' });
    await page.goto('/settings?tab=tags');
    await expect(page.getByText(/Failed to load tags:/).first()).toBeVisible();
});
