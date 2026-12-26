import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    projects, modes, key, index, selection, plan, shards, checkCatalog, checkPartition, migrations, baseline, budget, baseSha,
} from './browser-catalog.mjs';

const dir = 'release-artifacts/browser-plan';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (name, value) => writeFileSync(dir + '/' + name + '.json', JSON.stringify(value, null, 2) + '\n');

export function discovered(report, project, completed = false) {
    assert.deepEqual(report.errors, []);
    const cases = [];
    function walk(suite, path) {
        for (const spec of suite.specs) {
            for (const test of spec.tests) {
                if (test.projectName !== project) continue;
                const row = { file: 'e2e/' + spec.file, path: [...path, spec.title] };
                if (completed) {
                    const cpuSkip = project !== 'ui' && row.file === 'e2e/connector-code-field.spec.ts'
                        && spec.title === 'typing into a connector code field keeps every keystroke on a slow machine';
                    assert(test.results.length && (cpuSkip
                        ? test.status === 'skipped' && test.results.at(-1).status === 'skipped'
                        : ['expected', 'flaky'].includes(test.status) && test.results.at(-1).status === 'passed'),
                    'Incomplete or unexpected browser outcome ' + key(row));
                }
                cases.push(row);
            }
        }
        for (const child of suite.suites ?? []) walk(child, child.title ? [...path, child.title] : path);
    }
    for (const suite of report.suites) walk(suite, []);
    index(cases);
    return cases;
}

export function compare(actual, expected) {
    const found = index(actual), wanted = index(expected);
    const extra = [...found.keys()].filter(id => !wanted.has(id));
    const missing = [...wanted.keys()].filter(id => !found.has(id));
    assert(!extra.length && !missing.length, JSON.stringify({ extra, missing }, null, 2));
}

function list(mode, project, shard = '', cwd = process.cwd()) {
    const result = spawnSync(process.execPath, [resolve('node_modules/playwright/cli.js'), 'test',
        '--list', '--reporter=json', '--workers=1', '--project=' + project], {
        cwd, env: { ...process.env, OIE_BROWSER_MODE: mode, OIE_BROWSER_SHARD: String(shard),
            E2E_LIVE: '0', PLAYWRIGHT_JSON_OUTPUT_FILE: '', PLAYWRIGHT_JSON_OUTPUT_NAME: '' },
        maxBuffer: 32 * 1024 * 1024, encoding: 'utf8',
    });
    assert.ifError(result.error);
    if (result.status !== 0) throw new Error(result.stderr + result.stdout.slice(0, 2000));
    return discovered(JSON.parse(result.stdout), project);
}

// A source archive inside the workspace resolves the installed Playwright
// package through its parent. Never switch checkouts or update the baseline.
function verifyBaseline(reportPath) {
    mkdirSync(dir, { recursive: true });
    const archive = reportPath ? undefined : mkdtempSync(dir + '/snapshot-');
    try {
        const report = reportPath && json(reportPath);
        if (archive) {
            const files = execFileSync('git', ['archive', baseSha, 'package.json', 'playwright.config.ts', 'e2e',
                'web-administrator/client/vendor/zipjs.min.js', 'web-administrator/tools/war-import-map.mjs'],
            { maxBuffer: 32 * 1024 * 1024 });
            execFileSync('tar', ['-xf', '-', '-C', archive], { input: files });
        }
        for (const [i, project] of projects.entries()) {
            const actual = report ? discovered(report, project) : list('full', project, '', archive);
            compare(actual, baseline.filter(row => row.ms.length > i));
            write('before-' + project, actual);
            console.log('Verified', baseSha, project, actual.length);
        }
    } finally {
        if (archive) rmSync(archive, { recursive: true, force: true });
    }
}

function manifest(checkShards) {
    checkCatalog();
    mkdirSync(dir, { recursive: true });
    for (const [i, project] of projects.entries()) {
        const original = baseline.filter(row => row.ms.length > i).map(({ file, path }) => ({ file, path }));
        write('before-' + project, original);
    }
    const counts = {};
    for (const mode of modes) {
        const matrix = plan(mode);
        write(mode + '-matrix', matrix);
        counts[mode] = {};
        for (const project of projects) {
            const actual = list(mode, project);
            write(mode + '-' + project, actual);
            compare(actual, selection(mode, project));
            const jobs = shards(mode, project);
            if (checkShards) {
                for (const job of jobs) {
                    const listed = list(mode, project, job.shard);
                    compare(listed, job.cases);
                    write(mode + '-' + project + '-' + job.shard, listed);
                    job.cases = listed;
                }
            }
            checkPartition(jobs, actual);
            counts[mode][project] = actual.length;
        }
        const total = Object.values(counts[mode]).reduce((a, b) => a + b);
        assert.equal(total, matrix.include.reduce((n, item) => n + item.count, 0));
        console.log(mode, counts[mode], { total, reduction: 100 * (5636 - total) / 5636, budget });
    }
    write('counts', { baseSha, budget, counts });
}

// Only emit the workflow matrix when its own mode, aggregate discovery
// and each individual --list result agree with the current catalog.
function scheduledMatrix(mode) {
    checkCatalog();
    assert(modes.includes(mode));
    const matrix = json(dir + '/' + mode + '-matrix.json');
    assert.deepEqual(matrix, plan(mode));
    for (const project of projects) {
        const actual = json(dir + '/' + mode + '-' + project + '.json');
        compare(actual, selection(mode, project));
        const jobs = shards(mode, project);
        for (const job of jobs) {
            const listed = json(dir + '/' + mode + '-' + project + '-' + job.shard + '.json');
            compare(listed, job.cases);
            job.cases = listed;
        }
        checkPartition(jobs, actual);
    }
    return matrix;
}

// Read passing test receipts so a stale, filtered, skipped or renamed
// replacement cannot silently justify retiring a browser check.
export function verifyReplacements(http, passed) {
    let count = 0;
    const keys = new Set(passed.map(pair => JSON.stringify(pair)));
    for (const row of migrations) {
        if (row.keep || row.proposal === 'Merge' || (row.proposal === 'HTTP') !== http) continue;
        assert(keys.has(JSON.stringify([row.replacement, row.test])), 'Missing passing replacement for ' + key(row)
            + ' in ' + row.replacement + ' / ' + row.test);
        count++;
    }
    console.log('Verified replacement receipts for', count, 'cases');
}

function receipts(http) {
    const passed = readFileSync(http ? '.http-cases.jsonl' : '.node-cases.jsonl', 'utf8')
        .trim().split('\n').map(line => JSON.parse(line));
    if (!http) {
        for (const file of json('.fast-cases.json').testResults) {
            for (const result of file.assertionResults) {
                if (result.status === 'passed') passed.push([relative(process.cwd(), file.name), result.title]);
            }
        }
    }
    verifyReplacements(http, passed);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
    const [, , action, mode, project, number] = process.argv;
    switch (action) {
    case 'baseline':
        verifyBaseline(mode);
        break;
    case 'manifest':
        manifest(mode === '--shards');
        break;
    case 'matrix':
        appendFileSync(process.env.GITHUB_OUTPUT, 'matrix=' + JSON.stringify(scheduledMatrix(mode)) + '\n');
        break;
    case 'http':
    case 'fast':
        receipts(action === 'http');
        break;
    case 'results': {
        const report = json('release-artifacts/browser-results.json');
        const job = shards(mode, project)[Number(number) - 1];
        const cases = discovered(report, project, true);
        compare(cases, job.cases);
        for (const other of projects.filter(p => p !== project)) assert.equal(discovered(report, other).length, 0);
        break;
    }
    default: throw new Error('Expected baseline, manifest, matrix, fast, http or results');
    }
}
