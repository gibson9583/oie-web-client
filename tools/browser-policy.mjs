// Classify the complete merge diff, including both sides of moves. No API
// file-list truncation, label overrides or user-selected reduced runs.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const shared = [
    /^(?:\.github\/(?:workflows|actions)\/|Dockerfile|\.dockerignore|\.nvmrc|playwright\.config\.|package(?:-lock)?\.json$)/,
    /^tools\/(?:browser-|release-artifacts|prepare-contract-inputs|engine-contract|smoke-deployment)/,
    /^e2e\/(?:catalog\/(?:baseline|migrations|ordinary)\.|(?:base|mock|fixtures|server-harness|live-cleanup)\.[jt]s$)/,
    /^(?:packages\/web-|web-administrator\/(?:package(?:-lock)?\.json|tools\/|vite\.config\.|tsconfig|server\/))/,
    /^web-administrator\/client\/(?:index\.html|main\.|package\.json|css\/app\.css|vendor\/|workers\/)/,
    /^web-administrator\/client\/core\/(?:columns|command-suggestions|datatype-arrays|mappings|message-xml|oie|reference-catalog|resize|script-completions|serialize|timezone|unsaved|xstream|xstream-xml|zip)\.[jt]s$/,
    /^web-administrator\/client\/react\/(?:error-boundary|palette-context|date-time-field)\.[jt]sx?$/,
    /^web-administrator\/client\/core\/(?:pkg-[\w-]+|api|authorization|engine-fetch|login-auth|otp-auth|router|store|platform|ui|icons|monaco|codeeditor|commands|deployment|websupport|idle-logout|passwords|route-tasks|plugin-assets|nav-layout|editor-languages|diffeditor|app-base|prefs|cache-migration|keyboard[\w-]*)\.[jt]sx?$/,
    /^web-administrator\/client\/react\/(?:views\/login|login-authenticators|sso-session|welcome|shell|access-denied|action-targets|bridges|command-palette|nav-rail|plugin-slot|mount|tree-table|save-lock|list-state|queries|ui|dom-tabs|.*-host)\.[jt]sx?$/,
    /^web-administrator\/client\/datatypes\/(?:index|props-editor)\.[jt]sx?$/,
    /^web-administrator\/client\/connectors\/(?:react-platform|react-forms|forms|index)\.[jt]sx?$/,
];

export function modeFor(event, files) {
    if (event !== 'pull_request' || !Array.isArray(files) || !files.length) return 'full';
    return files.some(path => typeof path !== 'string' || !path || shared.some(pattern => pattern.test(path)))
        ? 'full' : 'ordinary';
}

const sha = /^[0-9a-f]{40}$/;
export function preview(repository, ref, inputs, pr) {
    assert.equal(ref, 'refs/heads/main', 'Dispatch the trusted workflow from main');
    assert(/^[1-9]\d*$/.test(inputs.pr) && sha.test(inputs.head), 'Expected PR number and full head SHA');
    assert.equal(String(pr.number), inputs.pr);
    assert.equal(pr.state, 'open');
    assert.equal(pr.head.repo.full_name, repository, 'Cannot publish fork images');
    assert.equal(pr.head.sha, inputs.head, 'PR revision changed');
    return inputs.head;
}

const readGit = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
export function changedFiles(event, git = readGit) {
    try {
        const base = event.pull_request.base.sha, head = event.pull_request.head.sha;
        if (!sha.test(base) || !sha.test(head) || git('rev-parse', 'HEAD^1').trim() !== base ||
            git('rev-parse', 'HEAD^2').trim() !== head) return null;
        return git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--').split('\0').filter(Boolean);
    } catch {
        console.warn('Incomplete merge history. Requiring full validation.');
        return null;
    }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
    const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_REPOSITORY: repo, GITHUB_SHA: commit } = process.env;
    const body = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const mode = modeFor(event, event === 'pull_request' ? changedFiles(body) : null);
    let source = commit;
    if (event === 'workflow_dispatch') {
        assert(/^[1-9]\d*$/.test(body.inputs.pr));
        const pr = JSON.parse(execFileSync('gh', ['api', 'repos/' + repo + '/pulls/' + body.inputs.pr], { encoding: 'utf8' }));
        source = preview(repo, ref, body.inputs, pr);
    }
    assert(sha.test(source));
    console.log('Browser validation', { mode, source });
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nsource=${source}\n`);
}
