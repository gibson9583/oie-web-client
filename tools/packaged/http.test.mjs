// Run only after the Node runtime has been built (in CI, unpacked and verified).
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { before, after, test } from 'node:test';
import { startWebAdmin } from '../../e2e/server-harness.ts';

const config = { engine: { url: 'https://127.0.0.1:1', verifyTls: false } };
let app;
before(async () => {
    app = await startWebAdmin(config, process.env.HTTP_RUNTIME_ROOT);
});
after(async () => {
    if (app && app.process.exitCode === null && !app.process.signalCode) {
        const exit = once(app.process, 'exit');
        app.stop();
        await exit;
    }
});

async function request(path, status = 200, init = {}) {
    const url = new URL(path, app.url);
    assert.equal(url.origin, app.url);
    const response = await fetch(url, { redirect: 'error', ...init });
    assert.equal(response.status, status, url.href);
    return response;
}

test('legacy cache cleanup requires an explicit request and preserves cookies/storage', async () => {
    const path = '/webadmin/cache-reset';
    const navigation = await request(path, 405);
    assert.equal(navigation.headers.get('allow'), 'POST');
    assert.equal(navigation.headers.get('clear-site-data'), null);
    const refused = await request(path, 403, { method: 'POST' });
    assert.equal(refused.headers.get('clear-site-data'), null);
    const { headers } = await request(path, 204, {
        method: 'POST', headers: { 'X-Requested-With': 'OpenIntegrationEngine-WebAdmin' },
    });
    assert.equal(headers.get('clear-site-data'), '"cache"');
    assert.equal(headers.get('x-oie-cache-migration'), '1');
    assert.equal(headers.get('cache-control'), 'no-store');
    assert.equal(headers.get('set-cookie'), null);
});

test('the app document carries CSP, nosniff, and Referrer-Policy', async () => {
    const { headers } = await request('/');
    assert.equal(headers.get('x-content-type-options'), 'nosniff');
    assert.equal(headers.get('referrer-policy'), 'same-origin');
    assert.match(headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(headers.get('x-powered-by'), null);
});

test('script-src is nonce-based — no unsafe-inline or unsafe-eval', async () => {
    const seen = new Set();
    for (const path of ['/', '/index.html', '/dashboard']) {
        const response = await request(path);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('clear-site-data'), null);
        const csp = response.headers.get('content-security-policy');
        const script = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src '));
        assert.doesNotMatch(script, /unsafe-inline|unsafe-eval/, path);
        const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(script)?.[1];
        assert.ok(nonce && !seen.has(nonce), path);
        seen.add(nonce);
        const html = await response.text();
        assert.ok(html.includes(`<script type="importmap" nonce="${nonce}"`), path);
        assert.match(html, /src="\/assets\/[^"]+\.js"/, 'expected the production bundle');
    }
});

test('the pre-auth config endpoint no longer discloses engine URLs (§1.3)', async () => {
    const config = await (await request('/webadmin/config.json')).json();
    assert.ok(Array.isArray(config.engines) && config.engines.length);
    assert.ok(!('engineUrl' in config));
    for (const engine of config.engines) {
        assert.ok('name' in engine);
        assert.ok(!('url' in engine));
    }
});

test('stylesheets load fonts as same-origin files that the CSP allows', async () => {
    const shell = await (await request('/')).text();
    const sheets = [...shell.matchAll(/href="([^"]+\.css)"/g)].map(match => match[1]);
    assert.ok(sheets.some(path => path.startsWith('/assets/')));
    const monaco = '/vendor/monaco/editor.main.css';
    for (const path of [...sheets, monaco]) {
        const response = await request(path);
        assert.match(response.headers.get('content-type'), /^text\/css/);
        const css = await response.text();
        assert.doesNotMatch(css, /data:font/i, path);
        const fonts = [...css.matchAll(/url\(["']?([^"')]+\.(?:ttf|woff2?))["']?\)/g)];
        if (path === monaco) assert.ok(fonts.some(match => match[1].endsWith('.ttf')));
        for (const [, src] of fonts) {
            const font = await request(new URL(src, response.url));
            assert.doesNotMatch(font.headers.get('content-type'), /text\/html/);
            assert.ok((await font.arrayBuffer()).byteLength > 0);
        }
    }
});

test('a stalled readiness probe releases its server before startup rejects', async t => {
    const spawn = t.mock.method(childProcess, 'spawn');
    let probe;
    t.mock.method(globalThis, 'fetch', async (_url, { signal }) => {
        probe = signal;
        await once(signal, 'abort', { signal: AbortSignal.timeout(2_000) });
        throw signal.reason;
    });
    try {
        await assert.rejects(startWebAdmin(config, process.env.HTTP_RUNTIME_ROOT, 100), /web admin never became ready/);
        assert.ok(probe?.aborted);
        const child = spawn.mock.calls[0].result;
        assert.ok(child.signalCode || child.exitCode !== null);
    } finally {
        const child = spawn.mock.calls[0]?.result;
        if (child?.pid && child.exitCode === null && !child.signalCode) {
            const closed = once(child, 'close');
            child.kill('SIGKILL');
            await closed;
        }
    }
});
