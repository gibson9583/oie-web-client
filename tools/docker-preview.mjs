import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const prNumber = /^[1-9]\d*$/;
const sha = /^[0-9a-f]{40}$/;

export function preview(repository, ref, inputs, pr) {
    assert.equal(ref, 'refs/heads/main', 'Dispatch the trusted workflow from main');
    assert(prNumber.test(inputs.pr) && sha.test(inputs.head), 'Expected PR number and full head SHA');
    assert.equal(String(pr.number), inputs.pr);
    assert.equal(pr.state, 'open');
    assert.equal(pr.head?.repo?.full_name, repository, 'Cannot publish fork images');
    assert.equal(pr.head.sha, inputs.head, 'PR revision changed');
    return inputs.head;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
    const { GITHUB_REF: ref, GITHUB_REPOSITORY: repo, GITHUB_EVENT_PATH, GITHUB_OUTPUT } = process.env;
    const { inputs } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    assert(prNumber.test(inputs.pr), 'Expected a PR number');
    const pr = JSON.parse(execFileSync('gh', ['api', `repos/${repo}/pulls/${inputs.pr}`], { encoding: 'utf8' }));
    appendFileSync(GITHUB_OUTPUT, `sha=${preview(repo, ref, inputs, pr)}\n`);
}
