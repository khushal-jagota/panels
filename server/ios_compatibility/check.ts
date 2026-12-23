import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { is_object } from '../environments/updates/codec.ts';
import { validate_app_sha } from '../environments/release/logic/manifest.ts';
import {
  publication_git,
  require_clean_publication_source,
} from '../environments/release/publication_identity.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
import { MINIMUM_SUPPORTED_BUILD } from './policy.ts';

export const REVIEW_PATH = 'server/ios_compatibility/review.json';
const excluded_components = new Set(['node_modules', 'tests', 'testing']);
const excluded_paths = new Set([
  'server/test_host.ts',
  'server/vitest.config.ts',
  'server/executor/tools',
]);
const fixed_paths = [
  'server/package.json',
  'server/package-lock.json',
  'server/core/database/application_schema.json',
  'server/environments/release/migration_graph.json',
  'server/managers/page_cli/guidance.json',
  'server/executor/wire.schema.json',
  ...BUILT_IN_MANIFESTS.flatMap(({ manifest }) => manifest.install?.release_files ?? []).filter(
    (path) => path.startsWith('src/planner/'),
  ),
];

function compare_components(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0)!);
  const b = Array.from(right, (character) => character.codePointAt(0)!);
  for (let index = 0; index < Math.min(a.length, b.length); index++)
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}
function compare_paths(left: string, right: string): number {
  const a = left.split('/'),
    b = right.split('/');
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const order = compare_components(a[index]!, b[index]!);
    if (order) return order;
  }
  return a.length - b.length;
}

export async function contract_paths(root: string): Promise<readonly string[]> {
  const paths = [...fixed_paths];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      if (excluded_components.has(entry.name)) continue;
      const path = directory + '/' + entry.name;
      if (excluded_paths.has(path)) continue;
      if (entry.isDirectory()) await visit(path);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) paths.push(path);
    }
  }
  await visit('server');
  return paths.sort(compare_paths);
}

export async function contract_digest(root: string): Promise<string> {
  const digest = createHash('sha256');
  for (const path of await contract_paths(root)) {
    digest.update(path + '\0', 'utf8');
    digest.update(await readFile(join(root, path)));
    digest.update('\0');
  }
  return digest.digest('hex');
}

interface TestFlightBuild {
  readonly group: string;
  readonly build: number;
  readonly expires_at: string;
}

interface TestFlightEvidence {
  readonly external_testflight?: TestFlightBuild;
  readonly internal_testflight?: TestFlightBuild & {
    readonly read_at: string;
    readonly external_groups: readonly { name: string; testers: number }[];
  };
}

interface IosReview extends TestFlightEvidence {
  readonly contract_sha256: string;
  readonly oldest_supported_build: number;
  readonly decision: 'compatible' | 'minimum_raised';
  readonly evidence: string;
}

// The floor of 21 predates the external TestFlight group and lets the first public beta qualify.
const PRE_EXTERNAL_TESTFLIGHT_BUILD = 21;

function utc_time(value: unknown, field: string): number {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().replace('.000Z', 'Z') !== value)
    throw new Error(`Record the ${field} in UTC (YYYY-MM-DDTHH:mm:ssZ).`);
  return time;
}

function check_build(
  value: unknown,
  required_build: number,
  now: number,
  audience: 'internal' | 'external',
): TestFlightBuild {
  if (
    !is_object(value) ||
    typeof value.group !== 'string' ||
    !value.group.trim() ||
    typeof value.build !== 'number' ||
    !Number.isSafeInteger(value.build) ||
    value.build < required_build
  )
    throw new Error(
      `Record a build of ${required_build} or higher available to ${audience === 'external' ? 'outside' : 'internal'} testers in TestFlight.`,
    );
  const { expires_at } = value;
  const expires = utc_time(expires_at, `${audience} TestFlight build expiry`);
  if (expires <= now)
    throw new Error(`Replace the expired ${audience} TestFlight build with an available build.`);
  return { group: value.group, build: value.build, expires_at: String(expires_at) };
}

export function check_testflight(
  review: Record<string, unknown>,
  required_build: number,
  now = Date.now(),
): TestFlightEvidence {
  const { external_testflight: external, internal_testflight: internal } = review;
  if (internal === undefined) {
    if (external === undefined) {
      if (required_build <= PRE_EXTERNAL_TESTFLIGHT_BUILD) return {};
      throw new Error(
        'Record a TestFlight build for outside testers or a fresh internal record with no outside testers.',
      );
    }
    return { external_testflight: check_build(external, required_build, now, 'external') };
  }
  if (external !== undefined) throw new Error('Keep only one TestFlight record in the review.');
  if (!is_object(internal)) throw new Error('Record the internal TestFlight details from Mac 1.');
  const build = check_build(internal, required_build, now, 'internal');
  const read = utc_time(internal.read_at, 'TestFlight reading time');
  if (now - read > 12 * 60 * 60 * 1000 || read - now > 5 * 60 * 1000)
    throw new Error(
      'Refresh the TestFlight reading on Mac 1 within 12 hours of publication and check the clock.',
    );
  if (!Array.isArray(internal.external_groups) || !internal.external_groups.length)
    throw new Error('List every outside TestFlight group with its tester count.');
  const external_groups = internal.external_groups.map((group: unknown) => {
    if (
      !is_object(group) ||
      typeof group.name !== 'string' ||
      !group.name.trim() ||
      typeof group.testers !== 'number' ||
      !Number.isSafeInteger(group.testers) ||
      group.testers < 0
    )
      throw new Error('Record each outside group name and its nonnegative whole tester count.');
    if (group.testers !== 0)
      throw new Error('Record an external TestFlight build because an outside group has testers.');
    return { name: group.name, testers: group.testers };
  });
  return { internal_testflight: { ...build, read_at: String(internal.read_at), external_groups } };
}

async function validate_review(root: string, value: unknown): Promise<IosReview> {
  if (!is_object(value)) throw new Error('iOS compatibility review must be an object');
  const digest = await contract_digest(root);
  if (value.contract_sha256 !== digest)
    throw new Error(
      'Native-facing contracts changed. Review iOS compatibility and refresh the source-bound review.',
    );
  if (value.oldest_supported_build !== MINIMUM_SUPPORTED_BUILD)
    throw new Error("Review must name the policy's oldest supported build.");
  if (value.decision !== 'compatible' && value.decision !== 'minimum_raised')
    throw new Error('Record compatible or minimum_raised after review.');
  if (typeof value.evidence !== 'string' || Array.from(value.evidence.trim()).length < 40)
    throw new Error(
      'Record concrete check evidence, or the break that required a minimum increase.',
    );
  return {
    contract_sha256: digest,
    oldest_supported_build: MINIMUM_SUPPORTED_BUILD,
    decision: value.decision,
    evidence: value.evidence,
    ...check_testflight(value, MINIMUM_SUPPORTED_BUILD),
  };
}

export async function check(root: string, review_path = join(root, REVIEW_PATH)): Promise<void> {
  await validate_review(
    root,
    JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await readFile(review_path),
      ),
    ),
  );
}

export interface CommittedIosReview extends IosReview {
  readonly review_commit: string;
  readonly reviewer: { readonly name: string; readonly email: string };
}

/**
 * Publication reads only the committed review, never a verdict that the publication job writes.
 */
export async function check_head_review(
  root: string,
  expected_sha: string,
  execution: ReleaseExecution,
): Promise<CommittedIosReview> {
  await require_clean_publication_source(root, expected_sha, execution);
  const review = await validate_review(
    root,
    JSON.parse(await publication_git(root, ['show', `HEAD:${REVIEW_PATH}`], execution)),
  );
  const author = (
    await publication_git(
      root,
      ['log', '-1', '--pretty=format:%H%x00%an%x00%ae%x00', 'HEAD', '--', REVIEW_PATH],
      execution,
    )
  ).split('\0');
  if (author.length !== 4 || author[3] !== '' || !author[1] || !author[2])
    throw new Error('Committed iOS review has no complete author identity');
  const review_commit = validate_app_sha(author[0], 'review commit');
  await require_clean_publication_source(root, expected_sha, execution);
  return {
    ...review,
    review_commit,
    reviewer: { name: author[1], email: author[2] },
  };
}
