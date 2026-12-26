import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { parse } from 'yaml';
import { changedFiles, modeFor, preview } from './browser-policy.mjs';
import { checkCatalog, baseline, browserFilter, budget, checkPartition, key, migrations, modes, plan, projects, selection, shards } from './browser-catalog.mjs';
import { compare, discovered, verifyReplacements } from './browser-audit.mjs';

const workflows = new URL('../.github/workflows/', import.meta.url);
const workflow = file => parse(readFileSync(new URL(file, workflows), 'utf8'));
const ci = workflow('ci.yml');
const promote = workflow('docker-publish.yml').jobs.publish;
const jobs = ci.jobs;
const repo = 'owner/client';
const main = 'refs/heads/main', sha = 'a'.repeat(40), head = 'b'.repeat(40);
const inputs = { pr: '71', head };
const pr = { state: 'open', number: 71, head: { sha: head, repo: { full_name: repo } } };

test('ordinary code changes on either PR origin use reduced coverage, shared changes and unknowns use full', () => {
    const ordinary = ['web-administrator/client/react/views/channels.tsx', 'web-administrator/client/core/channel-save.ts',
        'web-administrator/client/connectors/file.tsx', 'e2e/editor-export.spec.ts', 'web-administrator/plugins/server-log/web/plugin.ts'];
    for (const file of ordinary) assert.equal(modeFor('pull_request', [file]), 'ordinary');
    for (const file of ['.github/workflows/ci.yml', 'playwright.config.ts', 'package-lock.json', 'e2e/base.ts',
        'tools/browser-policy.mjs', 'web-administrator/vite.config.ts', 'web-administrator/tools/build-war.mjs',
        'web-administrator/client/core/deployment.ts', 'web-administrator/client/core/authorization.js',
        'web-administrator/client/react/shell.tsx', 'web-administrator/client/react/views/login.tsx',
        'web-administrator/client/core/xstream-xml.ts', 'web-administrator/client/react/error-boundary.tsx',
        'web-administrator/client/core/monaco.ts', 'web-administrator/server/proxy.ts']) {
        assert.equal(modeFor('pull_request', [...ordinary, file]), 'full', file);
    }
    for (const missing of [null, [], undefined, ['']]) assert.equal(modeFor('pull_request', missing), 'full');
    for (const event of ['push', 'workflow_dispatch', 'unknown', undefined]) assert.equal(modeFor(event, ordinary), 'full');
});

test('changing cross-browser selection requires full coverage while adding ordinary cases stays reduced', () => {
    const addition = ['e2e/editor-export.spec.ts', 'e2e/catalog/additions.json'];
    const representatives = 'e2e/catalog/ordinary.jsonl';
    assert.equal(modeFor('pull_request', addition), 'ordinary');
    assert.equal(modeFor('pull_request', [representatives]), 'full');
    assert.equal(modeFor('pull_request', [...addition, representatives]), 'full');
    assert.equal(modeFor('pull_request', ['e2e/catalog/inventory-only.jsonl']), 'ordinary');
});

test('shared XML parsing and script completions require full browser coverage', () => {
    for (const file of ['web-administrator/client/core/message-xml.ts', 'web-administrator/client/core/message-xml.js',
        'web-administrator/client/core/reference-catalog.js',
        'web-administrator/client/core/script-completions.ts', 'web-administrator/client/core/script-completions.js']) {
        assert.equal(modeFor('pull_request', [file]), 'full', file);
    }
});

test('shared runtime exports of @oie/web-api and @oie/web-ui require full browser coverage', () => {
    for (const name of ['columns', 'mappings', 'oie', 'serialize', 'xstream']) {
        for (const extension of ['ts', 'js']) {
            const file = `web-administrator/client/core/${name}.${extension}`;
            assert.equal(modeFor('pull_request', [file]), 'full', file);
        }
    }
});

test('the shell time zone and shared data type registry and editor require full browser coverage', () => {
    for (const path of ['core/timezone.ts', 'core/timezone.js', 'datatypes/index.ts', 'datatypes/index.js',
        'core/datatype-arrays.ts', 'core/datatype-arrays.js',
        'datatypes/props-editor.tsx', 'datatypes/props-editor.jsx']) {
        const file = `web-administrator/client/${path}`;
        assert.equal(modeFor('pull_request', [file]), 'full', file);
    }
    assert.equal(modeFor('pull_request', ['web-administrator/client/core/datatype-arrays.test.js']), 'ordinary');
    assert.equal(modeFor('pull_request', ['web-administrator/plugins/datatype-xml/web/plugin.tsx']), 'ordinary');
});

test('the merge diff covers both sides of moves and rejects stale or incomplete history', () => {
    const event = { pull_request: { base: { sha }, head: { sha: head } } };
    const file = 'web-administrator/client/react/views/users.tsx';
    const diff = paths => (...args) => {
        if (args[0] === 'rev-parse') return args[1] === 'HEAD^1' ? sha : head;
        assert.deepEqual(args, ['diff', '--name-only', '--no-renames', '-z', sha, 'HEAD', '--']);
        return paths.join('\0') + '\0';
    };
    const mode = git => modeFor('pull_request', changedFiles(event, git));
    assert.equal(mode(diff([file])), 'ordinary');
    assert.equal(mode(diff(['web-administrator/client/react/shell.tsx', file])), 'full');
    assert.equal(mode(diff([])), 'full');
    assert.equal(mode(() => head), 'full');
    assert.equal(mode(() => sha), 'full');
});

test('preview requires the exact open same-repository head on trusted main', () => {
    assert.equal(preview(repo, main, inputs, pr), head);
    for (const bad of [{ ...pr, state: 'closed' }, { ...pr, number: 72 }, { ...pr, head: { ...pr.head, sha } },
        { ...pr, head: { ...pr.head, repo: { full_name: 'fork/client' } } }, { ...pr, head: null }]) {
        assert.throws(() => preview(repo, main, inputs, bad));
    }
    assert.throws(() => preview(repo, 'refs/heads/feature', inputs, pr));
    assert.throws(() => preview(repo, main, { ...inputs, pr: '71/../72' }, pr));
    assert.throws(() => preview(repo, main, { ...inputs, head: head.slice(0, 7) }, pr));
});

// Exercise the workflow conditions themselves. These gates use only equality,
// boolean operators, success() and startsWith(). Translate hyphenated job IDs.
function permits(gate, { event, ref = main, mode = 'full', source = sha, failed, result, fork = false }) {
    const needs = Object.fromEntries(jobs.release.needs.map(job =>
        [job, { result: job === failed ? result : 'success' }]));
    needs.scope.outputs = { mode, source };
    const context = {
        needs, inputs: { ...inputs, mode, source },
        github: { sha, ref, ref_type: ref.startsWith('refs/tags/') ? 'tag' : 'branch', event_name: event, repository: repo,
            event: { inputs, pull_request: { head: { repo: { full_name: fork ? 'other/client' : repo } } } } },
        // Treat success() as true to independently test every explicit result check.
        success: () => true, startsWith: (value, prefix) => value.startsWith(prefix),
    };
    return runInNewContext(gate.replace(/needs\.([\w-]+)/g, "needs['$1']"), context,
        { timeout: 500, contextCodeGeneration: { strings: false, wasm: false } });
}

test('neither PR origin can publish, including high-risk PRs. Both gates require full mode and a trusted event', () => {
    for (const gate of [jobs['docker-publish'].if, promote.if]) {
        for (const fork of [true, false]) for (const mode of modes) {
            assert.equal(permits(gate, { event: 'pull_request', fork, mode }), false);
        }
        for (const event of ['push', 'workflow_dispatch']) {
            const source = event === 'push' ? sha : head;
            assert.equal(permits(gate, { event, source }), true);
            assert.equal(permits(gate, { event, source, mode: 'ordinary' }), false);
            assert.equal(permits(gate, { event, source, ref: 'refs/heads/other' }), false);
            assert.equal(permits(gate, { event, source: source === head ? sha : head }), false);
        }
        assert.equal(permits(gate, { event: 'push', ref: 'refs/tags/v1.4.0' }), true);
        assert.equal(permits(gate, { event: 'other' }), false);
    }
});

test('cancelled, skipped, absent or failed prerequisites prevent promotion and release', () => {
    const required = ['scope', 'checks', 'artifacts', 'e2e', 'runtime-inputs', 'runtime', 'docker'];
    const promotion = jobs['docker-publish'];
    assert.deepEqual(promotion.needs, required);
    const tag = { event: 'push', ref: 'refs/tags/v1.4.0' };
    assert.equal(permits(jobs.release.if, tag), true);
    assert.equal(permits(jobs.release.if, { ...tag, mode: 'ordinary' }), false);
    assert.equal(permits(jobs.release.if, { event: 'workflow_dispatch' }), false);
    for (const failed of required) for (const result of ['cancelled', 'skipped', undefined, 'failure']) {
        assert.equal(permits(promotion.if, { event: 'push', failed, result }), false, failed);
        assert.equal(permits(promotion.if, { event: 'workflow_dispatch', source: head, failed, result }), false, failed);
        assert.equal(permits(jobs.release.if, { ...tag, failed, result }), false, failed);
    }
    for (const result of ['cancelled', 'skipped', undefined, 'failure']) {
        assert.equal(permits(jobs.release.if, { ...tag, failed: 'docker-publish', result }), false);
    }
    assert.deepEqual(jobs.release.needs, [...required, 'docker-publish']);
    assert.match(jobs.release.if, /success\(\).*needs\.docker-publish\.result == 'success'/);
    for (const id of required) assert.equal(jobs[id].secrets, undefined);
    assert.equal(jobs.docker.with.source, '${{ needs.scope.outputs.source }}');
    for (const id of ['artifacts', 'checks', 'runtime', 'runtime-inputs', 'e2e']) {
        assert.equal(jobs[id].steps[0].with.ref, '${{ needs.scope.outputs.source }}');
    }
    const docker = workflow('docker.yml').jobs.build;
    assert.deepEqual(docker.strategy.matrix.include.map(job => job.arch), ['amd64', 'arm64']);
    assert.equal(docker.steps[0].with.ref, '${{ inputs.source }}');
    assert.deepEqual(jobs.runtime.strategy.matrix.support, ['with', 'without']);
    assert.equal(promote.steps.filter(step => step.uses?.startsWith('actions/download-artifact')).length, 2);
    const login = promote.steps.findIndex(step => step.uses?.startsWith('docker/login-action'));
    const beforeLogin = promote.steps.slice(0, login).map(step => step.run).join('\n');
    assert.match(beforeLogin, /for arch in amd64 arm64/);
    assert.match(beforeLogin, /image\.tar\.gz\.sha256/);
    assert.match(beforeLogin, /org\.opencontainers\.image\.revision/);
    assert.match(beforeLogin, /\.head\.sha == \$sha/);
    assert.doesNotMatch(beforeLogin, /docker push/);
    assert.match(promote.steps.at(-1).run, /TAGS="\$IMAGE_NAME:pr-\$PR"/);
});

test('preview promotion rechecks the PR after uploads and serializes with close cleanup', () => {
    const cleanup = workflow('docker-cleanup.yml').concurrency;
    assert.equal(cleanup.group, 'docker-cleanup-pr-${{ github.event.pull_request.number }}');
    assert.equal(promote.concurrency.group,
        "${{ github.event_name == 'workflow_dispatch' && format('docker-cleanup-pr-{0}', inputs.pr) || format('docker-publish-{0}', github.run_id) }}");
    assert.equal(promote.concurrency['cancel-in-progress'], false);
    assert.equal(promote.concurrency.queue, 'max');

    const { steps } = promote;
    const login = steps.findIndex(step => step.uses?.startsWith('docker/login-action'));
    const upload = steps.findIndex(step => step.run?.includes('docker push'));
    const manifest = steps.findIndex(step => step.run?.includes('docker buildx imagetools create'));
    assert(login > 0 && login < upload && upload < manifest - 1);
    const check = steps[manifest - 1];
    assert.deepEqual(check, steps[login - 1]);
    assert.equal(check.if, "github.event_name == 'workflow_dispatch'");
    assert.equal(check['continue-on-error'], undefined);
    assert.equal(check.env.GH_TOKEN, '${{ github.token }}');
    assert.equal(check.env.SOURCE_SHA, '${{ inputs.source }}');
    assert.equal(check.env.PR, '${{ inputs.pr }}');
    assert.match(check.run, /set -euo pipefail/);
    assert.match(check.run, /gh api "repos\/\$GITHUB_REPOSITORY\/pulls\/\$PR" \|\s+jq -e/);
    assert.match(check.run, /\.state == "open" and \.head\.repo\.full_name == \$repo and \.head\.sha == \$sha/);
    assert.equal(steps[upload].env.GH_TOKEN, undefined);
    assert.equal(steps[manifest].env.GH_TOKEN, undefined);
});

test('one mocked execution step consumes exactly one generated matrix, with evidence for every shard', () => {
    const runs = [];
    for (const path of readdirSync(workflows).filter(f => /\.ya?ml$/.test(f))) {
        for (const job of Object.values(workflow(path).jobs)) for (const step of job.steps ?? []) {
            if (/playwright test|npm (?:run )?e2e\b/.test(step.run)) runs.push(step);
        }
    }
    assert.equal(runs.length, 1);
    const [step] = runs;
    assert(jobs.e2e.steps.some(s => s.run === step.run));
    assert.equal(jobs.e2e.strategy.matrix, '${{ fromJSON(needs.checks.outputs.matrix) }}');
    assert.equal(step.env.OIE_BROWSER_SHARD, '${{ matrix.shard }}');
    assert.equal(step.env.OIE_BROWSER_MODE, '${{ needs.scope.outputs.mode }}');
    assert.equal(step.env.PROJECT, '${{ matrix.project }}');
    assert.equal(step.run.match(/playwright test/g).length, 1);
    assert.match(step.run, /--project="\$PROJECT".*--reporter=github,json/);
    assert.match(step.run, /browser-audit.mjs results/);
    assert.equal(jobs.e2e.steps.at(-1).if, 'always()');
    assert.match(jobs.checks.steps.find(s => s.id === 'schedule').run, /browser-audit.mjs matrix/);
    assert(jobs.checks.steps.some(s => s.run?.includes('browser-audit.mjs fast')));
    assert(jobs.artifacts.steps.some(s => s.run?.includes('browser-audit.mjs http')));
});

test('both matrices partition discovery and preserve original project requirements after justified moves', () => {
    checkCatalog();
    assert.equal(budget, 3268);
    const before = new Set(baseline.filter(r => r.ms.length === 3).map(key));
    for (const row of migrations) if (!row.keep) before.delete(key(row));
    for (const mode of modes) {
        const matrix = plan(mode).include;
        const total = matrix.reduce((n, job) => n + job.count, 0);
        if (mode === 'ordinary') assert(total <= budget);
        for (const project of projects) {
            const jobs = shards(mode, project);
            assert.deepEqual(matrix.filter(j => j.project === project).map(j => j.shard), jobs.map(j => j.shard));
            const selected = selection(mode, project);
            checkPartition(jobs, selected);
            assert.throws(() => checkPartition([...jobs, jobs[0]], selected));
            assert.throws(() => checkPartition(jobs.slice(1), selected));
            if (mode === 'full') assert.equal(before.difference(new Set(selected.map(key))).size, 0);
            if (project === 'ui') assert.equal(selected.length, selection('full', 'ui').length);
        }
    }
});

test('new titles, suffix collisions, dropped receipts and accidental skips fail closed', () => {
    const row = selection('ordinary', 'firefox').find(r => r.file === 'e2e/export.spec.ts');
    const patterns = browserFilter('firefox', { OIE_BROWSER_MODE: 'ordinary' }).grep;
    const matches = file => patterns.some(pattern => pattern.test(['firefox', file, ...row.path].join(' ')));
    assert(matches('export.spec.ts'));
    assert(!matches('editor-export.spec.ts'));
    assert(!matches('new-export.spec.ts'));
    assert.deepEqual(browserFilter('webkit', { OIE_BROWSER_MODE: 'unknown' }), browserFilter('webkit', {}));
    assert.throws(() => compare([row, { ...row, path: ['unreviewed'] }], [row]));
    assert.throws(() => compare([row, row], [row]));
    assert.throws(() => verifyReplacements(false, []));
    assert.throws(() => verifyReplacements(true, []));
    const attempt = { projectName: 'ui', status: 'skipped', results: [{ status: 'skipped' }] };
    const report = { errors: [], suites: [{ specs: [{ file: 'any.spec.ts', title: 'skipped', tests: [attempt] }] }] };
    assert.throws(() => discovered(report, 'ui', true));
    attempt.status = 'flaky';
    attempt.results = [{ status: 'failed' }, { status: 'passed' }];
    assert.equal(discovered(report, 'ui', true).length, 1);
});
