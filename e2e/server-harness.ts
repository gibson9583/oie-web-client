/*
 * Boots real web-administrator servers for the e2e suite: one per worker
 * (see base.ts), and any a spec needs beyond that.
 */

import * as http from 'http';
import * as net from 'net';
import childProcess, { type ChildProcess } from 'child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import * as path from 'path';

export function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.on('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const port = (probe.address() as net.AddressInfo).port;
            probe.close(() => resolve(port));
        });
    });
}

export async function listen(handler: http.RequestListener): Promise<{ server: http.Server; url: string }> {
    const port = await freePort();
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    return { server, url: `http://127.0.0.1:${port}` };
}

/**
 * Boots a real web administrator against the given config and waits until it
 * serves the pre-auth config document. Reports the child's stderr on failure —
 * without it a misconfiguration reads as a bare 20s timeout.
 */
export async function startWebAdmin(config: unknown, root = process.cwd(), timeoutMs = 20_000): Promise<{ process: ChildProcess; url: string; stop: () => void }> {
    const port = await freePort();
    const url = `http://localhost:${port}`;
    // Playwright runs from the repo root (the config's directory).
    const serverDir = path.resolve(root, 'web-administrator');
    const stderr: string[] = [];
    const signal = AbortSignal.timeout(timeoutMs);
    const child = childProcess.spawn('node', ['server/index.js'], {
        cwd: serverDir,
        env: { ...process.env, WEBADMIN_PORT: String(port), WEBADMIN_CONFIG_JSON: JSON.stringify(config) },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.stderr?.on('data', (chunk) => stderr.push(String(chunk)));

    // One deadline covers every probe, including a server that accepts a
    // connection but never sends headers.
    let cause: unknown;
    try {
        await once(child, 'spawn');
        while (!signal.aborted && child.exitCode === null && !child.signalCode) {
            try {
                const res = await fetch(`${url}/webadmin/config.json`, { signal });
                await res.body?.cancel();
                if (res.ok) return { process: child, url, stop: () => child.kill() };
                cause = new Error(`HTTP ${res.status}`);
            } catch (error) { cause = error; }
            await delay(200, undefined, { signal });
        }
    } catch (error) { cause ??= error; }

    // The caller has no process handle until startup succeeds. Reap our
    // failed child here and drain stderr before reporting the failure.
    const reason = signal.aborted ? 'never became ready' : 'exited early';
    if (child.pid && child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await closed;
    throw new Error(`web admin ${reason} at ${url}:\n${stderr.join('')}`, { cause });
}
