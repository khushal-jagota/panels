import assert from 'node:assert/strict';
import test from 'node:test';
import { checkScope } from './check-scope.mjs';

test('prose can skip suites, but shared and unknown inputs restore all checks', () => {
  const prose = 'docs/deployment.md';
  assert.deepEqual(checkScope([prose]), {
    types: false, server: 'none', web: false, browser: false, desktop: false,
  });
  for (const path of ['server/shared/workflow.ts', 'server/skills/seeds/panels/SKILL.md',
    'web/site/unknown.bin', 'scripts/test-inventory.json']) {
    assert.deepEqual(checkScope([prose, path]), {
      types: true, server: 'all', web: true, browser: true, desktop: true,
    });
  }
});

test('mixed changes keep cross-project readers and the largest server suite', () => {
  const swift = 'ios/RegularStaff/Core/Theme/Theme.swift';
  const picture = 'site/pictures/review-upright.webp';
  const server = 'server/tests/watches.test.ts';
  assert.equal(checkScope([swift]).web, true);
  assert.equal(checkScope([swift]).types, true);
  assert.equal(checkScope([picture]).desktop, true);
  for (const paths of [[swift, picture, server], [server, picture, swift]]) {
    assert.deepEqual(checkScope(paths), {
      types: true, server: 'all', web: true, browser: false, desktop: true,
    });
  }
});
