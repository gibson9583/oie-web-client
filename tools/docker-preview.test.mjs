import assert from 'node:assert/strict';
import { test } from 'node:test';
import { preview } from './docker-preview.mjs';

const repo = 'owner/client';
const main = 'refs/heads/main';
const head = 'b'.repeat(40);
const inputs = { pr: '71', head };
const pr = { state: 'open', number: 71, head: { sha: head, repo: { full_name: repo } } };

test('preview accepts the reviewed head of an open same-repository PR from main', () => {
    assert.equal(preview(repo, main, inputs, pr), head);
    assert.throws(() => preview(repo, 'refs/heads/feature', inputs, pr), /from main/);
});

test('preview requires a positive PR number and a full lowercase head SHA', () => {
    for (const number of ['', '0', '071', '71/../72']) {
        assert.throws(() => preview(repo, main, { ...inputs, pr: number }, pr), /Expected PR number/);
    }
    for (const sha of [head.slice(0, 7), head.toUpperCase(), 'g'.repeat(40)]) {
        assert.throws(() => preview(repo, main, { ...inputs, head: sha }, pr), /full head SHA/);
    }
});

test('preview rejects a closed, different or forked PR and a missing or changed head', () => {
    for (const bad of [
        { ...pr, state: 'closed' },
        { ...pr, number: 72 },
        { ...pr, head: { ...pr.head, repo: { full_name: 'fork/client' } } },
        { ...pr, head: null },
        { ...pr, head: { ...pr.head, sha: 'a'.repeat(40) } },
    ]) {
        assert.throws(() => preview(repo, main, inputs, bad));
    }
});
