import { afterEach, expect, vi } from 'vitest';
import { configure, act, cleanup, render, screen } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { installEngine } from '../engine.js';

// A cold lazy-loaded view can include the entire editor dependency tree.
configure({ asyncUtilTimeout: 4000 });

// The production entry point owns one registry, session, QueryClient and router
// per document. Recreate that boundary for each mount, including document-wide
// listeners installed once at module initialisation.
const dispose: Array<() => void> = [];
afterEach(disposeApp);

export async function disposeApp() {
    const router = await import('../../web-administrator/client/core/router.js');
    act(() => router.setOutlet(null));
    cleanup();
    await act(async () => { for (const fn of dispose.splice(0).reverse()) fn(); });
    // Shared setup clears cookies, storage, and any remaining mocks.
    document.body.removeAttribute('style');
    document.documentElement.removeAttribute('style');
    for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
}

interface Boot {
    config?: object;
    fixtures?: Record<string, unknown>;
    plugins?: object[];
    intercept?: (path: string, init: RequestInit) => Response | void;
}

export async function mountApp(path: string, { config = { engines: [{ name: 'Demo' }] }, fixtures, plugins = [], intercept }: Boot = {}) {
    vi.resetModules();
    const base = document.createElement('base');
    base.href = '/';
    document.head.append(base);
    dispose.push(() => base.remove());
    localStorage.setItem('oie-http-cache-migration-v1:/', 'done');
    history.replaceState(null, '', path);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    if (!HTMLElement.prototype.scrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
        dispose.push(() => Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'));
    }
    for (const target of [window, document] as EventTarget[]) {
        const add = target.addEventListener.bind(target);
        const spy = vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
            add(type, listener, options);
            dispose.push(() => target.removeEventListener(type, listener, options));
        });
        dispose.push(() => spy.mockRestore());
    }
    await installEngine({ 'GET /session-expiry-probe': { __status: 401 }, ...fixtures });
    const engine = fetch;
    const requests: Array<{ path: string; method: string; body?: BodyInit | null }> = [];
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
        const url = new URL(input, location.href);
        if (url.pathname === '/webadmin/config.json') return Response.json(config);
        if (url.pathname === '/webadmin/plugins.json') return Response.json(plugins);
        if (!url.pathname.startsWith('/api/')) return new Response(null, { status: 404 });
        requests.push({ path: url.pathname, method: init.method ?? 'GET', body: init.body });
        return intercept?.(url.pathname, init) ?? engine(input, init);
    });
    // Use the supported fallback editor. Warming a worker-backed Monaco
    // bundle in jsdom would leave a ten-second timeout on every cold boot.
    const monaco = await import('../../web-administrator/client/core/monaco.js');
    vi.spyOn(monaco, 'ensureMonaco').mockResolvedValue(null);
    const { App } = await import('../../web-administrator/client/react/shell.jsx');
    const { queryClient } = await import('../../web-administrator/client/react/queries.js');
    const { DialogHost, openRadixDialog } = await import('../../web-administrator/client/react/dialog-host.jsx');
    const { ToastHost, showRadixToast } = await import('../../web-administrator/client/react/toast-host.jsx');
    const { ContextMenuHost, openRadixContextMenu } = await import('../../web-administrator/client/react/context-menu-host.jsx');
    const { setDialogRenderer, setToastRenderer, setContextMenuRenderer } = await import('@oie/web-ui');
    const { platform } = await import('@oie/web-shell');
    const api = await import('@oie/web-api');
    const store = await import('../../web-administrator/client/core/store.js');
    setDialogRenderer(openRadixDialog as any);
    setToastRenderer(showRadixToast as any);
    setContextMenuRenderer(openRadixContextMenu as any);
    dispose.push(() => queryClient.clear());
    const container = document.createElement('div');
    container.id = 'app';
    document.body.append(container);
    render(<QueryClientProvider client={queryClient}>
        <App /><DialogHost /><ToastHost /><ContextMenuHost />
    </QueryClientProvider>, { container });
    const expire = async (endpoint = '/session-expiry-probe') => {
        await act(async () => { await expect(api.default.get(endpoint)).rejects.toThrow(); });
        await screen.findByRole('button', { name: 'Sign in' });
        expect(document.querySelector('.shell')).toBeNull();
    };
    return { api, platform, store, requests, expire };
}
