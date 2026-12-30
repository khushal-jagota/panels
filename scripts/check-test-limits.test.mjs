import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

test('limits use the tested base and only unchanged staging releases inherit approval', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'test-limits-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(cwd, 'scripts'));
  function tree(limit) {
    const suites = ['iphone', 'chromium', 'electron', 'server', 'web'];
    const inventory = Object.fromEntries(suites.map(name => [name, { limit }]));
    writeFileSync(join(cwd, 'scripts/test-inventory.json'), JSON.stringify(inventory));
    git('add', 'scripts');
    return git('write-tree');
  }
  const commit = (contents, ...parents) =>
    git('commit-tree', contents, ...parents.flatMap(parent => ['-p', parent]), '-m', 'fixture');
  const original = tree(1);
  const start = commit(original);
  const base = commit(original, start);
  const raised = tree(2);
  const topic = commit(raised, start);
  const pin = commit(raised, start, topic);
  git('update-ref', 'refs/remotes/origin/staging', commit(raised, pin));

  function check(head, contents, target, approval = '', parent = base, eventBase = base) {
    git('update-ref', 'HEAD', commit(contents, parent, head));
    git('checkout', 'HEAD', '--', 'scripts/test-inventory.json');
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./check-test-limits.mjs', import.meta.url))], {
      cwd, encoding: 'utf8',
      env: { ...process.env, GITHUB_BASE_REF: target, REGULAR_STAFF_HEAD_SHA: head,
        REGULAR_STAFF_BASE_SHA: eventBase, REGULAR_STAFF_TEST_CEILING_APPROVED_HEAD: approval },
    });
    if (result.status !== 0) assert.match(result.stderr, /need separate Chief approval/);
    return result.status;
  }

  const release = commit(raised, pin, base);
  assert.equal(check(release, raised, 'main', topic), 0);
  assert.equal(check(commit(raised, topic, base), raised, 'main'), 1);
  assert.equal(check(release, raised, 'staging', topic), 1);
  assert.equal(check(release, raised, 'staging', release), 0);
  assert.equal(check(commit(raised, release), raised, 'staging', release), 1);
  assert.equal(check(pin, raised, 'main'), 0);
  git('update-ref', 'refs/remotes/origin/main', base);
  assert.equal(check(release, raised, 'main', '', base, start), 0);

  mkdirSync(join(cwd, 'docs'));
  writeFileSync(join(cwd, 'docs/example.md'), 'Updated text');
  git('add', 'docs');
  const docs = git('write-tree');
  function select(parent) {
    git('update-ref', 'HEAD', commit(docs, parent, base));
    const output = join(cwd, 'selection');
    writeFileSync(output, '');
    execFileSync(process.execPath, [fileURLToPath(new URL('./select-checks.mjs', import.meta.url))], {
      cwd, env: { ...process.env, GITHUB_BASE_REF: 'staging', BASE_SHA: start, HEAD_SHA: base, GITHUB_RUN_ATTEMPT: '1',
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(cwd, 'summary') },
    });
    return readFileSync(output, 'utf8');
  }
  assert.match(select(topic), /browser=true/);
  assert.match(select(pin), /browser=false/);

  // The target raised its limit after the branch opened. Only a further increase needs approval.
  const updatedMain = commit(raised, base);
  git('update-ref', 'refs/remotes/origin/main', updatedMain);
  const changed = tree(3);
  const branch = commit(changed, start);
  for (const [target, parent] of [['staging', pin], ['main', updatedMain]]) {
    assert.equal(check(base, raised, target, '', parent, start), 0);
    assert.equal(check(branch, changed, target, '', parent, start), 1);
    assert.equal(check(branch, changed, target, branch, parent, start), 0);
  }
  assert.equal(check(commit(changed, pin, base), changed, 'main'), 1);
});
