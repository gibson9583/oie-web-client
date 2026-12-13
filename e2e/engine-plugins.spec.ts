import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

for (const deployment of ['node', 'war']) test(`${deployment} plugin context reads lazy text assets from the manifest root`, async ({ page }) => {
    if (deployment === 'war') {
        await page.route('**/dashboard', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "frame-ancestors 'none'" } });
        });
        await page.route('**/webadmin/config.json', route => route.fulfill({
            json: { engines: [{ name: 'This OIE server' }], deployment: 'war' }
        }));
    }
    const discovery = deployment === 'war' ? '/extensions/websupport/webplugins' : '/webplugins';
    await mockEngine(page, {
        ...(deployment === 'war' ? { 'GET /webplugins': { __status: 404 } } : {}),
        [`GET ${discovery}`]: ['asset-folder'],
        [`GET ${discovery}/asset-folder/plugin.json`]: {
            id: 'different-manifest-id', version: '1.0.0', oie: { apiMin: '4.10' },
            client: { entry: 'web/nested/plugin.js' }
        }
    });
    await page.route(`**/api${discovery}/asset-folder/web/nested/plugin.js*`, route => route.fulfill({
        contentType: 'text/javascript',
        body: 'export function register(platform, context) { window.__assetContext = context; }'
    }));
    let requests = 0;
    let headers: Record<string, string> = {};
    await page.route(`**/api${discovery}/asset-folder/web/language.json`, route => {
        requests++;
        headers = route.request().headers();
        return route.fulfill({ contentType: 'application/json', body: ' {"grammar":"plugin-owned"}\n' });
    });
    await page.goto('/dashboard');
    await expect.poll(() => page.evaluate(() => typeof (window as any).__assetContext?.getAssetText)).toBe('function');
    expect(requests).toBe(0);
    expect(await page.evaluate(() => (window as any).__assetContext.getAssetText('web/language.json'))).toBe(' {"grammar":"plugin-owned"}\n');
    expect(requests).toBe(1);
    expect(headers['x-requested-with']).toBe('OpenIntegrationEngine-WebAdmin');
    expect(headers['x-oie-context']).toBeTruthy();
    const escaping = await page.evaluate(() => (window as any).__assetContext.getAssetText('../other/language.json').catch((error: Error) => error.message));
    expect(escaping).toMatch(/relative path/);
    expect(requests).toBe(1);
    const stale = await page.evaluate(async () => {
        (await import(String('/core/engine-fetch.js'))).discardEngineResponses();
        return (window as any).__assetContext.getAssetText('web/language.json').catch((error: Error) => error.message);
    });
    expect(stale).toMatch(/previous session/);
    expect(requests).toBe(1);
});

test('bundled plugin context resolves text assets relative to plugin.json rather than the nested entry', async ({ page }) => {
    await mockEngine(page);
    await page.route('**/webadmin/plugins.json', route => route.fulfill({ json: [{
        id: 'asset-local', version: '1.0.0', entry: '/plugins/asset-local/web/nested/plugin.js'
    }] }));
    await page.route('**/plugins/asset-local/web/nested/plugin.js*', route => route.fulfill({
        contentType: 'text/javascript',
        body: 'export function register(platform, context) { window.__assetContext = context; }'
    }));
    let requests = 0;
    await page.route('**/plugins/asset-local/web/language.json', route => {
        requests++;
        expect(route.request().headers()['x-requested-with']).toBeUndefined();
        return route.fulfill({ contentType: 'application/json', body: '{"local":true}' });
    });
    await page.goto('/dashboard');
    await expect.poll(() => page.evaluate(() => typeof (window as any).__assetContext?.getAssetText)).toBe('function');
    expect(requests).toBe(0);
    expect(await page.evaluate(() => (window as any).__assetContext.getAssetText('web/language.json'))).toBe('{"local":true}');
    expect(requests).toBe(1);
});

for (const extension of [false, true]) {
    test(`Web Support discovery retries a temporary ${extension ? 'extension' : 'native'} failure`, async ({ page }) => {
        let unavailable = true;
        let probes = 0;
        const endpoint = extension ? '/extensions/websupport' : '';
        await mockEngine(page, {
            'GET /webplugins': { __status: 404 },
            [`GET ${endpoint}/webplugins`]: () => { probes++; return unavailable ? { __status: 503 } : []; },
            [`POST ${endpoint}/javascript/_validate`]: { error: '' },
        });
        await page.goto('/dashboard');
        await expect(page.locator('.shell')).toBeVisible();
        await expect.poll(() => probes).toBeGreaterThan(0);
        const validate = () => page.evaluate(async () => {
            const name = '@oie/web-api';
            return (await import(name)).validateScript('return true;');
        });
        const failure = await validate();
        expect(failure.ok).toBeNull();
        expect(failure.message).not.toContain('not installed');
        unavailable = false;
        expect(await validate()).toEqual({ ok: true });
    });
}

/*
 * Engine-served web plugins (issue: multi-engine plugin delivery). The connected
 * engine exposes the browser half of its installed extensions under
 * /api/webplugins — a discovery list of extension paths, then each path's
 * plugin.json + assets. loadPlugins() (core/platform.js) fetches that set and
 * registers those plugins alongside the locally-bundled ones, so a plugin's UI
 * follows the engine it's installed on. This exercises that path end-to-end with
 * a tiny engine-served plugin module.
 */
test('loads and registers a plugin served by the engine over /api/webplugins', async ({ page }) => {
    await mockEngine(page, {
        // Discovery: one enabled extension ships a web half (its install-dir path).
        'GET /webplugins': ['demoeng'],
        // That extension's manifest (served raw by the engine, plain JSON).
        'GET /webplugins/demoeng/plugin.json': {
            id: 'demo-eng', name: 'Demo Engine Plugin', version: '1.0.0',
            client: { entry: 'web/plugin.js' }
        }
    });

    // The plugin's ES-module entry. Registered AFTER mockEngine so this specific
    // route wins, and with a real JavaScript MIME type — import() refuses to
    // execute a module served as text/plain (which the generic mock would use).
    // Trailing * matches the dev server's `?import` query (the real engine serves
    // the file with a JS MIME directly, no query).
    await page.route('**/api/webplugins/demoeng/web/plugin.js*', (route) => route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: "export function register(platform){ window.__demoEngLoaded = true; platform.registerNavItem({ id: 'demo-eng', label: 'Demo Engine Plugin', icon: 'puzzle', path: '/demo-eng', section: 'Plugins' }); }"
    }));

    await page.goto('/dashboard');

    // The module executed (import resolved @oie/* against the host import map).
    await expect.poll(() => page.evaluate(() => (window as any).__demoEngLoaded === true)).toBe(true);
    // And its nav item is registered into the rail (user-visible proof).
    await expect(page.getByRole('button', { name: 'Demo Engine Plugin' })).toBeVisible();
});

for (const apiMin of ['4.6', '4.7', '4.8', '4.9', '4.10', '4.11', '4.12', '4.13']) test(`loads an engine plugin that declares compatible @oie apiMin ${apiMin}`, async ({ page }) => {
    await mockEngine(page, {
        'GET /webplugins': ['okplug'],
        'GET /webplugins/okplug/plugin.json': {
            id: 'ok-plug', name: 'Compatible Plugin', version: '1.0.0',
            oie: { apiMin }, client: { entry: 'web/plugin.js' }
        }
    });
    await page.route('**/api/webplugins/okplug/web/plugin.js*', (route) => route.fulfill({
        status: 200, contentType: 'text/javascript',
        body: "export function register(platform){ window.__okLoaded=true; platform.registerNavItem({id:'ok-plug',label:'Compatible Plugin',icon:'puzzle',path:'/ok-plug',section:'Plugins'}); }"
    }));
    await page.goto('/dashboard');
    await expect.poll(() => page.evaluate(() => (window as any).__okLoaded === true)).toBe(true);
    await expect(page.getByRole('button', { name: 'Compatible Plugin' })).toBeVisible();
});

test('WAR mode authenticates engine plugin assets before importing them', async ({ page }) => {
    let manifestHeader = '';
    let moduleHeader = '';

    // The Node test server has a stricter script-src policy than OIE's WAR
    // context. Mirror the deployed WAR response here so Chromium can execute
    // the authenticated temporary module URL this test exists to exercise.
    await page.route('**/dashboard', async (route) => {
        const response = await route.fetch();
        const headers = response.headers();
        headers['content-security-policy'] = "frame-ancestors 'none'";
        await route.fulfill({ response, headers });
    });
    await page.route('**/webadmin/config.json', (route) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ engines: [{ name: 'This OIE server' }], deployment: 'war' })
    }));
    await mockEngine(page, {
        // Force discovery through the extension endpoint used by a stock OIE
        // server rather than the optional engine-native endpoint.
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': ['warplug'],
        'GET /extensions/websupport/webplugins/warplug/plugin.json': (req: any) => {
            manifestHeader = req.headers()['x-requested-with'] || '';
            return {
                id: 'war-plug', name: 'WAR Plugin', version: '1.0.0',
                client: { entry: 'web/plugin.js' }
            };
        }
    });
    await page.route('**/api/extensions/websupport/webplugins/warplug/web/plugin.js*', (route) => {
        moduleHeader = route.request().headers()['x-requested-with'] || '';
        return route.fulfill({
            status: 200,
            contentType: 'text/javascript',
            body: "import { platform as sharedPlatform } from '@oie/web-shell'; export function register(platform){ window.__warPluginLoaded = sharedPlatform === platform; platform.registerNavItem({id:'war-plug',label:'WAR Plugin',icon:'puzzle',path:'/war-plug',section:'Plugins'}); }"
        });
    });

    await page.goto('/dashboard');

    await expect.poll(() => page.evaluate(() => (window as any).__warPluginLoaded === true)).toBe(true);
    expect(manifestHeader).toBe('OpenIntegrationEngine-WebAdmin');
    expect(moduleHeader).toBe('OpenIntegrationEngine-WebAdmin');
    await expect(page.getByRole('button', { name: 'WAR Plugin' })).toBeVisible();
});

// The WAR bakes a placeholder engine name into its static config (it cannot
// know its host at build time) — the status bar must replace it, never show it.
const warConfig = (page: any) => page.route('**/webadmin/config.json', (route: any) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ engines: [{ name: 'This OIE server' }], deployment: 'war' })
}));

test('WAR mode: the status bar shows the engine identity, not the placeholder', async ({ page }) => {
    await warConfig(page);
    await mockEngine(page);
    await page.goto('/dashboard');
    // The engine's own Environment - Server Name (public settings, as in the
    // Swing status bar) labels the connection.
    await expect(page.locator('.statusbar')).toContainText('Connected to: test - E2E Engine as admin');
    await expect(page.locator('.statusbar')).not.toContainText('This OIE server');
});

test('standalone: the engine identity is appended after the configured name', async ({ page }) => {
    // Pin the config name (the real one comes from the install's config.json,
    // which CI does not have) so the "name | identity" join is deterministic.
    await page.route('**/webadmin/config.json', (route: any) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ engines: [{ name: 'TEST' }] })
    }));
    await mockEngine(page);
    await page.goto('/dashboard');
    await expect(page.locator('.statusbar')).toContainText('Connected to: TEST | test - E2E Engine as admin');
});

test('WAR mode: the serving host stands in when the engine has no names', async ({ page }) => {
    await warConfig(page);
    await mockEngine(page, {
        'GET /server/publicSettings': { __status: 404 },
        'GET /server/settings': { __status: 403 }
    });
    await page.goto('/dashboard');
    // The page is served by the engine in WAR mode, so its host IS the engine.
    await expect(page.locator('.statusbar')).toContainText(/Connected to: (localhost|127\.0\.0\.1):\d+ as admin/);
    await expect(page.locator('.statusbar')).not.toContainText('This OIE server');
});

test('skips (before import) an engine plugin that needs a newer @oie apiMin', async ({ page }) => {
    await mockEngine(page, {
        'GET /webplugins': ['newplug'],
        'GET /webplugins/newplug/plugin.json': {
            id: 'new-plug', name: 'Too New Plugin', version: '1.0.0',
            oie: { apiMin: '4.14' }, client: { entry: 'web/plugin.js' }
        }
    });
    // If the gate works, this module is never imported (its code never runs).
    await page.route('**/api/webplugins/newplug/web/plugin.js*', (route) => route.fulfill({
        status: 200, contentType: 'text/javascript',
        body: "export function register(platform){ window.__newLoaded=true; platform.registerNavItem({id:'new-plug',label:'Too New Plugin',icon:'puzzle',path:'/new-plug',section:'Plugins'}); }"
    }));
    await page.goto('/dashboard');
    // Deterministic settle point: the dashboard rows render only after boot,
    // and boot awaits loadPlugins() — so once they're visible, the plugin
    // phase is over and the assertions below can't race it.
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    // The incompatible plugin did NOT execute or register — the gate must skip
    // it BEFORE importing, so its code never runs.
    expect(await page.evaluate(() => (window as any).__newLoaded === true)).toBe(false);
    await expect(page.getByRole('button', { name: 'Too New Plugin' })).toHaveCount(0);
});

test('API 4.9 plugins can require command visibility and action-time rechecks', async ({ page }) => {
    await mockEngine(page, {
        'GET /webplugins': ['command-capability'],
        'GET /webplugins/command-capability/plugin.json': {
            id: 'command-capability', oie: { apiMin: '4.9' }, client: { entry: 'web/plugin.js' }
        }
    });
    await page.route('**/api/webplugins/command-capability/web/plugin.js*', route => route.fulfill({
        contentType: 'text/javascript',
        body: `export function register(platform) {
            window.__commandApiVersion = platform.apiVersion;
            window.__commandAvailable = true;
            window.__commandCalls = 0;
            platform.registerCommand({ id: 'always-hidden', label: 'Always Hidden Capability',
                visible: () => false, run: () => window.__commandCalls++ });
            platform.registerCommand({ id: 'revocable', label: 'Revocable Capability',
                visible: () => window.__commandAvailable, run: () => window.__commandCalls++ });
        }`
    }));
    await page.goto('/dashboard');
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__commandApiVersion)).toBe('4.13.0');

    await page.keyboard.press('Control+k');
    await expect(page.locator('.cmdk')).toBeVisible();
    await page.locator('.cmdk-field input').fill('>Always Hidden Capability');
    await expect(page.locator('.cmdk-opt')).toHaveCount(0);
    await page.locator('.cmdk-field input').fill('>Revocable Capability');
    const command = page.locator('.cmdk-opt', { hasText: 'Revocable Capability' });
    await expect(command).toBeVisible();
    // Change the predicate without a render: the existing result must still
    // be denied when invoked, not just when the palette builds its entries.
    await page.evaluate(() => { (window as any).__commandAvailable = false; });
    await command.click();
    // Invocation is deferred until after focus restoration; drain that timer
    // before checking the denied action did not execute.
    expect(await page.evaluate(() => new Promise(resolve => {
        setTimeout(() => resolve((window as any).__commandCalls), 0);
    }))).toBe(0);
    await page.evaluate(() => { (window as any).__commandAvailable = true; });
    await command.click();
    await expect.poll(() => page.evaluate(() => (window as any).__commandCalls)).toBe(1);
});

test('warns when the engine has neither web-support endpoint (plugin not installed)', async ({ page }) => {
    // A stock engine without the Web Support extension: both probe forms 404.
    // The operator must be told, once and visibly, why plugin UIs, message
    // trees, and script validation are missing — and the app still loads.
    await mockEngine(page, {
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': { __status: 404 }
    });
    await page.goto('/dashboard');
    const warning = page.locator('.modal', { hasText: 'The Web Support plugin is not installed on this engine' });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText('Install "websupport" from the Extensions page');
    await warning.locator('.btn-primary', { hasText: 'Close' }).click();
    await expect(warning).toBeHidden();
    await expect(page.getByText('Demo Started', { exact: true })).toBeVisible();
});

test('a probe refused with 421 ENGINE_UNKNOWN is not reported as a missing plugin', async ({ page }) => {
    // The server refusing to route says nothing about whether the endpoint
    // exists (core/websupport.ts treats 421 like 401): no "not installed"
    // warning, and nothing cached, so the next session probes again. In real
    // use the shell's own polling hits the same 421 and drops the tab to the
    // login screen, which carries its reason inline (engine-picker.spec.ts).
    await mockEngine(page, {
        'GET /webplugins': { __status: 421, body: { error: 'ENGINE_UNKNOWN' } },
        'GET /extensions/websupport/webplugins': { __status: 421, body: { error: 'ENGINE_UNKNOWN' } }
    });
    await page.goto('/dashboard');
    // An unverified discovery must not mount a view under default permissions.
    await expect(page.getByRole('alert').filter({ hasText: 'Unable to load access controls' })).toBeVisible();
    await expect(page.getByText('Demo Started', { exact: true })).toHaveCount(0);
    await expect(page.locator('.modal', { hasText: 'Web Support plugin' })).toHaveCount(0);
});

test('degrades cleanly when the engine has no /api/webplugins endpoint', async ({ page }) => {
    // Older engine: the endpoint is absent. mockEngine returns an empty body for
    // unmatched /api calls, so discovery yields nothing and the app loads normally.
    await mockEngine(page);
    await page.goto('/dashboard');
    // exact: the task pane's own header is a disclosure button named
    // "Dashboard Tasks", which a substring match also picks up.
    await expect(page.getByRole('button', { name: 'Dashboard', exact: true })).toBeVisible();
});
