import { defineConfig } from 'vitest/config';
import { existsSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { sanitizerEntry } from './web-administrator/tools/sanitizer.mjs';

const app = resolve(import.meta.dirname, 'web-administrator');
const client = resolve(app, 'client');
const entries = new Map(['api', 'ui', 'shell'].map(pkg =>
    ['@oie/web-' + pkg, resolve(client, 'core/pkg-' + pkg + '.ts')]));

export default defineConfig({
    resolve: { dedupe: ['react', 'react-dom', '@tanstack/react-query'] },
    plugins: [{
        name: 'webadmin-source',
        enforce: 'pre',
        resolveId(id, importer) {
            if (entries.has(id)) return entries.get(id);
            if (id === './dompurify/dompurify.js') return sanitizerEntry;
            // The import map, legacy absolute URLs and sibling .js imports
            // must all hit the same source module, even with built twins.
            const file = /^\/(core|connectors|datatypes|vendor)\//.test(id)
                ? client + id
                : id.startsWith('/plugins/') ? app + id
                : importer && id.startsWith('.') ? resolve(dirname(importer), id) : id;
            if (!file.startsWith(app + sep) || file.includes(sep + 'node_modules' + sep)) return;
            if (/\.jsx?$/.test(file)) {
                for (const extension of ['.ts', '.tsx']) {
                    const source = file.replace(/\.jsx?$/, extension);
                    if (existsSync(source)) return source;
                }
            }
            if (file !== id && id.startsWith('/') && existsSync(file)) return file;
        },
    }],
    test: {
        include: ['tests/**/*.test.{ts,tsx}'],
        environment: 'node',
        execArgv: ['--no-experimental-webstorage'],
        setupFiles: ['./tests/setup.ts'],
        isolate: true,
        maxWorkers: 2,
        restoreMocks: true,
        unstubGlobals: true,
        unstubEnvs: true,
    },
});
