import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';
import type { Page, Request } from '@playwright/test';

async function openSourceFilter(page: Page) {
    await page.getByRole('tab', { name: 'Source', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Filter', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Back to Channel', exact: true })).toBeVisible();
}

async function backToSummary(page: Page) {
    await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
    await page.getByRole('tab', { name: 'Summary', exact: true }).click();
}

async function saveChannelTags(page: Page, channelId: string, button = 'Save Changes') {
    const write = page.waitForRequest(request =>
        request.method() === 'PUT' && new URL(request.url()).pathname === `/api/channels/${channelId}`);
    await page.getByRole('button', { name: button, exact: true }).click();
    return (await write).postDataJSON().channel.exportData.channelTags;
}

test('a tag read from before Back to Channel cannot undo a later tag removal', async ({ page }) => {
    const channel = makeChannel('tag-read-order');
    const tag = { id: 'production', name: 'Production', channelIds: { string: [channel.id] } };
    channel.exportData = { channelTags: { channelTag: [tag] } };
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let originalRead: Request | undefined;
    const summary = page.getByRole('tab', { name: 'Summary', exact: true });
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: { channel },
        'GET /server/channelTags': async (request: Request) => {
            // The channel load also reads tag names before mounting Summary.
            if (!originalRead && await summary.count()) {
                originalRead = request;
                await pending;
            }
            return { set: { channelTag: [tag] } };
        }
    });
    try {
        await page.goto(`/channels/${channel.id}/edit`);
        await expect.poll(() => !!originalRead).toBe(true);
        await openSourceFilter(page);
        await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
        await summary.click();
        const chip = page.getByTitle('Remove tag');
        await chip.click();
        release();
        await (await originalRead!.response())?.finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.getByRole('tabpanel').locator('textarea').fill('Removed Production');
        await expect(chip).toHaveCount(0);
        expect(await saveChannelTags(page, channel.id)).toBe('');
    } finally {
        release();
    }
});

for (const [saveIn, button] of [['channel editor', 'Save Changes'], ['source filter', 'Save Channel']]) {
    test(`Back to Channel retains a local tag removal alongside updated Settings assignments on save in the ${saveIn}`, async ({ page }) => {
        const channel = makeChannel('tag-membership-changes');
        const tag = (name: string, assigned = true) => ({
            id: name.toLowerCase(), name, channelIds: assigned ? { string: [channel.id] } : ''
        });
        let tags = [tag('Local'), tag('Retired'), tag('Production', false)];
        await mockEngine(page, {
            'GET /server/channelTags': () => ({ set: { channelTag: tags } }),
            [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
                metadata: { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' } },
                channelTags: { channelTag: tags.filter(t => t.channelIds) }
            } } })
        });
        await page.goto(`/channels/${channel.id}/edit`);
        const chips = page.getByTitle('Remove tag').locator('..');
        await chips.filter({ hasText: 'Local' }).getByTitle('Remove tag').click();
        await openSourceFilter(page);
        // Settings writes the global tag set independently of the channel's last saver.
        tags = [tag('Local'), tag('Retired', false), tag('Production')];
        await backToSummary(page);
        await expect(chips).toHaveCount(1);
        await expect(chips).toContainText('Production');
        if (saveIn === 'source filter') await openSourceFilter(page);
        const saved = await saveChannelTags(page, channel.id, button);
        expect(saved.channelTag).toEqual([expect.objectContaining(tag('Production'))]);
    });
}

test('saving after Back to Channel preserves a tag deletion between the channel and catalog reads', async ({ page }) => {
    const channel = makeChannel('tag-deleted-during-save');
    const tag = { id: 'retired', name: 'Retired', channelIds: { string: [channel.id, 'another-channel'] } };
    let catalog: 'empty' | 'assigned' | 'deleted' = 'empty';
    let readDeletedCatalog = false;
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: () => {
            const channelTags = catalog === 'assigned' ? { channelTag: tag } : null;
            if (catalog === 'assigned') {
                // Settings deletes the tag globally just after this channel snapshot.
                catalog = 'deleted';
            }
            return { channel: { ...channel, exportData: {
                metadata: { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' } },
                channelTags
            } } };
        },
        'GET /server/channelTags': () => {
            if (catalog === 'deleted') readDeletedCatalog = true;
            return { set: { channelTag: catalog === 'assigned' ? [tag] : [] } };
        }
    });

    await page.goto(`/channels/${channel.id}/edit`);
    await page.getByRole('tabpanel').locator('textarea').fill('Changed description only');
    await openSourceFilter(page);
    await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Source', selected: true })).toBeVisible();

    catalog = 'assigned';
    const write = page.waitForRequest(request =>
        request.method() === 'PUT' && new URL(request.url()).pathname === `/api/channels/${channel.id}`);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    const saved = (await write).postDataJSON().channel;
    expect(readDeletedCatalog).toBe(true);
    expect(saved.description).toBe('Changed description only');
    expect(saved.exportData.channelTags?.channelTag ?? []).toEqual([]);
});

test('Back to Channel keeps explicit tag changes when Settings temporarily makes the same changes', async ({ page }) => {
    const channel = makeChannel('tag-membership-intent');
    let settingsMatchDraft = false;
    const ids = { string: channel.id };
    const tags = () => [
        { id: 'old', name: 'Old', channelIds: settingsMatchDraft ? '' : ids },
        { id: 'new', name: 'New', channelIds: settingsMatchDraft ? ids : '' }
    ];
    await mockEngine(page, {
        'GET /server/channelTags': () => ({ set: { channelTag: tags() } }),
        [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
            channelTags: { channelTag: tags().find(tag => tag.channelIds) }
        } } })
    });

    await page.goto(`/channels/${channel.id}/edit`);
    const chips = page.getByTitle('Remove tag').locator('..');
    await chips.filter({ hasText: 'Old' }).getByTitle('Remove tag').click();
    const input = page.getByPlaceholder('Add tag…');
    await input.fill('New');
    await input.blur();
    await openSourceFilter(page);
    settingsMatchDraft = true;
    await backToSummary(page);
    await expect(chips).toHaveText([/New/]);

    settingsMatchDraft = false;
    const saved = await saveChannelTags(page, channel.id);
    expect(saved.channelTag.map((tag: { id: string }) => tag.id)).toEqual(['new']);
});

test('a failed global lookup on return retains distinct tag IDs until their names can be refreshed', async ({ page }) => {
    const channel = makeChannel('tag-rename-fallback');
    let renamed = false;
    let globalAvailable = true;
    const assigned = () => ({ id: 'assigned', name: renamed ? 'OnCall' : 'Night', channelIds: { string: channel.id } });
    const selected = () => ({ id: 'selected', name: renamed ? 'Day' : 'OnCall', channelIds: { string: 'other' } });
    await mockEngine(page, {
        'GET /server/channelTags': () => globalAvailable
            ? { set: { channelTag: [assigned(), selected()] } } : { __status: 503 },
        [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
            metadata: { enabled: true, userId: 1 }, channelTags: { channelTag: assigned() }
        } } })
    });

    await page.goto(`/channels/${channel.id}/edit`);
    const input = page.getByPlaceholder('Add tag…');
    await input.fill('OnCall');
    await input.blur();
    await openSourceFilter(page);
    renamed = true;
    globalAvailable = false;
    await backToSummary(page);
    await expect(page.getByTitle('Remove tag')).toHaveCount(2);

    globalAvailable = true;
    const saved = await saveChannelTags(page, channel.id);
    expect(saved.channelTag.map((tag: { id: string; name: string }) => [tag.id, tag.name]).sort())
        .toEqual([['assigned', 'OnCall'], ['selected', 'Day']]);
});

test('a reselected tag with an unverifiable identity stays unsaved until its current name can be read', async ({ page }) => {
    let channel = makeChannel('reselected-tag');
    channel.exportData = { metadata: { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' } } };
    const original = { id: 'tag-a', name: 'Production', channelIds: { string: [channel.id] } };
    let catalog = [original];
    let unavailable = false;
    const writes: Array<{ id: string; name: string }[]> = [];
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
            ...channel.exportData,
            channelTags: { channelTag: catalog.filter(tag => tag.channelIds.string.includes(channel.id)) }
        } } }),
        'GET /server/channelTags': () => unavailable ? { __status: 503 } : { set: { channelTag: catalog } },
        [`PUT /channels/${channel.id}`]: (request: Request) => {
            channel = request.postDataJSON().channel;
            const submitted = channel.exportData.channelTags?.channelTag ?? [];
            writes.push(submitted);
            return true;
        }
    });

    await page.goto(`/channels/${channel.id}/edit`);
    const chip = page.getByTitle('Remove tag').locator('..');
    await expect(chip).toContainText('Production');
    await openSourceFilter(page);
    catalog = [{ ...original, channelIds: { string: [] } }];
    await backToSummary(page);
    const input = page.getByPlaceholder('Add tag…');
    await expect(input).toBeVisible();
    await expect(chip).toHaveCount(0);
    await input.fill('Production');
    await input.blur();
    await expect(chip).toContainText('Production');

    // Settings renames the selected tag and gives its old name to a different ID.
    catalog = [{ ...catalog[0], name: 'Archive' }, { ...catalog[0], id: 'tag-b' }];
    unavailable = true;
    const save = page.getByRole('button', { name: 'Save Changes', exact: true });
    await save.click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText(/verif.*tag|tag.*verif/i);
    expect(writes).toHaveLength(0);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(chip).toContainText('Production');

    unavailable = false;
    await save.click();
    await expect(save).toHaveCount(0);
    expect(writes).toEqual([[expect.objectContaining({ id: original.id, name: 'Archive' })]]);
});

test('an assignment that reuses a renamed tag’s old name survives Back to Channel and save', async ({ page }) => {
    const channel = makeChannel('reused-tag-name');
    const original = { id: 'original', name: 'Production', channelIds: { string: channel.id } };
    const replacement = { ...original, id: 'replacement' };
    let tags = [original];
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
            metadata: { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' } },
            channelTags: { channelTag: tags.length === 1 ? tags[0] : tags }
        } } }),
        'GET /server/channelTags': () => ({ set: { channelTag: tags } })
    });
    await page.goto(`/channels/${channel.id}/edit`);
    await expect(page.getByTitle('Remove tag')).toHaveCount(1);
    await page.getByRole('tabpanel').locator('textarea').fill('Updated description');
    await openSourceFilter(page);
    tags = [{ ...original, name: 'Legacy' }, replacement];
    await backToSummary(page);
    const chips = page.getByTitle('Remove tag').locator('..');
    await expect(chips).toHaveText([/Legacy/, /Production/]);
    const saved = await saveChannelTags(page, channel.id);
    expect(saved.channelTag.map(({ id }: { id: string }) => id).sort()).toEqual(['original', 'replacement']);
});

for (const tagsView of [true, false]) {
    const scenario = tagsView ? 'with Tags View' : 'after a Settings rename without Tags View';
    test(`removing a tag matched by name survives Back to Channel ${scenario}`, async ({ page }) => {
        let channel = makeChannel('tag-canonical-name');
        const tag = { id: 'production-id', name: 'Production', channelIds: { string: ['other-channel'] } };
        channel.exportData = { channelTags: '' };
        await mockEngine(page, {
            [`GET /channels/${channel.id}`]: () => ({ channel }),
            'GET /server/channelTags': () => tagsView ? { set: { channelTag: tag } } : { __status: 403 },
            [`PUT /channels/${channel.id}`]: (request: Request) => {
                channel = request.postDataJSON().channel;
                // DefaultChannelController retains the existing server tag's ID and name.
                const submitted = channel.exportData.channelTags.channelTag ?? [];
                const assigned = submitted.some((t: { id: string; name: string }) =>
                    t.id === tag.id || t.name.toLowerCase() === tag.name.toLowerCase());
                tag.channelIds.string = assigned ? ['other-channel', channel.id] : ['other-channel'];
                channel.exportData.channelTags = assigned ? { channelTag: tag } : '';
                return true;
            }
        });
        await page.goto(`/channels/${channel.id}/edit`);
        const input = page.getByPlaceholder('Add tag…');
        await input.fill('production');
        await input.blur();
        const first = await saveChannelTags(page, channel.id);
        if (!tagsView) expect(first.channelTag[0].id).not.toBe(tag.id);
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
        expect(tag.channelIds.string).toContain(channel.id);
        if (!tagsView) tag.name = 'Live';
        await page.getByTitle('Remove tag').click();
        await openSourceFilter(page);
        await backToSummary(page);
        await expect(input).toBeVisible();
        await expect(page.getByTitle('Remove tag')).toHaveCount(0);
        expect(await saveChannelTags(page, channel.id)).toBe('');
    });
}

for (const sameUser of [true, false]) {
    test(`a conflict retry keeps current tag assignments ${sameUser ? 'for the same user' : 'after confirming overwrite'}`, async ({ page }) => {
        let channel = makeChannel('tag-save-conflict');
        const tag = (name: string) => ({ id: name, name, channelIds: { string: channel.id } });
        let tags = [tag('Remove')];
        let metadata = { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' } };
        const attempts: Array<{ override: string | null; names: string[] }> = [];
        await mockEngine(page, {
            [`GET /channels/${channel.id}`]: () => ({ channel: { ...channel, exportData: {
                metadata, channelTags: { channelTag: tags }
            } } }),
            'GET /server/channelTags': () => ({ set: { channelTag: tags } }),
            [`PUT /channels/${channel.id}`]: (request: Request) => {
                const submitted = request.postDataJSON().channel;
                const submittedTags = submitted.exportData.channelTags?.channelTag ?? [];
                attempts.push({ override: new URL(request.url()).searchParams.get('override'),
                    names: submittedTags.map((t: { name: string }) => t.name).sort() });
                if (attempts.length > 1) {
                    channel = submitted;
                    tags = submittedTags;
                    metadata = submitted.exportData.metadata;
                    return true;
                }
                // An intervening content edit and newer timestamp make OIE reject the first PUT.
                channel.description = 'Updated in the other tab';
                tags.push(tag('Concurrent'));
                channel.revision++;
                metadata = { ...metadata, userId: sameUser ? 1 : 2, lastModified: { time: Date.now(), timezone: 'UTC' } };
                return false;
            }
        });
        await page.goto(`/channels/${channel.id}/edit`);
        await page.getByTitle('Remove tag').click();
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        if (!sameUser) {
            const conflict = page.getByRole('dialog', { name: 'Channel Modified', exact: true });
            await expect(conflict).toBeVisible();
            tags.push(tag('During prompt'));
            await conflict.getByRole('button', { name: 'Overwrite', exact: true }).click();
        }
        await expect.poll(() => attempts).toEqual([
            { override: 'false', names: [] },
            { override: 'true', names: sameUser ? ['Concurrent'] : ['Concurrent', 'During prompt'] }
        ]);
        await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toHaveCount(0);
    });
}

async function addWizardDependency(page: Page) {
    await page.locator('.wiz-step', { hasText: 'Dependencies' }).click();
    await page.getByRole('tab', { name: 'Deploy/Start Dependencies', exact: true }).click();
    await page.getByRole('button', { name: 'Add channel', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Prerequisite', { exact: true }).click();
    await dialog.getByRole('button', { name: /^Add/ }).click();
}

const dependencyNames = { map: { entry: { string: ['root', 'Prerequisite'] } } };

test('viewing a singleton tag before a dependency-only wizard save sends no channel write', async ({ page }) => {
    const channel = makeChannel('tag-dependency-only');
    const tag = { id: 'production', name: 'Production', channelIds: { string: channel.id } };
    // OIE exports one member as an object and one channel ID as a scalar.
    channel.properties.metaDataColumns = { metaDataColumn: channel.properties.metaDataColumns.metaDataColumn[0] };
    channel.exportData = { metadata: { enabled: true, userId: 1, lastModified: { time: 1700000000000, timezone: 'UTC' },
        pruningSettings: { pruneMetaDataDays: 30 } }, channelTags: { channelTag: tag } };
    let channelWrites = 0;
    let graph: Array<{ dependentId: string; dependencyId: string }> = [];
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: { channel },
        [`PUT /channels/${channel.id}`]: () => { channelWrites++; return true; },
        'GET /server/channelTags': { set: { channelTag: tag } },
        'GET /channels/idsAndNames': dependencyNames,
        'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
        'PUT /server/channelDependencies': (request: Request) => { graph = request.postDataJSON().set.channelDependency; return ''; }
    });
    await page.goto(`/channels/${channel.id}/guided`);
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await expect(page.getByTitle('Remove tag').locator('..')).toContainText('Production');
    await addWizardDependency(page);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => graph).toEqual([{ dependentId: channel.id, dependencyId: 'root' }]);
    expect(channelWrites).toBe(0);
});

for (const readback of ['available', 'unavailable']) {
    test(`reopening Summary after a dependency failure retries only the remaining dependency write (readback ${readback})`, async ({ page }) => {
        let channel = makeChannel('tag-partial-save');
        let assignedTag: { id: string; name: string; channelIds: { string: string }; backgroundColor: Record<string, number> } | undefined;
        const settingsTag = { id: 'ops', name: 'Operations', channelIds: { string: channel.id } };
        let settingsAssigned = false;
        const savedTags = () => {
            if (!assignedTag) return null;
            return { channelTag: settingsAssigned ? [assignedTag, settingsTag] : assignedTag };
        };
        let channelWrites = 0, graphAttempts = 0, readbackFailures = 0;
        let graph: Array<{ dependentId: string; dependencyId: string }> = [];
        await mockEngine(page, {
            [`GET /channels/${channel.id}`]: () => {
                if (readback === 'unavailable' && channelWrites === 1 && readbackFailures === 0) {
                    readbackFailures++;
                    return { __status: 503, body: 'Channel readback unavailable' };
                }
                return { channel: { ...channel, exportData: { ...channel.exportData,
                    channelTags: savedTags() } } };
            },
            'GET /server/channelTags': () => ({ set: savedTags() }),
            'GET /channels/idsAndNames': dependencyNames,
            'GET /server/channelDependencies': () => ({ set: { channelDependency: graph } }),
            [`PUT /channels/${channel.id}`]: (request: Request) => {
                channelWrites++;
                // OIE retains the revision for a tag-only edit.
                channel = { ...request.postDataJSON().channel, revision: channel.revision };
                const { id, name, backgroundColor } = channel.exportData.channelTags.channelTag[0];
                assignedTag = { id, name, channelIds: { string: channel.id }, backgroundColor };
                return true;
            },
            'PUT /server/channelDependencies': (request: Request) => {
                if (++graphAttempts === 1) return { __status: 503, body: 'Unavailable' };
                graph = request.postDataJSON().set.channelDependency;
                return '';
            }
        });
        await page.goto(`/channels/${channel.id}/guided`);
        await addWizardDependency(page);
        await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
        const input = page.getByPlaceholder('Add tag…');
        await input.fill('Production');
        await input.blur();
        const save = page.getByRole('button', { name: 'Save Changes', exact: true });
        await save.click();
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        await expect(error).toBeVisible();
        expect(channelWrites).toBe(1);
        await error.getByRole('button', { name: 'Close', exact: true }).last().click();
        // A Settings assignment does not advance the channel's modification timestamp.
        settingsAssigned = true;
        await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
        await page.getByRole('tab', { name: 'Summary', exact: true }).click();
        const chips = page.getByTitle('Remove tag').locator('..');
        await expect(chips.filter({ hasText: 'Production' })).toBeVisible();
        await expect(chips.filter({ hasText: 'Operations' })).toBeVisible();
        await save.click();
        await expect(save).toHaveCount(0);
        expect(graph).toEqual([{ dependentId: channel.id, dependencyId: 'root' }]);
        expect(graphAttempts).toBe(2);
        expect(readbackFailures).toBe(readback === 'unavailable' ? 1 : 0);
        expect(channelWrites).toBe(1);
    });
}

test('a new channel keeps an unsaved tag when the global tag read fails and recovers between returns', async ({ page }) => {
    let unavailable = false;
    await mockEngine(page, {
        'GET /server/channelTags': () => unavailable ? { __status: 503 } : { set: '' }
    });
    await page.goto('/channels');
    await page.getByRole('button', { name: 'New Channel', exact: true }).click();
    await page.getByRole('dialog', { name: 'New Channel', exact: true }).getByText('Classic editor', { exact: true }).click();
    const input = page.getByPlaceholder('Add tag…');
    await input.fill('Testing');
    await input.blur();
    const chip = page.getByTitle('Remove tag').locator('..');
    await expect(chip).toHaveText(/Testing/);
    for (const failRead of [true, false]) {
        await openSourceFilter(page);
        unavailable = failRead;
        await backToSummary(page);
        await expect(chip).toHaveText(/Testing/);
    }
});

test('a wizard tag removal survives a classic filter round trip without Tags View', async ({ page }) => {
    const channel = makeChannel('tag-wizard-handoff');
    const tag = { id: 'production-id', name: 'Production', channelIds: { string: [channel.id] } };
    channel.exportData = { channelTags: { channelTag: [tag] } };
    await mockEngine(page, {
        [`GET /channels/${channel.id}`]: { channel },
        'GET /server/channelTags': { __status: 403 }
    });
    await page.goto(`/channels/${channel.id}/guided`);
    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await page.getByTitle('Remove tag').click();
    await page.getByRole('button', { name: 'Classic editor', exact: true }).click();
    await expect(page.getByPlaceholder('Add tag…')).toBeVisible();
    await expect(page.getByTitle('Remove tag')).toHaveCount(0);
    await page.getByRole('tabpanel').locator('textarea').fill('Updated description');
    await openSourceFilter(page);
    await page.getByRole('button', { name: 'Back to Channel', exact: true }).click();
    expect(await saveChannelTags(page, channel.id)).toBe('');
});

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
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => writes.length).toBe(1);
            const assertTags = (saved: any) => {
                const result = saved.exportData.channelTags.channelTag;
                expect(result).toHaveLength(4);
                expect(result.map((t: any) => t.name).sort()).toEqual(['0', '00123', '123', 'production']);
                const numeric = result.find((t: any) => t.name === '123');
                expect(numeric.id).toBe('tag-123');
                expect(numeric.channelIds.string).toEqual([id]);
                expect(result.find((t: any) => t.name === '0').id).toBe('tag-zero');
            };
            assertTags(writes[0]);
            // A subsequent edit/save must not duplicate or detach normalized tags.
            await page.goto(`/channels/${id}/${surface}`);
            await page.locator('.view-body input').first().fill('Numeric tags saved again');
            if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
            await expect(page.getByTitle('Remove tag')).toHaveCount(4);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
            await expect.poll(() => writes.length).toBe(2);
            assertTags(writes[1]);
            expect(errors).toEqual([]);
        });
    }
}

const ENGINE_TAGS_XML = `<set>
  <channelTag><id>tag-zero</id><name>0</name><channelIds><string>other-channel</string></channelIds></channelTag>
  <channelTag><id>tag-negzero</id><name>-0</name><channelIds><string>xml-tags</string></channelIds>
    <backgroundColor><red>10</red><green>20</green><blue>30</blue><alpha>255</alpha></backgroundColor></channelTag>
  <channelTag><id>tag-null</id><name>null</name><channelIds><string>xml-tags</string></channelIds></channelTag>
  <channelTag><id>tag-exp</id><name>1e5</name><channelIds/></channelTag>
  <channelTag><id>tag-long</id><name>12345678901234567890</name><channelIds/></channelTag>
  <channelTag><id>tag-leading</id><name>00123</name><channelIds/></channelTag>
</set>`;

test('Settings lists engine tag names exactly as stored', async ({ page }) => {
    await mockEngine(page, { 'GET /server/channelTags': ENGINE_TAGS_XML });
    await page.goto('/settings?tab=tags');
    const names = page.locator('table tbody tr td:nth-child(2)');
    await expect(names).toHaveCount(6);
    expect((await names.allTextContents()).map(name => name.trim()).sort())
        .toEqual(['-0', '0', '00123', '12345678901234567890', '1e5', 'null']);
});

for (const surface of ['edit', 'guided']) {
    test(`${surface}: tags the engine's JSON coerces keep their names and never cross-attach`, async ({ page }) => {
        const id = 'xml-tags';
        let channel = makeChannel(id);
        // The channel's own JSON carries the engine's coerced names: "-0" -> 0, "null" -> null.
        channel.exportData = { ...channel.exportData, channelTags: { channelTag: [
            { id: 'tag-negzero', name: 0, channelIds: { string: [id] } },
            { id: 'tag-null', name: null, channelIds: { string: [id] } }
        ] } };
        const writes: any[] = [];
        await mockEngine(page, {
            'GET /channels/xml-tags': () => ({ channel }),
            'GET /server/channelTags': ENGINE_TAGS_XML,
            'PUT /channels/xml-tags': (req: any) => {
                channel = req.postDataJSON().channel;
                writes.push(structuredClone(channel));
                return true;
            },
        });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`/channels/${id}/${surface}`);
        await page.locator('.view-body input').first().fill('XML tags edited');
        if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
        const chips = page.getByTitle('Remove tag').locator('..');
        await expect(chips).toHaveCount(2);
        await expect(chips.filter({ hasText: /^\s*-0/ })).toHaveCount(1);
        await expect(chips.filter({ hasText: /^\s*null/ })).toHaveCount(1);
        if (surface === 'guided') {
            await page.locator('.wiz-step', { hasText: 'Review' }).click();
            await expect(page.getByText('Tags', { exact: true }).locator('..')).toContainText('-0, null');
        }
        await page.getByRole('button', { name: 'Save Changes', exact: true }).first().click();
        await expect.poll(() => writes.length).toBe(1);
        const saved = writes[0].exportData.channelTags.channelTag;
        expect(saved.map((t: any) => [t.id, t.name]).sort()).toEqual([['tag-negzero', '-0'], ['tag-null', 'null']]);
        expect(errors).toEqual([]);
    });
}

const CHANNEL_TAGS_XML = `<channel><id>xml-tags</id><exportData><channelTags>
  <channelTag><id>tag-negzero</id><name>-0</name><channelIds><string>xml-tags</string></channelIds></channelTag>
  <channelTag><id>tag-null</id><name>null</name><channelIds><string>xml-tags</string></channelIds></channelTag>
</channelTags></exportData></channel>`;

function taggedChannel() {
    const channel = makeChannel('xml-tags');
    channel.exportData = { ...channel.exportData, channelTags: { channelTag: [
        { id: 'tag-negzero', name: 0, channelIds: { string: ['xml-tags'] } },
        { id: 'tag-null', name: null, channelIds: { string: ['xml-tags'] } }
    ] } };
    return channel;
}

for (const surface of ['edit', 'guided']) {
    test(`${surface}: Channel View preserves and adds tags without Tags View permission`, async ({ page }) => {
        let channel = taggedChannel();
        const writes: any[] = [];
        await mockEngine(page, {
            'GET /channels/xml-tags': (req: any) => req.headers().accept === 'application/xml' ? CHANNEL_TAGS_XML : { channel },
            'GET /server/channelTags': { __status: 403 },
            'PUT /channels/xml-tags': (req: any) => { channel = req.postDataJSON().channel; writes.push(channel); return true; }
        });
        await page.goto(`/channels/xml-tags/${surface}`);
        if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
        await expect(page.getByTitle('Remove tag')).toHaveCount(2);
        const input = page.getByPlaceholder('Add tag…');
        await input.fill('1e5');
        await input.press('Enter');
        await input.blur();
        await expect(page.getByTitle('Remove tag')).toHaveCount(3);
        if (surface === 'guided') await page.locator('.wiz-step', { hasText: 'Basics' }).click();
        await page.locator('.view-body input').first().fill('Tags preserved');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => writes.length).toBe(1);
        expect(writes[0].exportData.channelTags.channelTag.map((tag: any) => tag.name)).toEqual(['-0', 'null', '1e5']);
    });

    for (const failure of [403, 503, '', '<error/>', '<set><channelTag>']) {
        test(`${surface}: unverifiable tags block save and retain edits for retry (${JSON.stringify(failure)})`, async ({ page }) => {
            let channel = taggedChannel();
            let failing = false;
            const writes: any[] = [];
            await mockEngine(page, {
                'GET /channels/xml-tags': (req: any) => req.headers().accept === 'application/xml'
                    ? (failing ? (typeof failure === 'number' ? { __status: failure } : failure) : CHANNEL_TAGS_XML) : { channel },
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
}

for (const xml of ['', '<error/>', '<set><channelTag>', '<set><channelTag><id>missing-name</id></channelTag></set>',
    '<set><channelTag><id>duplicate</id><name>a</name></channelTag><channelTag><id>duplicate</id><name>b</name></channelTag></set>']) {
    test(`tag API rejects invalid XML instead of returning an empty set (${JSON.stringify(xml)})`, async ({ page }) => {
        await mockEngine(page, { 'GET /server/channelTags': xml });
        await page.goto('/settings?tab=tags');
        await expect(page.getByText(/Failed to load tags:/).first()).toBeVisible();
    });
}

test('channel tag fallback rejects XML belonging to another channel', async ({ page }) => {
    await mockEngine(page, { 'GET /channels/xml-tags': CHANNEL_TAGS_XML.replace('<id>xml-tags</id>', '<id>other</id>') });
    await page.goto('/dashboard');
    const error = await page.evaluate(async () => {
        const { default: api } = await import(String('/core/api.js'));
        try { await api.channels.tags('xml-tags'); return null; } catch (e: any) { return e.message; }
    });
    expect(error).toBe('Engine returned invalid channel tag XML');
});

for (const lookup of ['tags', 'channel']) {
    test(`clone sends exact tag names (${lookup} lookup)`, async ({ page }) => {
        const channel = { ...taggedChannel(), name: 'Tagged channel' };
        const creates: any[] = [];
        await mockEngine(page, {
            'GET /channels': { list: { channel: [channel] } },
            'GET /channels/xml-tags': (req: any) => req.headers().accept === 'application/xml' ? CHANNEL_TAGS_XML : { channel },
            'GET /server/channelTags': lookup === 'tags' ? ENGINE_TAGS_XML : { __status: 403 },
            'POST /channels': (req: any) => { creates.push(req.postDataJSON().channel); return true; }
        });
        await page.goto('/channels');
        if (lookup === 'channel') {
            const error = page.getByRole('dialog', { name: 'Error', exact: true });
            await error.getByRole('button', { name: 'Close', exact: true }).last().click();
        }
        await page.getByText('Tagged channel', { exact: true }).click();
        await page.getByRole('button', { name: 'Clone Channel', exact: true }).click();
        await expect.poll(() => creates.length).toBe(1);
        expect(creates[0].id).not.toBe('xml-tags');
        expect(creates[0].exportData.channelTags.channelTag.map((tag: any) => [tag.id, tag.name]))
            .toEqual([['tag-negzero', '-0'], ['tag-null', 'null']]);
    });
}
