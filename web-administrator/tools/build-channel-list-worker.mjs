import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// saxes 6.0.0 omits the upstream LICENSE from its npm tarball.
const licenses = [
    new URL('./licenses/saxes.txt', import.meta.url),
    require.resolve('xmlchars/LICENSE')
].map(file => readFileSync(file, 'utf8')).join('\n');

// Both the raw-served administrator and the standalone SDK reference this
// worker relative to api.js. It must run without the page's import map.
await build({
    entryPoints: [fileURLToPath(new URL('../client/workers/channel-list.ts', import.meta.url))],
    outfile: fileURLToPath(new URL('../client/vendor/channel-list.worker.js', import.meta.url)),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'inline',
    banner: { js: '/*!\n' + licenses + '\n*/' }
});
