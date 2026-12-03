import { readFile } from 'node:fs/promises';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import * as zipjs from '../web-administrator/client/vendor/zipjs.min.js';

zipjs.configure({ useWebWorkers: false });

test('selected channel backups include default-enabled libraries and current resource names', async ({ page }) => {
    const catalogReads: string[] = [];
    const channel = (id: string, name: string) => '<channel version="4.6.0"><id>' + id + '</id><name>' + name
        + '</name><revision>1</revision><properties><resourceIds class="linked-hash-map"><entry><string>r1</string>'
        + '<string>Old label</string></entry></resourceIds></properties><exportData/></channel>';
    const all = [channel('a', 'Alpha'), channel('b', 'Beta'), channel('c', 'Gamma')];
    const library = '<codeTemplateLibrary><id>lib</id><name>Default library</name><includeNewChannels>true</includeNewChannels>'
        + '<enabledChannelIds/><disabledChannelIds><string>b</string></disabledChannelIds>';
    await mockEngine(page, {
        'GET /channelgroups': '<list/>',
        'GET /channels': '<list>' + all.join('') + '</list>',
        'GET /codeTemplateLibraries': (req: any) => {
            const full = new URL(req.url()).searchParams.get('includeCodeTemplates') === 'true';
            if (full) catalogReads.push(req.url());
            return '<list>' + library + (full ? '<codeTemplates><codeTemplate><id>t</id><properties><code>a&#31;b&#13;&#10;c</code></properties></codeTemplate></codeTemplates>' : '') + '</codeTemplateLibrary></list>';
        },
        'GET /server/resources': { list: { resourceProperties: [{ id: 'r1', name: 'Current label' }] } }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: 'Alpha', exact: true }).click();
    await page.getByRole('gridcell', { name: 'Beta', exact: true }).click({ modifiers: ['ControlOrMeta'] });
    await page.getByRole('button', { name: 'Export Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Channel' });
    await expect(dialog).toContainText('Default library');
    const downloaded = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Yes', exact: true }).click();
    const file = await downloaded;
    const zip = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(await readFile((await file.path())!)));
    try {
        const entries = await zip.getEntries();
        expect(entries.map((e: any) => e.filename).sort()).toEqual(['Alpha.xml', 'Beta.xml']);
        for (const entry of entries) {
            const xml = await entry.getData(new zipjs.TextWriter());
            expect(xml).toContain('Current label');
            expect(xml).not.toContain('Old label');
            if (entry.filename === 'Alpha.xml') expect(xml).toMatch(/<code>a&#31;b&#13;\nc<\/code>/);
            else expect(xml).not.toContain('Default library');
        }
        expect(catalogReads).toHaveLength(1);
    } finally { await zip.close(); }
});

for (const entry of ['picker', 'drop']) {
    test('multi-file channel import writes in file order through the ' + entry, async ({ page }) => {
        const writes: string[] = [];
        await mockEngine(page, {
            'GET /channels': '<list/>', 'GET /channelgroups': '<list/>',
            'POST /channels': (req: any) => { writes.push(req.postData()); return true; }
        });
        await page.goto('/channels');
        const inputs = ['First', 'Second'].map(name => ({ name: name + '.xml',
            content: '<channel version="4.6.0"><id>' + name + '</id><name>' + name + '</name><revision>1</revision></channel>' }));
        if (entry === 'picker') {
            const choose = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Import Channel', exact: true }).click();
            const picker = await choose;
            expect(picker.isMultiple()).toBe(true);
            await picker.setFiles(inputs.map(file => ({ name: file.name, mimeType: 'application/xml', buffer: Buffer.from(file.content) })));
        } else {
            const grid = page.locator('.oie-tablecard');
            await grid.evaluate((el, files) => {
                const transfer = new DataTransfer();
                files.forEach(file => transfer.items.add(new File([file.content], file.name, { type: 'application/xml' })));
                el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
            }, inputs);
        }
        await expect.poll(() => writes.length).toBe(2);
        expect(writes.map(body => body.match(/<name>([^<]*)<\/name>/)?.[1])).toEqual(['First', 'Second']);
        await expect(page).toHaveURL(/\/channels$/);
    });
}

test('a named group with more than 100 members uses the stock POST read and Swing filename', async ({ page }) => {
    const ids = Array.from({ length: 201 }, (_, i) => '10000000-0000-4000-8000-' + String(i).padStart(12, '0'));
    const membership = ids.map(id => '<channel><id>' + id + '</id></channel>').join('');
    const channels = '<list>' + ids.map((id, i) => '<channel version="4.6.0"><id>' + id + '</id><name>Channel ' + i + '</name></channel>').join('') + '</list>';
    let posted: string | undefined;
    await mockEngine(page, {
        'GET /channelgroups': '<list><channelGroup><id>g</id><name>ICU (East)</name><channels>' + membership + '</channels></channelGroup></list>',
        'GET /channels/idsAndNames': { map: { entry: ids.map((id, i) => ({ string: [id, 'Channel ' + i] })) } },
        'GET /channels': channels,
        'POST /channels/_getChannels': (req: any) => { posted = req.postData(); return channels; }
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: '[ICU (East)]', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Group', exact: true }).click();
    const saved = await download;
    expect(saved.suggestedFilename()).toBe('ICU East.xml');
    expect(posted).toContain('<set>');
    expect([...posted!.matchAll(/<string>([^<]+)<\/string>/g)].map(match => match[1])).toEqual(ids);
    const xml = await readFile((await saved.path())!, 'utf8');
    expect(xml.match(/<channel version=/g)).toHaveLength(ids.length);
    expect(xml).toContain('<name>ICU (East)</name>');
});

test('dropping multiple group backups processes each file without opening the single-file version dialog', async ({ page }) => {
    let writes = 0;
    await page.addInitScript(() => {
        const names: string[] = (window as any).__importedGroupNames = [];
        const fetch = window.fetch;
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const body = args[1]?.body;
            const part = body instanceof FormData && body.get('channelGroups');
            if (part instanceof Blob) {
                const groups = JSON.parse(await part.text()).set.channelGroup;
                names.push(groups[groups.length - 1].name);
            }
            return fetch(...args);
        };
    });
    await mockEngine(page, {
        'GET /channelgroups': '<list/>',
        'GET /channels': '<list/>',
        'POST /channelgroups/_bulkUpdate': () => { writes++; return true; }
    });
    await page.goto('/channels');
    await expect(page.getByRole('button', { name: 'Import Group', exact: true })).toBeVisible();
    await page.locator('.oie-tablecard').evaluate(element => {
        const transfer = new DataTransfer();
        for (const [name, version] of [['Older', '4.5.0'], ['Newer', '4.7.0']]) {
            const xml = '<channelGroup version="' + version + '"><id>' + name + '</id><name>' + name + '</name><channels/></channelGroup>';
            transfer.items.add(new File([xml], name + '.xml', { type: 'application/xml' }));
        }
        element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    });
    await expect.poll(() => writes).toBe(2);
    expect(await page.evaluate(() => (window as any).__importedGroupNames)).toEqual(['Older', 'Newer']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Export All keeps the roster the user selected while the library dialog is open', async ({ page }) => {
    const roster = [{ id: 'a', name: 'Alpha' }];
    const requested: string[][] = [];
    await mockEngine(page, {
        'GET /channels': (request: any) => {
            const ids = new URL(request.url()).searchParams.getAll('channelId');
            if (ids.length) requested.push(ids);
            return { list: { channel: roster.filter(channel => !ids.length || ids.includes(channel.id)) } };
        },
        'GET /channelgroups': '<list/>',
        'GET /codeTemplateLibraries': '<list><codeTemplateLibrary><name>Alpha helpers</name><enabledChannelIds><string>a</string></enabledChannelIds></codeTemplateLibrary></list>'
    });
    await page.addInitScript(() => { delete (window as any).showSaveFilePicker; });
    await page.goto('/channels');
    await page.getByRole('gridcell', { name: 'Alpha', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Export All Channels', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export Channel' });
    await expect(dialog).toContainText('Alpha helpers');
    roster.push({ id: 'b', name: 'Later' });
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'No', exact: true }).click();
    const file = await download;
    const zip = new zipjs.ZipReader(new zipjs.Uint8ArrayReader(await readFile((await file.path())!)));
    try { expect((await zip.getEntries()).map((entry: any) => entry.filename)).toEqual(['Alpha.xml']); }
    finally { await zip.close(); }
    expect(requested).toEqual([['a']]);
});
