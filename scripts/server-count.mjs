import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

// Use the committed paths because an exclude can hide the same file from discovery and execution.
function expectedFiles() {
  const paths = execFileSync('git', ['ls-tree', '-rz', '--name-only', 'HEAD', '--', '.'], { encoding: 'utf8' });
  return paths.split('\0').filter(path => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)).map(path => resolve(path)).sort();
}

function checkFiles(expected, modules) {
  assert.ok(expected.length, 'Empty server file list');
  assert.deepEqual(modules.map(file => file.moduleId).sort(), expected, 'Incomplete server test files');
}

function checkFilters(config, specs) {
  assert.ok(!config.testNamePattern && !config.tagsFilter && !config.shard && !config.changed &&
    !config.related && !config.allowOnly, 'Filtered server run');
  for (const spec of specs) {
    assert.ok(!spec.testLines?.length && !spec.testNamePattern && !spec.testTagsFilter && !spec.testIds,
      'Filtered server specification');
  }
}

function snapshot(file) {
  for (const group of [file, ...file.children.allSuites()]) {
    const [error] = group.errors();
    if (error) throw error;
  }
  const cases = Array.from(file.children.allTests(), test => {
    const titles = [test.name];
    for (let parent = test.parent; parent.type === 'suite'; parent = parent.parent) titles.unshift(parent.name);
    const mode = test.options.mode;
    assert.ok(['run', 'skip', 'todo'].includes(mode), 'Unexpected case mode');
    return [test.id, titles, mode];
  });
  assert.ok(cases.length, 'No cases in ' + file.moduleId);
  return [file.moduleId, cases];
}

function countPath() {
  return join(process.env.RUNNER_TEMP, `server-count-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}.json`);
}

function save(files) {
  writeFileSync(countPath(), JSON.stringify(files), { flag: 'wx' });
}

export function recordDiscovery(ctx, modules) {
  checkFilters(ctx.config, []);
  checkFiles(expectedFiles(), modules);
  save(modules.map(snapshot));
}

export default class ServerCount {
  collected = new Map();

  onInit(ctx) {
    this.ctx = ctx;
    this.expected = expectedFiles();
  }

  async onTestRunStart(specs) {
    checkFilters(this.ctx.config, specs);
    checkFiles(this.expected, await this.ctx.globTestSpecifications());
    checkFiles(this.expected, specs);
  }

  onTestModuleCollected(file) {
    assert.ok(!this.collected.has(file.moduleId), 'Duplicate collection');
    this.collected.set(...snapshot(file));
  }

  onTestRunEnd(modules, errors, reason) {
    if (reason !== 'passed') {
      process.exitCode = 1;
      return;
    }
    assert.equal(errors.length, 0, 'Unhandled server error');
    checkFiles(this.expected, modules);
    assert.deepEqual([...this.collected.keys()].sort(), this.expected, 'Missing collection event');
    for (const file of modules) {
      const [, cases] = snapshot(file);
      assert.deepEqual(cases, this.collected.get(file.moduleId), 'Cases changed during execution');
      for (const test of file.children.allTests()) {
        assert.equal(test.result().state, test.options.mode === 'run' ? 'passed' : 'skipped');
      }
    }
    save([...this.collected]);
  }
}

export function checkReport(report, scope, selected) {
  let files = JSON.parse(readFileSync(countPath(), 'utf8'));
  if (scope !== 'all') {
    const paths = selected.split(' ').map(path => resolve('server', path)).sort();
    assert.equal(paths.length, { imports: 2, upgrades: 3 }[scope], 'Unexpected server selection');
    files = files.filter(([file]) => paths.includes(file));
    assert.deepEqual(files.map(([file]) => file).sort(), paths, 'Missing selected file');
  }
  const modes = files.flatMap(([, cases]) => cases.map(([, , mode]) => mode));
  assert.equal(report.numPassedTests, modes.filter(mode => mode === 'run').length);
  assert.equal(report.numPendingTests, modes.filter(mode => mode === 'skip').length);
  assert.equal(report.numTodoTests, modes.filter(mode => mode === 'todo').length);
  const expected = files.flatMap(([file, cases]) => cases.map(([, titles, mode]) =>
    JSON.stringify([file, titles, { run: 'passed', skip: 'skipped', todo: 'todo' }[mode]])));
  const actual = report.testResults.flatMap(file => {
    assert.equal(file.status, 'passed');
    return file.assertionResults.map(row => JSON.stringify([file.name, [...row.ancestorTitles, row.title], row.status]));
  });
  assert.deepEqual(report.testResults.map(file => file.name).sort(), files.map(([file]) => file).sort());
  assert.equal(report.numTotalTests, expected.length);
  assert.equal(report.numFailedTests, 0);
  assert.equal(report.numFailedTestSuites, 0);
  assert.deepEqual(actual.sort(), expected.sort(), 'Incomplete server results');
}
