// No glob or suffix inference. Coverage is keyed by source file and the full
// title path (including describe blocks and expanded parameter values).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const projects = ['ui', 'firefox', 'webkit'];
export const modes = ['ordinary', 'full'];
export const baseSha = '3af677ec7c262e44b56108674a942d73c5d1bfb0';
export const budget = Math.min(3324, Math.floor(5636 * 58 / 100));

function rows(name) {
    const raw = readFileSync(new URL('../e2e/catalog/' + name + '.jsonl', import.meta.url), 'utf8');
    if (name === 'baseline') {
        assert.equal(createHash('sha256').update(raw.replaceAll('\r\n', '\n')).digest('hex'),
            '07f57b69d87827e6f152ce199b69de724a3b5c349afb1837b46bf5ed4128004d', 'fixed baseline changed');
    }
    return raw.trim() ? raw.trim().split('\n').map(line => JSON.parse(line)) : [];
}

export const key = ({ file, path }) => JSON.stringify([file, ...path]);
export function index(cases) {
    const keyed = new Map();
    for (const row of cases) {
        const id = key(row);
        assert(!keyed.has(id), 'Duplicate case ' + id);
        keyed.set(id, row);
    }
    return keyed;
}

export const baseline = rows('baseline');
export const migrations = rows('migrations');
const ordinary = index(rows('ordinary'));
const additions = JSON.parse(readFileSync(new URL('../e2e/catalog/additions.json', import.meta.url), 'utf8'));
const moves = index(migrations);
export const current = baseline.filter(row => {
    const move = moves.get(key(row));
    return !move || move.keep;
}).concat(additions);

export function selection(mode, project) {
    assert(modes.includes(mode) && projects.includes(project), 'Unknown browser plan');
    return current.filter(row => project === 'ui' || row.group === 'Native set'
        || ordinary.has(key(row)) || (mode === 'full' && row.ms.length === 3));
}

export function checkCatalog() {
    const before = index(baseline);
    const after = index(current);
    assert.equal(before.size, 2364);
    assert.equal(baseline.reduce((n, row) => n + row.ms.length, 0), 5636);
    for (const row of baseline) {
        if (row.proposal !== 'Retain') assert(moves.has(key(row)), 'Unreviewed proposal ' + key(row));
    }
    for (const row of additions) {
        assert(!before.has(key(row)) && row.reason && ['Native set', 'Select by risk', 'Chromium only'].includes(row.group));
        assert.equal(row.ms.length, row.group === 'Chromium only' ? 1 : 3);
        assert(row.ms.every(x => Number.isFinite(x) && x >= 0));
    }
    const receipts = new Set();
    for (const row of migrations) {
        const original = before.get(key(row));
        assert(original && row.reason && row.reason.trim().length > 15, 'Unexplained migration ' + key(row));
        assert.equal(row.proposal, original.proposal === 'Retain' ? 'Alternative' : original.proposal);
        assert(after.has(key(row.retained)), 'Missing retained browser check ' + key(row.retained));
        if (row.keep) assert.equal(key(row), key(row.retained));
        else if (row.proposal === 'Merge') assert.notEqual(key(row), key(row.retained));
        else {
            assert(row.replacement && row.test, 'Missing fast replacement ' + key(row));
            const receipt = JSON.stringify([row.replacement, row.test]);
            assert(!receipts.has(receipt), 'Duplicate fast mapping ' + receipt);
            receipts.add(receipt);
        }
    }
    for (const id of ordinary.keys()) assert(after.has(id), 'Stale browser selection ' + id);
    const covered = new Set(selection('ordinary', 'firefox').map(row => row.file));
    for (const row of current) {
        if (row.ms.length === 3) assert(covered.has(row.file), 'No cross-browser representative for ' + row.file);
    }
}

// LPT balances expected work, using the reviewed run's summed attempt time
// per project. Keep a nonzero weight for intentional skips and use Chromium
// as the estimate for newly promoted cross-engine cases.
export function shards(mode, project) {
    const count = (mode === 'ordinary' ? [7, 2, 4] : [5, 4, 7])[projects.indexOf(project)];
    const weight = row => Math.max(1, row.ms[projects.indexOf(project)] ?? row.ms[0]);
    const jobs = Array.from({ length: count }, (_, i) => ({
        project, shard: i + 1, total: count, workers: project === 'ui' ? 4 : 2, ms: 0, cases: [],
    }));
    // Stable sort keeps manifest order as a locale-independent tiebreaker.
    for (const row of selection(mode, project).sort((a, b) => weight(b) - weight(a))) {
        const job = jobs.reduce((a, b) => a.ms <= b.ms ? a : b);
        job.cases.push(row);
        job.ms += weight(row);
    }
    return jobs;
}

export function checkPartition(jobs, expected) {
    const ids = cases => cases.map(key).sort();
    assert(jobs.length && jobs.every(job => job.cases.length), 'Empty shard');
    assert.deepEqual(ids(jobs.flatMap(job => job.cases)), ids(expected), 'Duplicate, missing or foreign shard cases');
}

export function plan(mode) {
    const include = [];
    let count = 0;
    for (const project of projects) {
        const jobs = shards(mode, project);
        checkPartition(jobs, selection(mode, project));
        for (const { cases, ms, ...job } of jobs) {
            count += cases.length;
            include.push({ ...job, count: cases.length, estimatedMs: ms });
        }
    }
    if (mode === 'ordinary') assert(count <= budget, `Scheduled ${count}, budget ${budget}`);
    return { include };
}

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function browserFilter(project, env = process.env) {
    const mode = env.OIE_BROWSER_MODE === 'ordinary' ? 'ordinary' : 'full';
    const number = env.OIE_BROWSER_SHARD;
    if (!number && project === 'ui') return {}; // Also discover unclassified additions.
    const rows = number ? shards(mode, project)[Number(number) - 1]?.cases : selection(mode, project);
    if (!rows?.length) return { grep: /(?!)/ };
    // Playwright matches "project file describe... title". Test-list CLI
    // separators (e.g. the Next › button) can occur in real titles.
    const groups = new Map();
    for (const row of rows) {
        const file = row.file.slice('e2e/'.length);
        if (!groups.has(file)) groups.set(file, []);
        groups.get(file).push(escape(row.path.join(' ')));
    }
    return {
        grep: [...groups].map(([file, titles]) =>
            new RegExp('^' + project + ' ' + escape(file) + ' (?:' + titles.join('|') + ')$')),
    };
}
