// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { waitFor } from '@testing-library/react';
import { click } from './channel-import.js';
import { openPanel } from './connector-panel.js';
import { visibleField } from './editor-controls.js';

async function catalog() {
    let data = { map: { entry: [
        { string: ['ch-beta-1', 'Beta Channel'] }, { string: ['ch-alpha-2', 'Alpha Channel'] },
    ] } };
    await openPanel('Channel Writer', { channelId: 'ch-alpha-2' }, { 'GET /channels/idsAndNames': () => data });
    const combo = await visibleField<HTMLSelectElement>('select[title*="Select the channel"]');
    await waitFor(() => expect(combo.value).toBe('Alpha Channel'));
    const change = () => {
        data = { map: { entry: [
            { string: ['ch-alpha-2', 'Renamed Channel'] }, { string: ['ch-new', 'New Channel'] },
        ] } };
    };
    return { combo, change };
}

test('a known channel id selects its name; the dropdown lists only <None> + channels', async () => {
    const { combo } = await catalog();
    expect(Array.from(combo.options, option => option.textContent)).toEqual(['<None>', 'Alpha Channel', 'Beta Channel']);
});

test('F20: refreshing the catalog shows renamed and new channels without changing the stored ID', async () => {
    const { combo, change } = await catalog();
    change();
    await click('Refresh channels');
    expect(combo.value).toBe('Renamed Channel');
    expect(Array.from(combo.options).filter(option => !option.hidden).map(option => option.textContent))
        .toEqual(['<None>', 'New Channel', 'Renamed Channel']);
    expect((await visibleField('input[placeholder="<None>"]')).value).toBe('ch-alpha-2');
});
