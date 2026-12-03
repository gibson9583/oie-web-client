import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

/*
 * Per-user background-color override read path (issue #10). Swing reads it via the
 * single-key getUserPreference(id, "backgroundColor"); the bulk getPreferences
 * mangles the <awt-color> value (unwrap() collapses a one-entry map; parseBody
 * turns the XML into an object). useServerIdentity now does the raw per-key read
 * and tints the chrome on login. The topbar and rail are ONE painted surface now,
 * so a single --rail-bg drives both — there is no separate --topbar-bg.
 */

const AWT = '<awt-color>\n  <red>255</red>\n  <green>136</green>\n  <blue>0</blue>\n  <alpha>255</alpha>\n</awt-color>';

const railVar = (page: any) =>
    page.evaluate(() => document.documentElement.style.getPropertyValue('--rail-bg').trim());

test('a saved backgroundColor override is applied on login', async ({ page }) => {
    await mockEngine(page, { 'GET /users/1/preferences/backgroundColor': AWT });
    await page.goto('/');

    // The server chip renders once useServerIdentity resolves (same .then that
    // applies the color), so this also gates the color having been applied.
    await expect(page.locator('.server-chip')).toContainText('v4.6.0');
    expect(await railVar(page)).not.toBe('');
});

test('no override falls back to server default (chrome not user-tinted)', async ({ page }) => {
    await mockEngine(page, { 'GET /users/1/preferences/backgroundColor': '' });
    await page.goto('/');

    await expect(page.locator('.server-chip')).toContainText('v4.6.0');
    // No override and no server default color in the fixtures → env vars cleared.
    expect(await railVar(page)).toBe('');
});

const chromeContrast = (page: any) => page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const rgb = (s: string) => (s.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number);
    const fg = rgb(root.getPropertyValue('--rail-fg').trim().replace(/^#(..)(..)(..)$/, (_m, r, g, b) => `${parseInt(r, 16)} ${parseInt(g, 16)} ${parseInt(b, 16)}`));
    const stops = [...root.getPropertyValue('--rail-bg').matchAll(/rgb\([^)]*\)/g)].map(m => rgb(m[0]));
    const lum = (c: number[]) => c.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
    return { theme: document.documentElement.dataset.theme || 'light', stops: stops.length, min: Math.min(...stops.flatMap(bg =>
        [0, 0.1, 0.16].map(tint => ratio(fg, bg.map((v, i) => v * (1 - tint) + fg[i] * tint))))) };
});

for (const [name, color] of [['factory default #2A75B2', { red: 42, green: 117, blue: 178, alpha: 255 }], ['personal blue #2864A0', { red: 40, green: 100, blue: 160, alpha: 255 }]] as const) {
    test(`navigation labels reach 4.5:1 on the ${name} environment color`, async ({ page }) => {
        await mockEngine(page, {
            'GET /users/1/preferences/backgroundColor': '',
            'GET /server/publicSettings': { publicServerSettings: { serverName: 'E2E Engine', environmentName: 'test', defaultAdministratorBackgroundColor: color } },
        });
        await page.goto('/');

        await expect(page.locator('.server-chip')).toContainText('v4.6.0');
        await expect.poll(() => railVar(page)).not.toBe('');
        const { theme, stops, min } = await chromeContrast(page);
        expect(theme).toBe('light');
        expect(stops).toBe(2);
        expect(min).toBeGreaterThanOrEqual(4.5);
    });
}
