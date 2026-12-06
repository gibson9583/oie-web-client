/*
 * Build an OIE-deployable WAR without changing the standalone Node/Docker
 * artifact. OIE's embedded Jetty scans <OIE_HOME>/webapps/*.war and derives the
 * application context from the filename; index.jsp discovers that context at
 * runtime and points the SPA at the sibling engine API.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
    cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
    rmSync, statSync, writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewriteImportMap } from './war-import-map.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '..');
const clientDir = path.join(root, 'client');
const packageInfo = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const artifactName = process.env.OIE_WAR_NAME || 'oie-webadmin.war';

if (!/^[a-zA-Z0-9._-]+\.war$/.test(artifactName)) {
    throw new Error('OIE_WAR_NAME must be a simple filename ending in .war');
}

const outputDir = path.resolve(root, process.env.OIE_WAR_OUTPUT_DIR || 'dist');
const artifact = path.join(outputDir, artifactName);
const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'oie-web-client-war-'));
const stage = path.join(temporaryRoot, 'stage');
const builtClientDir = path.join(temporaryRoot, 'client-dist');

function runBuild() {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(npm, ['run', 'build'], {
        cwd: root,
        env: {
            ...process.env,
            OIE_WEBADMIN_BUILD_BASE: './',
            OIE_WEBADMIN_BUILD_OUT_DIR: builtClientDir
        },
        stdio: 'inherit'
    });
    if (result.status !== 0) throw new Error(`Web client build failed (${result.status ?? 'no exit status'})`);
}

function runtimeFile(source) {
    const name = path.basename(source);
    if (name.endsWith('.ts') || name.endsWith('.tsx') || name.endsWith('.map')) return false;
    if (name.endsWith('.test.js')) return false;
    return true;
}

function copyRuntimeDir(name, filter = runtimeFile) {
    const source = path.join(clientDir, name);
    if (existsSync(source)) cpSync(source, path.join(stage, name), { recursive: true, filter });
}

function bundledPluginManifests() {
    const pluginsDir = path.join(root, 'plugins');
    const manifests = [];
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const manifestPath = path.join(pluginsDir, entry.name, 'plugin.json');
        if (!existsSync(manifestPath)) continue;
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (manifest.enabled === false) continue;
        if (!manifest.id || !/^[a-z0-9][a-z0-9-_]*$/i.test(manifest.id)) {
            throw new Error(`${manifestPath}: missing a valid plugin id`);
        }
        manifests.push({
            id: manifest.id,
            name: manifest.name || manifest.id,
            version: manifest.version || '0.0.0',
            author: manifest.author || '',
            description: manifest.description || '',
            authorization: manifest.authorization === true,
            apiMin: manifest.oie?.apiMin ? String(manifest.oie.apiMin) : null,
            engineExtensions: Array.isArray(manifest.engineExtensions) ? manifest.engineExtensions.map(String) : [],
            entry: manifest.client?.entry ? `/plugins/${manifest.id}/${manifest.client.entry}` : null
        });
    }
    return manifests;
}

// A .replace() that fails loudly if its target has drifted, rather than silently
// leaving the string unchanged (and the WAR subtly wrong).
function replaceExpected(html, from, to) {
    if (!html.includes(from)) {
        throw new Error(`build-war: expected marker not found in the built index: ${from}`);
    }
    return html.replace(from, to);
}

function runtimeModules() {
    const modules = new Map();
    function visit(directory) {
        if (!existsSync(directory)) return;
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) visit(file);
            else if (entry.name.endsWith('.js')) {
                modules.set(path.relative(stage, file).split(path.sep).join('/'), readFileSync(file));
            }
        }
    }
    for (const name of ['core', 'connectors', 'datatypes', 'vendor', 'plugins']) visit(path.join(stage, name));
    return modules;
}

function indexJsp() {
    const builtIndex = path.join(builtClientDir, 'index.html');
    let html = readFileSync(builtIndex, 'utf8');

    // Resolve runtime modules below this WAR and invalidate older cached graphs.
    html = rewriteImportMap(html, runtimeModules());

    // Point the SPA at its deployed servlet context and the sibling engine API.
    html = replaceExpected(html,
        '<meta name="oie-webadmin-app-base" content="">',
        '<base href="<%= appContext %>/">\n    <meta name="oie-webadmin-app-base" content="<%= appContext %>">');
    html = replaceExpected(html,
        '<meta name="oie-webadmin-api-base" content="/api">',
        '<meta name="oie-webadmin-api-base" content="<%= engineContext %>/api">');

    return `<%@ page contentType="text/html; charset=UTF-8" pageEncoding="UTF-8" %>\n<%\n` +
        `response.setStatus(200);\n` +
        `response.setHeader("Cache-Control", "no-store");\n` +
        `response.setHeader("X-Content-Type-Options", "nosniff");\n` +
        `response.setHeader("Referrer-Policy", "same-origin");\n` +
        `String appContext = request.getContextPath();\n` +
        `int contextBoundary = appContext.lastIndexOf('/');\n` +
        `String engineContext = contextBoundary > 0 ? appContext.substring(0, contextBoundary) : "";\n` +
        `%>\n${html}`;
}

const webXml = `<?xml version="1.0" encoding="UTF-8"?>
<web-app xmlns="http://xmlns.jcp.org/xml/ns/javaee"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://xmlns.jcp.org/xml/ns/javaee http://xmlns.jcp.org/xml/ns/javaee/web-app_3_1.xsd"
         version="3.1">
    <display-name>OIE Web Client</display-name>
    <servlet>
        <servlet-name>cache-reset</servlet-name>
        <jsp-file>/webadmin/cache-reset.jsp</jsp-file>
    </servlet>
    <servlet-mapping>
        <servlet-name>cache-reset</servlet-name>
        <url-pattern>/webadmin/cache-reset</url-pattern>
    </servlet-mapping>
    <welcome-file-list>
        <welcome-file>index.jsp</welcome-file>
    </welcome-file-list>
    <error-page>
        <error-code>404</error-code>
        <location>/index.jsp</location>
    </error-page>
    <mime-mapping>
        <extension>wasm</extension>
        <mime-type>application/wasm</mime-type>
    </mime-mapping>
</web-app>
`;

const manifest = `Manifest-Version: 1.0
Implementation-Title: OIE Web Client
Implementation-Version: ${packageInfo.version}
Built-By: npm run build:war

`;

try {
    runBuild();
    const buildInfo = JSON.parse(readFileSync(path.join(root, 'build-info.json'), 'utf8'));
    mkdirSync(stage, { recursive: true });

    // Hashed Vite shell/chunks first; index.html becomes the context-aware JSP.
    cpSync(builtClientDir, stage, {
        recursive: true,
        filter: (source) => path.basename(source) !== 'index.html'
    });

    // Framework modules and plugin assets are intentionally runtime-loaded and
    // therefore live beside (not inside) the Vite shell bundle.
    for (const name of ['core', 'connectors', 'datatypes', 'vendor', 'assets']) copyRuntimeDir(name);
    cpSync(path.join(root, 'plugins'), path.join(stage, 'plugins'), {
        recursive: true,
        filter: runtimeFile
    });
    writeFileSync(path.join(stage, 'index.jsp'), indexJsp());

    mkdirSync(path.join(stage, 'webadmin'), { recursive: true });
    writeFileSync(path.join(stage, 'webadmin', 'cache-reset.jsp'), `<%@ page session="false" %><%
response.setHeader("Cache-Control", "no-store");
if (!"POST".equals(request.getMethod())) {
    response.setStatus(405);
    response.setHeader("Allow", "POST");
} else if (!"OpenIntegrationEngine-WebAdmin".equals(request.getHeader("X-Requested-With"))) {
    response.setStatus(403);
} else {
    response.setHeader("Clear-Site-Data", "\\\"cache\\\"");
    response.setHeader("X-OIE-Cache-Migration", "1");
    response.setStatus(204);
}
%>`);
    writeFileSync(path.join(stage, 'webadmin', 'plugins.json'), JSON.stringify(bundledPluginManifests(), null, 2) + '\n');
    writeFileSync(path.join(stage, 'webadmin', 'config.json'), JSON.stringify({
        engines: [{ key: 'k:this-oie-server', name: 'This OIE server' }],
        devMode: false,
        version: packageInfo.version,
        build: { commit: buildInfo.commit || null, dirty: !!buildInfo.dirty, date: buildInfo.date || null },
        codeTemplateCompletions: true,
        deployment: 'war'
    }, null, 2) + '\n');

    mkdirSync(path.join(stage, 'WEB-INF'), { recursive: true });
    mkdirSync(path.join(stage, 'META-INF'), { recursive: true });
    writeFileSync(path.join(stage, 'WEB-INF', 'web.xml'), webXml);
    cpSync(path.join(repoRoot, 'LICENSE'), path.join(stage, 'META-INF', 'LICENSE'));

    mkdirSync(outputDir, { recursive: true });
    const manifestPath = path.join(temporaryRoot, 'MANIFEST.MF');
    writeFileSync(manifestPath, manifest);
    execFileSync('jar', ['--create', '--file', artifact, '--manifest', manifestPath, '-C', stage, '.'], { stdio: 'inherit' });

    const entries = execFileSync('jar', ['--list', '--file', artifact], { encoding: 'utf8' });
    const requiredEntries = [
        'index.jsp',
        'WEB-INF/web.xml',
        'webadmin/config.json',
        'webadmin/cache-reset.jsp',
        'webadmin/plugins.json',
        'vendor/channel-list.worker.js',
        'vendor/fonts/LICENSE-Inter.txt',
        'vendor/fonts/LICENSE-JetBrains-Mono.txt',
        'vendor/fonts/LICENSE-IBM-Plex-Sans.txt',
        'vendor/fonts/LICENSE-IBM-Plex-Mono.txt',
        'vendor/fonts/LICENSE-B612.txt',
        'vendor/fonts/LICENSE-B612-Mono.txt',
        'vendor/fonts/LICENSE-Martian-Mono.txt'
    ];
    for (const required of requiredEntries) {
        if (!entries.split(/\r?\n/).includes(required)) throw new Error(`WAR validation failed: missing ${required}`);
    }
    const manifestCheckDir = path.join(temporaryRoot, 'manifest-check');
    mkdirSync(manifestCheckDir);
    execFileSync('jar', ['--extract', '--file', artifact, 'META-INF/MANIFEST.MF'], { cwd: manifestCheckDir });
    const packagedManifest = readFileSync(path.join(manifestCheckDir, 'META-INF', 'MANIFEST.MF'), 'utf8');
    if (!packagedManifest.includes(`Implementation-Version: ${packageInfo.version}`)) {
        throw new Error(`WAR validation failed: manifest does not report ${packageInfo.version}`);
    }
    const sizeMiB = (statSync(artifact).size / 1024 / 1024).toFixed(1);
    console.log(`\nWAR: ${artifact} (${sizeMiB} MiB)`);
    console.log('Deploy: copy it to <OIE_HOME>/webapps/ and restart OIE.');
} finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
}
