import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { publication_git } from '../environments/release/publication_identity.ts';
import {
  check,
  check_testflight,
  check_head_review,
  contract_digest,
  REVIEW_PATH,
} from './check.ts';
import { MINIMUM_SUPPORTED_BUILD } from './policy.ts';

test('publication accepts the committed reviewer and refuses a job-edited review', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-ios-head-'));
  const owner = new ChildProcesses();
  const execution = {
    child_processes: owner,
    signal: new AbortController().signal,
    deadline: performance.now() / 1000 + 15,
  };
  try {
    for (const name of [
      'server/package.json',
      'server/package-lock.json',
      'server/core/database/application_schema.json',
      'server/environments/release/migration_graph.json',
      'server/managers/page_cli/guidance.json',
      'server/executor/wire.schema.json',
    ]) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), '{}\n');
    }
    const review = {
      contract_sha256: await contract_digest(root),
      oldest_supported_build: MINIMUM_SUPPORTED_BUILD,
      decision: 'compatible',
      internal_testflight: {
        group: 'Team',
        build: MINIMUM_SUPPORTED_BUILD,
        expires_at: '2099-01-01T00:00:00Z',
        read_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        external_groups: [{ name: 'Beta', testers: 0 }],
      },
      evidence: 'Private committed-review fixture only, without publication or device approval.',
    };
    await mkdir(dirname(join(root, REVIEW_PATH)), { recursive: true });
    await writeFile(
      join(root, REVIEW_PATH),
      JSON.stringify({ ...review, oldest_supported_build: true }) + '\n',
    );
    await expect(check(root)).rejects.toThrow(
      "Review must name the policy's oldest supported build.",
    );
    await writeFile(join(root, REVIEW_PATH), JSON.stringify(review) + '\n');
    await check(root);
    await publication_git(root, ['init', '--template='], execution);
    await publication_git(root, ['add', '.'], execution);
    await publication_git(
      root,
      [
        '-c',
        'user.name=Fixture Reviewer',
        '-c',
        'user.email=fixture-reviewer@example.invalid',
        'commit',
        '-m',
        'Private iOS review fixture',
      ],
      execution,
    );
    const head = (await publication_git(root, ['rev-parse', 'HEAD'], execution)).trim();
    expect(await check_head_review(root, head, execution)).toEqual({
      ...review,
      review_commit: head,
      reviewer: { name: 'Fixture Reviewer', email: 'fixture-reviewer@example.invalid' },
    });
    await writeFile(
      join(root, REVIEW_PATH),
      JSON.stringify({
        ...review,
        evidence: 'A job-generated compatible verdict must never authorize publication.',
      }) + '\n',
    );
    await expect(check_head_review(root, head, execution)).rejects.toThrow('clean working tree');
  } finally {
    owner.seal();
    try {
      owner.force_kill(performance.now() / 1000);
    } finally {
      await owner.settled();
      await rm(root, { recursive: true, force: true });
    }
  }
}, 15_000);

test('a floor above 21 requires an available build for the current testers', () => {
  const now = Date.parse('2027-01-02T00:00:00Z');
  const external = { group: 'Panels beta', build: 23, expires_at: '2027-01-03T00:00:00Z' };
  const outside = (build: unknown) => check_testflight({ external_testflight: build }, 22, now);
  expect(check_testflight({}, 21, now)).toEqual({});
  expect(() => check_testflight({}, 22, now)).toThrow(/outside testers/);
  expect(() => outside({ ...external, build: 21 })).toThrow(/build of 22/);
  expect(() => outside({ ...external, expires_at: '2027-01-02T00:00:00Z' })).toThrow(/expired/);
  expect(outside(external)).toEqual({ external_testflight: external });

  const empty = { name: 'Public link', testers: 0 };
  const internal = {
    ...external,
    group: 'Team',
    build: 36,
    read_at: '2027-01-01T12:00:00Z',
    external_groups: [empty],
  };
  const inside = (changes: Record<string, unknown>) =>
    check_testflight({ internal_testflight: { ...internal, ...changes } }, 36, now);
  expect(inside({})).toEqual({ internal_testflight: internal });
  expect(inside({ read_at: '2027-01-02T00:05:00Z' }).internal_testflight?.build).toBe(36);
  for (const read_at of ['2027-01-01T11:59:59Z', '2027-01-02T00:05:01Z', undefined, 'invalid'])
    expect(() => inside({ read_at })).toThrow(/reading/);
  for (const external_groups of [
    undefined,
    [],
    ...[1, undefined, -1, 0.5, '0', null].map((testers) => [empty, { name: 'Other', testers }]),
  ])
    expect(() => inside({ external_groups })).toThrow(/outside/);
  expect(() => inside({ build: 35 })).toThrow(/build of 36/);
  expect(() => inside({ expires_at: undefined })).toThrow(/expiry/);
  expect(() => inside({ expires_at: '2027-01-02T00:00:00Z' })).toThrow(/expired/);
  expect(() =>
    check_testflight({ external_testflight: external, internal_testflight: internal }, 22, now),
  ).toThrow(/only one/);
});
