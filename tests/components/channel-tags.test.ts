// @vitest-environment jsdom
import { expect, onTestFinished, test, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { ENGINE_TAGS_XML, taggedChannel } from '../../e2e/channel-tags-fixture.js';
import { mountApp } from './app.jsx';
import { change, click, close, modal, press, shown, visibleField } from './channel-controls.js';

test('Settings lists engine tag names exactly as stored', async () => {
    await mountApp('/settings?tab=tags', { fixtures: { 'GET /server/channelTags': ENGINE_TAGS_XML } });
    await screen.findByText('00123');
    const names = document.querySelectorAll('table tbody tr td:nth-child(2)');
    expect(names).toHaveLength(6);
    expect(Array.from(names, cell => cell.textContent?.trim()).sort())
        .toEqual(['-0', '0', '00123', '12345678901234567890', '1e5', 'null']);
});

for (const surface of ['edit', 'guided']) {
    test(`${surface}: tags the engine's JSON coerces keep their names and never cross-attach`, async () => {
        let channel = taggedChannel();
        const errors = vi.fn();
        window.addEventListener('error', errors);
        onTestFinished(() => window.removeEventListener('error', errors));
        const writes: any[] = [];
        await mountApp(`/channels/xml-tags/${surface}`, { fixtures: {
            'GET /channels/xml-tags': () => ({ channel }),
            'GET /server/channelTags': ENGINE_TAGS_XML,
            'PUT /channels/xml-tags': (req: any) => {
                channel = req.postDataJSON().channel;
                writes.push(structuredClone(channel));
                return true;
            },
        } });
        change(await visibleField('.view-body input'), 'XML tags edited');
        if (surface === 'guided') await click('Channel Options');
        const chips = (await screen.findAllByTitle('Remove tag')).map(node => node.parentElement!.textContent!);
        expect(chips).toHaveLength(2);
        expect(chips.filter(text => /^\s*-0/.test(text))).toHaveLength(1);
        expect(chips.filter(text => /^\s*null/.test(text))).toHaveLength(1);
        if (surface === 'guided') {
            await click('Review');
            expect((await shown('Tags')).parentElement?.textContent).toContain('-0, null');
        }
        await click('Save Changes');
        await expect.poll(() => writes.length).toBe(1);
        if (surface === 'guided') await shown('Demo Started');
        const saved = writes[0].exportData.channelTags.channelTag;
        expect(saved.map((t: any) => [t.id, t.name]).sort()).toEqual([['tag-negzero', '-0'], ['tag-null', 'null']]);
        expect(errors).not.toHaveBeenCalled();
    });

    test(`${surface}: unverifiable tags block save and retain edits for retry (403)`, async () => {
        let channel = taggedChannel();
        let failing = false;
        const writes: any[] = [];
        await mountApp(`/channels/xml-tags/${surface}`, { fixtures: {
            'GET /channels/xml-tags': () => failing
                ? { __status: 403 } : { channel },
            'GET /server/channelTags': () => failing ? { __status: 503 } : ENGINE_TAGS_XML,
            'PUT /channels/xml-tags': (req: any) => { channel = req.postDataJSON().channel; writes.push(channel); return true; }
        } });
        change(await visibleField('.view-body input'), 'Retained tag edit');
        failing = true;
        await click('Save Changes');
        const error = await modal('Error');
        expect(writes).toHaveLength(0);
        expect(document.querySelector<HTMLInputElement>('.view-body input')?.value).toBe('Retained tag edit');
        await close(error);
        failing = false;
        await click('Save Changes');
        await expect.poll(() => writes.length).toBe(1);
        if (surface === 'guided') await shown('Demo Started');
        expect(writes[0].exportData.channelTags.channelTag.map((tag: any) => tag.name)).toEqual(['-0', 'null']);
    });
}

for (const lookup of ['tags', 'channel']) {
    test(`clone sends exact tag names with ${lookup === 'tags' ? 'global' : 'channel-only'} tag access`, async () => {
        const channel = { ...taggedChannel(), name: 'Tagged channel' };
        const creates: any[] = [];
        await mountApp('/channels', { fixtures: {
            'GET /channels': { list: { channel: [channel] } },
            'GET /channels/xml-tags': { channel },
            'GET /server/channelTags': lookup === 'tags' ? ENGINE_TAGS_XML : { __status: 403 },
            'POST /channels': (req: any) => { creates.push(req.postDataJSON().channel); return true; }
        } });
        if (lookup === 'channel') await close(await modal('Error'));
        await press(await shown('Tagged channel'));
        await click('Clone Channel');
        const prompt = await modal('Clone Channel');
        change(within(prompt).getByRole('textbox'), 'Tagged copy');
        await click('OK', prompt);
        expect(await screen.findAllByTitle('Remove tag')).toHaveLength(2);
        expect(creates).toHaveLength(0);
        await click('Save Changes');
        await expect.poll(() => creates.length).toBe(1);
        for (const tag of creates[0].exportData.channelTags.channelTag) {
            expect(tag.channelIds.string).toEqual(expect.arrayContaining(['xml-tags', creates[0].id]));
        }
        expect(creates[0].id).not.toBe('xml-tags');
        expect(creates[0].exportData.channelTags.channelTag.map((tag: any) => [tag.id, tag.name]))
            .toEqual([['tag-negzero', '-0'], ['tag-null', 'null']]);
    });
}
