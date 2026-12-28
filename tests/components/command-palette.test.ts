// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { mountApp } from './app.jsx';
import { visibleField } from './editor-controls.js';
import { bundled, show, visible } from './admin-actions.js';
import { labels, open, search } from './palette-actions.js';

async function dashboard() {
    await mountApp('/dashboard', { plugins: bundled });
    await visibleField('.shell');
    await show('Demo Started');
}

test('finds views, and a deep-linked settings section, by subsequence', async () => {
    await dashboard();
    await open();
    search('chan');
    visible(Array.from(document.querySelectorAll<HTMLElement>('.cmdk-opt')).find(opt => opt.textContent.includes('Channels'))!);
    search('prune');
    expect(labels()).toHaveLength(1);
    expect(document.querySelector('.cmdk-opt')?.textContent).toContain('Data Pruner');
    await visibleField('.cmdk-opt b');
});

test('a prefix scopes the search', async () => {
    await dashboard();
    await open();
    search('#demo');
    expect(document.querySelector('.cmdk-scope')?.textContent).toBe('Channels');
    expect(labels().length).toBeGreaterThan(0);
    expect(labels().every(label => /demo/i.test(label))).toBe(true);
    search('/set');
    expect(document.querySelector('.cmdk-scope')?.textContent).toBe('Views');
    expect(document.querySelector('.cmdk-opt')?.textContent).toContain('Settings');
});

test('the palette offers exactly the rail\'s items, not a parallel list', async () => {
    await dashboard();
    const rail = '.rail-nav [data-nav-item] .rail-label, .rail-nav [data-nav-item] span';
    await visibleField(rail);
    const railLabels = [...new Set(Array.from(document.querySelectorAll(rail), e => e.textContent.trim()).filter(Boolean))].sort();
    await open();
    search('/');
    expect(railLabels.length).toBeGreaterThan(5);
    expect(labels().map(label => label.trim()).sort()).toEqual(railLabels);
});
