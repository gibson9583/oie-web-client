import { defineConfig } from 'vite';

// Library build: bundle the barrel (which re-exports the canonical web-admin
// source) and its worker for publishing. Plugin authors
// import this for types + local builds; at runtime the web admin substitutes its
// own shared instance via the import map.
export default defineConfig({
    // Standalone consumers can serve the package at any URL prefix.
    base: './',
    build: {
        outDir: 'dist',
        emptyOutDir: true,
        lib: {
            entry: 'index.ts',
            formats: ['es'],
            fileName: () => 'index.js'
        }
    }
});
