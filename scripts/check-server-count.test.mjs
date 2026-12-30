import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import ServerCount, { checkReport } from './server-count.mjs';

function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), 'server-count-'));
  const previous = process.env.RUNNER_TEMP;
  process.env.RUNNER_TEMP = temp;
  t.after(() => {
    if (previous === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = previous;
    rmSync(temp, { recursive: true, force: true });
  });
  const files = ['run', 'skip'].map(mode => ({
    moduleId: resolve('server', mode + '.test.ts'),
    errors: () => [],
    children: {
      allSuites: () => [],
      allTests: () => [{
        id: mode, name: mode, parent: { type: 'module' }, options: { mode },
        result: () => ({ state: mode === 'run' ? 'passed' : 'skipped' }),
      }],
    },
  }));
  const reporter = new ServerCount();
  reporter.expected = files.map(file => file.moduleId);
  reporter.ctx = { config: {}, globTestSpecifications: async () => files };
  return { reporter, files, temp };
}

test('an exclude shared by discovery and execution cannot hide the skipped file', async t => {
  const { reporter, files } = fixture(t);
  files.pop();
  await assert.rejects(reporter.onTestRunStart(files), /Incomplete server test files/);
});

test('filtering by name can leave all files and case rows present', async t => {
  const { reporter, files } = fixture(t);
  reporter.ctx.config.testNamePattern = /one/;
  await assert.rejects(reporter.onTestRunStart(files), /Filtered server run/);
});

test('a queued file at the end cannot replace its collection event', t => {
  const { reporter, files, temp } = fixture(t);
  reporter.onTestModuleCollected(files[0]);
  assert.throws(() => reporter.onTestRunEnd(files, [], 'passed'), /Missing collection/);
  assert.deepEqual(readdirSync(temp), []);
});

test('interruption or a late error invalidates even a complete set of cases', t => {
  const { reporter, files, temp } = fixture(t);
  for (const file of files) reporter.onTestModuleCollected(file);
  assert.throws(() => reporter.onTestRunEnd(files, [new Error('late')], 'passed'), /Unhandled/);
  const old = process.exitCode;
  try {
    reporter.onTestRunEnd(files, [], 'interrupted');
    assert.equal(process.exitCode, 1);
    assert.deepEqual(readdirSync(temp), []);
  } finally {
    process.exitCode = old;
  }
});

test('runtime totals alone cannot replace a skipped case or file', t => {
  const { reporter, files } = fixture(t);
  for (const file of files) reporter.onTestModuleCollected(file);
  reporter.onTestRunEnd(files, [], 'passed');
  const report = {
    numPassedTests: 1, numPendingTests: 1, numTodoTests: 0, numFailedTests: 0,
    numFailedTestSuites: 0, numTotalTests: 2,
    testResults: files.map(({ moduleId }, i) => ({
      name: moduleId, status: 'passed',
      assertionResults: [{ ancestorTitles: [], title: i ? 'skip' : 'run', status: i ? 'skipped' : 'passed' }],
    })),
  };
  checkReport(report, 'all');
  checkReport(report, 'imports', 'run.test.ts skip.test.ts');
  assert.throws(() => checkReport(report, 'upgrades', 'run.test.ts skip.test.ts'), /selection/);
  assert.throws(() => checkReport(report, 'imports', 'run.test.ts absent.test.ts'), /Missing selected/);
  report.testResults[1].assertionResults.length = 0;
  assert.throws(() => checkReport(report, 'all'), /Incomplete server results/);
  report.testResults.pop();
  assert.throws(() => checkReport(report, 'all'));
});
