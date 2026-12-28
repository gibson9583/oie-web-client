import { afterEach, vi } from 'vitest';
import { blockAuthorization, setAuthorizationController } from '../web-administrator/client/core/authorization.js';
import { adoptEngineContext, discardEngineResponses } from '../web-administrator/client/core/engine-fetch.js';
import { setPrefScope, setState } from '../web-administrator/client/core/store.js';

if (typeof document !== 'undefined') {
    const { cleanup } = await import('@testing-library/react');
    const { platform } = await import('@oie/web-shell');
    platform.React = (await import('react')).default;
    afterEach(() => {
        cleanup();
        document.body.replaceChildren();
        localStorage.clear();
        sessionStorage.clear();
        for (const cookie of document.cookie.split(';')) {
            document.cookie = cookie.split('=')[0].trim() + '=; Max-Age=0; Path=/';
        }
        history.replaceState(null, '', '/');
    });
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setAuthorizationController(null);
    blockAuthorization(false);
    setState('user', null);
    setPrefScope(null, null);
    discardEngineResponses();
    adoptEngineContext();
});
