import type { Locator, Page } from '@playwright/test';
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

const railVar = (page: Page) =>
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

const factoryBlue = { red: 42, green: 117, blue: 178, alpha: 255 };

async function openWithColor(page: Page, color: typeof factoryBlue, path = '/dashboard', overrides = {}) {
    const settings = { serverName: 'E2E Engine', environmentName: 'test', defaultAdministratorBackgroundColor: color };
    await mockEngine(page, {
        'GET /users/1/preferences/backgroundColor': '',
        'GET /server/publicSettings': { publicServerSettings: settings },
        'GET /server/settings': { serverSettings: settings },
        ...overrides,
    });
    await page.goto(path);
    await expect(page.locator('.server-chip')).toContainText('v4.6.0');
}

// Composite the element's actual paint over both ends of the gradient. Canvas
// handles the browser's CSS color syntax, including translucent color-mix().
function railContrast(control: Locator, ink: 'text' | 'outline' = 'text') {
    return control.evaluate(async (el, ink) => {
        await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
        const style = getComputedStyle(el);
        const rail = getComputedStyle(el.closest('.rail')!);
        const stops = rail.backgroundImage.match(/rgb\([^)]*\)/g) || [rail.backgroundColor];
        const label = el.querySelector('.rail-label') || el;
        const color = ink === 'outline' ? style.outlineColor : getComputedStyle(label).color;
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const paint = (css: string) => { ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1); };
        const luminance = () => {
            const rgb = ctx.getImageData(0, 0, 1, 1).data;
            return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
                const v = rgb[i] / 255;
                return sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            }, 0);
        };
        return Math.min(...stops.map(stop => {
            paint(stop);
            paint(style.backgroundColor);
            const bg = luminance();
            paint(color);
            const fg = luminance();
            return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        }));
    }, ink);
}

const background = (el: Locator) => el.evaluate(node => getComputedStyle(node).backgroundImage);
function paintedBackground(el: Locator) {
    return el.evaluate(node => {
        for (let surface: Element | null = node; surface; surface = surface.parentElement) {
            const style = getComputedStyle(surface);
            if (style.backgroundImage !== 'none') return style.backgroundImage;
            if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') return style.backgroundColor;
        }
        return 'transparent';
    });
}
const foreground = (el: Locator) => el.evaluate(node => getComputedStyle(node).color);

test('the wordmark follows the active rail color when switching themes and clearing a personal tint', async ({ page }) => {
    await mockEngine(page, {
        'GET /users/1/preferences/backgroundColor': '<awt-color><red>128</red><green>128</green><blue>128</blue><alpha>255</alpha></awt-color>',
    });
    await page.goto('/settings?tab=administrator');
    const logo = page.locator('.rail-brand').getByRole('img', { name: 'Open Integration Engine' });
    const loadedAsset = () => logo.evaluate((img: HTMLImageElement) =>
        img.complete && img.naturalWidth > 0 ? new URL(img.currentSrc).pathname : '');
    const dark = '/assets/oie_logo_banner_text.svg';
    const white = '/assets/oie_logo_banner_text_white.svg';
    await expect.poll(loadedAsset).toBe(dark);

    const toggleTheme = page.getByRole('button', { name: 'Toggle light/dark mode' });
    await toggleTheme.click();
    await expect.poll(loadedAsset).toBe(white);
    await toggleTheme.click();
    await expect.poll(loadedAsset).toBe(dark);

    const mode = page.locator('select', { has: page.locator('option[value="custom"]') });
    await mode.selectOption('default');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(loadedAsset).toBe(white);
});

for (const [name, color] of [
    ['factory default #2A75B2', factoryBlue],
    ['blue #2864A0', { red: 40, green: 100, blue: 160, alpha: 255 }],
    ['rose #A96875 near the contrast threshold', { red: 169, green: 104, blue: 117, alpha: 255 }],
    ['bright green #00EE00', { red: 0, green: 238, blue: 0, alpha: 255 }],
    ['dark green #006400', { red: 0, green: 100, blue: 0, alpha: 255 }],
] as const) {
    test(`expanded navigation keeps normal, hovered and selected labels readable on ${name}`, async ({ page }) => {
        await openWithColor(page, color);
        const selected = page.locator('.rail [data-nav-item="dashboard"]');
        const ordinary = page.locator('.rail [data-nav-item="channels"]');
        await expect(selected).toHaveClass(/active/);
        expect(await railContrast(ordinary)).toBeGreaterThanOrEqual(4.5);
        expect(await railContrast(selected)).toBeGreaterThanOrEqual(4.5);
        await ordinary.hover();
        expect(await railContrast(ordinary)).toBeGreaterThanOrEqual(4.5);

        // Both greens already support accessible labels. Their original gradient
        // stops must survive so operators can distinguish these environments.
        if (color.red === 0) {
            const bright = color.green === 238;
            await expect(selected.locator('.rail-label')).toHaveCSS('color', bright ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)');
            const stops = (await background(page.locator('.rail'))).match(/rgb\([^)]*\)/g);
            expect(stops).toEqual([`rgb(12, ${color.green + 12}, 12)`, `rgb(0, ${color.green - 14}, 0)`]);
        }
    });
}

test('navigation disclosures show pointer hover and a contrasting keyboard focus ring', async ({ page }) => {
    await openWithColor(page, factoryBlue);
    const header = page.locator('.rail').getByRole('button', { name: 'Monitor', exact: true });
    const appearance = () => header.evaluate(el => {
        const { backgroundColor, color, boxShadow, textDecorationLine } = getComputedStyle(el);
        return { backgroundColor, color, boxShadow, textDecorationLine };
    });
    const resting = await appearance();
    await header.hover();
    await expect.poll(appearance).not.toEqual(resting);
    expect(await railContrast(header)).toBeGreaterThanOrEqual(4.5);

    await page.mouse.move(0, 0);
    await page.keyboard.press('Tab');
    await header.focus();
    await expect(header).toBeFocused();
    await expect(header).not.toHaveCSS('outline-style', 'none');
    expect(await railContrast(header, 'outline')).toBeGreaterThanOrEqual(3);
});

for (const theme of ['light', 'dark'] as const) {
    test(`the server color preview matches the live title bar, heading and labels in ${theme} mode`, async ({ page }) => {
        await page.addInitScript(value => localStorage.setItem('oie-theme', value), theme);
        await openWithColor(page, factoryBlue, '/settings?tab=server');
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const preview = page.getByText(theme === 'light' ? 'Light mode' : 'Dark mode', { exact: true }).locator('..');
        const example = preview.getByText('Messages', { exact: true });
        expect(await paintedBackground(example)).toBe(await background(page.locator('.rail')));
        await expect(example).toHaveCSS('color', await foreground(page.locator('.rail [data-nav-item="messages"] .rail-label')));
        await expect(preview.getByText('TASKS', { exact: true })).toHaveCSS('color', await foreground(page.locator('.rail .rail-pane-header').first()));
        // The title and rail can share a single continuous painted surface.
        const title = preview.getByText('Settings', { exact: true }).first();
        expect(await paintedBackground(title)).toBe(await background(page.locator('.topbar')));
    });
}

test('the Administrator preview uses the pending color and theme before Save', async ({ page }) => {
    // A user can edit personal preferences without access to full Server Settings.
    await openWithColor(page, factoryBlue, '/settings?tab=administrator', {
        'GET /server/settings': { __status: 403 },
    });
    const rail = page.locator('.rail');
    const preview = page.locator('.pref-preview-rail');
    const mode = page.locator('select', { has: page.locator('option[value="custom"]') });
    const theme = page.locator('select', { has: page.locator('option[value="dark"]') });
    const original = await background(rail);
    await expect(preview).toHaveCSS('background-image', original);
    await mode.selectOption('custom');
    await page.locator('input[type=color]').fill('#00ee00');
    const pendingLight = await background(preview);
    expect(pendingLight).not.toBe(original);
    await theme.selectOption('dark');
    const pendingDark = await background(preview);
    expect(pendingDark).not.toBe(pendingLight);
    await expect(rail).toHaveCSS('background-image', original);

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(rail).toHaveCSS('background-image', pendingDark);

    await mode.selectOption('default');
    await theme.selectOption('light');
    await expect(preview).toHaveCSS('background-image', original);
    await expect(rail).toHaveCSS('background-image', pendingDark);
});
