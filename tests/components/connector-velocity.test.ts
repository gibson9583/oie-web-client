// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fill } from './channel-import.js';
import { field, openPanel, select } from './connector-panel.js';

test('Document Writer keeps JavaScript-only numbers and partial expressions Custom', async () => {
    await openPanel('Document Writer', { pageWidth: '${SavedValue}' });
    const width = field('pageWidth');
    const height = field('pageHeight');
    const [unit, preset] = width.parentElement!.querySelectorAll('select');
    await select(unit, 'MM');
    for (const [w, h] of [
        ['0xD2', '0x129'],
        ['0b11010010', '0b100101001'],
        ['0o322', '0o451'],
        ['210\u00a0', '297'],
        ['210\u2028', '297'],
        ['NaN', '297'],
        ['Infinity', '297'],
        ['1e309', '297'],
    ]) {
        fill(width, w);
        fill(height, h);
        expect(preset.value).toBe('CUSTOM');
        expect(width.value).toBe(w);
        expect(height.value).toBe(h);
    }
    await select(unit, 'INCHES');
    for (const w of ['8.5${extra}', '8.5D${extra}', '8.5DD']) {
        fill(width, w);
        fill(height, '11');
        expect(preset.value).toBe('CUSTOM');
    }
});
