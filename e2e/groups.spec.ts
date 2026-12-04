import { readFile } from 'node:fs/promises';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

test('F01: failed group reads cannot submit an empty replacement', async ({ page }) => {
    let writes = 0;
    await mockEngine(page, {
        'GET /channelgroups': { __status: 503, body: { message: 'groups unavailable' } },
        'POST /channelgroups/_bulkUpdate': () => { writes++; return true; },
    });
    await page.goto('/channels');
    await page.getByRole('dialog', { name: 'Error', exact: true })
        .getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByRole('button', { name: 'New Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Group', exact: true });
    await dialog.locator('input').fill('New group');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('groups unavailable');
    expect(writes).toBe(0);
});

test('F01: concurrent additions are preserved and rejected writes never report success', async ({ page }) => {
    let reads = 0;
    let body = '';
    await mockEngine(page, {
        'GET /channelgroups': () => ({ list: { channelGroup: ++reads > 1 ?
            [{ id: 'other', name: 'Added elsewhere', revision: 1 }] : [] } }),
        'POST /channelgroups/_bulkUpdate': (req: any) => {
            expect(new URL(req.url()).searchParams.get('override')).toBe('false');
            body = req.postData();
            return false;
        },
    });
    await page.goto('/channels');
    await page.getByRole('button', { name: 'New Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Group', exact: true });
    await dialog.locator('input').fill('New group');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: 'No', exact: true }).click();
    expect(body).toContain('Added elsewhere');
    expect(body).toContain('New group');
    await expect(page.getByText('Created group New group', { exact: true })).toHaveCount(0);
});

test('F01: Swing overwrite choice preserves additions made while its prompt is open', async ({ page }) => {
    let groups: any[] = [], writes = 0;
    await mockEngine(page, {
        'GET /channelgroups': () => ({ list: { channelGroup: groups } }),
        'POST /channelgroups/_bulkUpdate': (req: any) => {
            writes++;
            expect(new URL(req.url()).searchParams.get('override')).toBe(writes === 1 ? 'false' : 'true');
            if (writes === 1) return false;
            expect(req.postData()).toContain('Added during prompt');
            return true;
        },
    });
    await page.goto('/channels');
    await page.getByRole('button', { name: 'New Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Group', exact: true });
    await dialog.locator('input').fill('New group');
    await dialog.getByRole('button', { name: 'OK', exact: true }).click();
    const conflict = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(conflict).toBeVisible();
    groups = [{ id: 'concurrent', name: 'Added during prompt', revision: 1 }];
    await conflict.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Created group New group', { exact: true })).toBeVisible();
    expect(writes).toBe(2);
});

test('a Swing group with separators in its description can be imported, reloaded and exported', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    const group = '<channelGroup version="4.6.0"><id>g-sep</id><name>0011</name><revision>1</revision>'
        + '<description>A&#x1f;B&#13;&#10;C&amp;#31;</description><channels/></channelGroup>';
    let inventory = '<list/>';
    let written = '';
    await mockEngine(page, {
        'GET /channelgroups': (request: any) => {
            expect(request.headers().accept).toContain('application/xml');
            return inventory;
        },
        'POST /channelgroups/_bulkUpdate': async (request: any) => {
            const form = await new Response(request.postDataBuffer(), {
                headers: { 'Content-Type': request.headers()['content-type'] }
            }).formData();
            const part = form.get('channelGroups') as Blob;
            expect(part.type).toBe('application/xml');
            written = await part.text();
            inventory = written.replace(/^<set>/, '<list>').replace(/<\/set>$/, '</list>');
            return true;
        }
    });
    await page.goto('/channels');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Group', exact: true }).click();
    await (await chooser).setFiles({ name: 'separators.xml', mimeType: 'application/xml', buffer: Buffer.from(group) });
    await expect.poll(() => written).toContain('<description>');
    expect(written).toContain('<description>A&#31;B&#13;&#10;C&amp;#31;</description>');
    await page.reload();
    await page.getByRole('gridcell', { name: '[0011]', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Group', exact: true }).click();
    const xml = await readFile((await (await download).path())!, 'utf8');
    expect(xml).toContain('<name>0011</name>');
    expect(xml).toContain('<description>A&#31;B&#13;\nC&amp;#31;</description>');
});


test('Export Group keeps the selected group rows when opened from their context menu', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    const groups = [
        { id: 'a', name: 'Group A', channels: { channel: { id: 'c-started' } } },
        { id: 'b', name: 'Group B', channels: { channel: { id: 'c-stopped' } } },
        { id: 'c', name: 'Group C' }
    ];
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: groups } },
        'GET /codeTemplateLibraries': { list: null }
    });
    await page.goto('/channels');
    const first = page.getByRole('gridcell', { name: '[Group A]', exact: true });
    const second = page.getByRole('gridcell', { name: '[Group B]', exact: true });
    await first.click();
    await second.click({ modifiers: ['ControlOrMeta'] });
    await expect(page.getByRole('row', { selected: true })).toHaveCount(2);
    await first.click({ button: 'right' });
    const download = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Export Group', exact: true }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe('channel-groups.zip');
    const reader = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(await readFile((await saved.path())!)));
    try {
        const entries: any[] = await reader.getEntries();
        expect(entries.map(entry => entry.filename).sort()).toEqual(['Group A.xml', 'Group B.xml']);
        for (const entry of entries) {
            const xml = await entry.getData(new zipjs.TextWriter());
            expect(xml).toContain(entry.filename === 'Group A.xml' ? '<id>c-started</id>' : '<id>c-stopped</id>');
        }
    } finally { await reader.close(); }
    // Mixed rows have neither selection-specific export. Right-click preserves
    // them, while an ordinary click selects one kind again.
    const child = page.getByText('Demo Started', { exact: true });
    await child.click({ modifiers: ['ControlOrMeta'] });
    await expect(page.getByRole('row', { selected: true })).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Export Channel', exact: true })).toHaveCount(0);
    await first.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Export All Groups', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Export Group', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await first.click();
    await second.click({ modifiers: ['Shift'] });
    // The expanded Group A child is part of the contiguous range.
    await expect(page.getByRole('row', { selected: true })).toHaveCount(3);
    await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toHaveCount(0);
    const filter = page.getByPlaceholder('Enter channel tag or name');
    await filter.fill('Demo Stopped');
    await expect(page.getByRole('row', { selected: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Export Group', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Import Group', exact: true })).toHaveCount(0);
    await second.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Import Group', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await filter.fill('');
    await expect(page.getByRole('row', { selected: true })).toHaveCount(1);
    await filter.fill('Demo');
    // Every channel matches, so Swing retains even the empty groups.
    await expect(page.getByRole('gridcell', { name: '[Group C]', exact: true })).toBeVisible();
    await expect(page.getByRole('gridcell', { name: '[Default Group]', exact: true })).toBeVisible();
    const all = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export All Groups', exact: true }).click();
    const archive = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(await readFile((await (await all).path())!)));
    try {
        const entries: any[] = await archive.getEntries();
        expect(entries.map(entry => entry.filename).sort()).toEqual(['Default Group.xml', 'Group A.xml', 'Group B.xml', 'Group C.xml']);
    } finally { await archive.close(); }
});

test('a group export uses one action-time membership for the library choice and the downloaded channels', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    let members = ['c-started'];
    let groupReads = 0;
    await mockEngine(page, {
        'GET /channelgroups': () => {
            groupReads++;
            return { list: { channelGroup: { id: 'g', name: 'Ward', channels: { channel: members.map(id => ({ id })) } } } };
        },
        'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: {
            id: 'lib', name: 'Result mapping', enabledChannelIds: { string: 'c-stopped' }
        } } },
        'GET /channels?channelId=c-started&channelId=c-stopped&includeCodeTemplateLibraries=true':
            '<list><channel><id>c-started</id><name>Demo Started</name></channel><channel><id>c-stopped</id><name>Demo Stopped</name>'
            + '<exportData><codeTemplateLibraries><codeTemplateLibrary><name>Result mapping</name></codeTemplateLibrary></codeTemplateLibraries></exportData></channel></list>'
    });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[Ward]', exact: true }).click();
    const initialReads = groupReads;
    members = ['c-started', 'c-stopped'];
    await page.getByRole('button', { name: 'Export Group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Select an Option', exact: true });
    await expect(dialog).toContainText('Do you wish to include these libraries in each respective channel export?');
    members = ['c-started'];
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    const result = await download;
    const xml = await readFile((await result.path())!, 'utf8');
    expect(xml).toContain('<id>c-stopped</id>');
    expect(xml).toContain('<name>Result mapping</name>');
    expect(groupReads).toBe(initialReads + 1);
});

test('Export All Groups saves a single Default Group as XML', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await mockEngine(page, { 'GET /codeTemplateLibraries': { list: null } });
    await page.goto('/channels');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export All Groups', exact: true }).click();
    const result = await download;
    expect(result.suggestedFilename()).toBe('Default Group.xml');
    const xml = await readFile((await result.path())!, 'utf8');
    expect(xml).toContain('<name>[Default Group]</name>');
    expect(xml).toContain('<id>c-started</id>');
    expect(xml).toContain('<id>c-stopped</id>');
});

test('overwriting a named group keeps membership for a skipped channel that exists locally', async ({ page }) => {
    let savedGroups: any[] = [];
    let channelWrites = 0;
    await mockEngine(page, {
        'GET /channelgroups': { list: { channelGroup: [
            { id: 'g', name: 'Group', revision: 1, channels: { channel: { id: 'c-stopped' } } },
            { id: 'old', name: 'Other', revision: 1, channels: { channel: { id: 'c-started' } } }
        ] } },
        'POST /channelgroups/_bulkUpdate': async (request: any) => {
            const form = await new Response(request.postDataBuffer(), {
                headers: { 'Content-Type': request.headers()['content-type'] }
            }).formData();
            savedGroups = JSON.parse(await (form.get('channelGroups') as Blob).text()).set.channelGroup;
            return true;
        },
        'POST /channels': () => { channelWrites++; return true; },
        'PUT /channels/*': () => { channelWrites++; return true; }
    });
    await page.goto('/channels');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import Group', exact: true }).click();
    await (await chooser).setFiles({ name: 'group.xml', mimeType: 'application/xml', buffer: Buffer.from(
        '<channelGroup version="4.6.0"><id>g</id><name>Group</name><channels>'
        + '<channel><id>c-started</id><name>Demo Started</name></channel><channel><id>missing</id></channel>'
        + '</channels></channelGroup>'
    ) });
    await page.getByRole('dialog', { name: 'Warning', exact: true }).getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'No', exact: true }).click();
    await page.getByRole('dialog', { name: 'Input', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Select an Option', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect.poll(() => savedGroups.length).toBe(2);
    expect(savedGroups.find(group => group.id === 'g').channels.channel).toEqual([{ id: 'c-started' }]);
    expect(savedGroups.find(group => group.id === 'old').channels).toBeNull();
    expect(channelWrites).toBe(0);
});
