import { vi, afterEach } from 'vitest';
import { mockEngine } from '../e2e/mock.js';

export interface EngineRequest {
    url(): string;
    method(): string;
    headers(): Record<string, string>;
    postData(): BodyInit | null;
    postDataJSON(): any;
}
type Reply = { status: number; contentType?: string; body?: string };
type Route = { request(): EngineRequest; fulfill(reply: Reply): Response };

// Reuse the browser suite's actual route matching, wire encodings and
// unexpected-write tripwire. Keep multipart bodies intact for inspection.
const unexpected: Error[] = [];
afterEach(() => {
    const errors = unexpected.splice(0);
    if (errors.length) throw new AggregateError(errors, errors.map(String).join('\n'));
});

export async function installEngine(overrides: Record<string, unknown> = {}) {
    const requests: EngineRequest[] = [];

    await mockEngine({
        route: async (_pattern: string, handler: (route: Route) => Promise<Response>) => {
            vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
                const request = {
                    url: () => new URL(url, globalThis.location?.href ?? 'http://fixture/').href,
                    method: () => init.method || 'GET',
                    headers: () => Object.fromEntries(new Headers(init.headers)),
                    postData: () => init.body ?? null,
                    postDataJSON: () => JSON.parse(String(init.body)),
                };
                requests.push(request);
                return handler({
                    request: () => request,
                    fulfill: ({ status, contentType, body }) => new Response(
                        [204, 205, 304].includes(status) ? null : body,
                        { status, headers: contentType ? { 'Content-Type': contentType } : {} }),
                }).catch(error => {
                    if (String(error).includes('Unexpected engine mutation:')) unexpected.push(error);
                    throw error;
                });
            });
        },
    }, overrides);
    return requests;
}
