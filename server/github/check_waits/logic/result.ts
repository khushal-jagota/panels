/** What the checks of one pull request mean for an agent that waits for them. */

export interface PullRequestCheck {
  readonly name: string;
  /** What started it. The same name from another source is another check. */
  readonly source: string;
  readonly state: 'passed' | 'failed' | 'cancelled' | 'running';
  readonly required: boolean;
  /** Null while the check waits for a machine. */
  readonly started_at: string | null;
}
export interface PullRequestChecks {
  readonly state: 'open' | 'merged' | 'closed';
  /** Null while GitHub still finds out. */
  readonly conflicts: boolean | null;
  /** Why GitHub does not merge it even with green checks. */
  readonly blocked: 'draft' | 'behind' | 'other' | null;
  readonly commit: string;
  readonly checks: readonly PullRequestCheck[];
  /** False when GitHub did not give all checks, for example because there are too many. */
  readonly complete: boolean;
  /** The checks that the target branch requires. */
  readonly required: readonly string[];
}
export type ChecksResult =
  /** `sure`: one look is enough. GitHub can show the others for some seconds after a push. */
  | { readonly state: 'done'; readonly sure: boolean; readonly words: string }
  | { readonly state: 'running'; readonly names: readonly string[] };

const BLOCKED = {
  draft: ' It is still a draft.',
  behind: ' Its branch is behind the target branch, and GitHub wants it up to date.',
  other: ' GitHub still blocks the merge, for example because a review is missing.',
};
const names_of = (checks: readonly PullRequestCheck[]): string[] => [
  ...new Set(checks.map(({ name }) => name)),
];
export const quoted = (names: readonly string[]): string =>
  names.map((name) => `“${name}”`).join(', ');

/** A second run on the same commit stands beside the first one, which is often cancelled. */
function newest_runs(checks: readonly PullRequestCheck[]): PullRequestCheck[] {
  const newest = new Map<string, PullRequestCheck>();
  for (const check of checks) {
    const key = JSON.stringify([check.source, check.name]);
    const other = newest.get(key);
    if (
      !other ||
      check.started_at === null ||
      (other.started_at !== null && check.started_at > other.started_at)
    )
      newest.set(key, check);
  }
  return [...newest.values()];
}

export function checks_result(pull: PullRequestChecks): ChecksResult {
  const done = (words: string, sure: boolean): ChecksResult => ({ state: 'done', sure, words });
  if (pull.state !== 'open') return done(`It is ${pull.state}.`, true);
  const at = ` on commit ${pull.commit.slice(0, 9)}.`;
  if (pull.conflicts)
    return done(`It cannot merge. It has conflicts with its target branch${at}`, true);
  const checks = newest_runs(pull.checks);
  const required = new Set([...pull.required, ...names_of(checks.filter((item) => item.required))]);
  const counted = required.size ? checks.filter(({ name }) => required.has(name)) : checks;
  const failed = counted.filter(({ state }) => state === 'failed');
  if (failed.length) return done(`Failed: ${quoted(names_of(failed))}${at}`, true);
  const cancelled = counted.filter(({ state }) => state === 'cancelled');
  if (cancelled.length) return done(`Cancelled: ${quoted(names_of(cancelled))}${at}`, false);
  // A required check that GitHub does not show yet did not start.
  const missing = [...required].filter((name) => !counted.some((check) => check.name === name));
  const names = [...names_of(counted.filter(({ state }) => state === 'running')), ...missing];
  const all_shown = required.size > 0 || pull.complete;
  if (names.length || !counted.length || pull.conflicts === null || !all_shown)
    return { state: 'running', names };
  const optional = checks.filter(
    (check) => !counted.includes(check) && ['failed', 'cancelled'].includes(check.state),
  );
  return done(
    `${required.size ? 'All required checks' : 'All checks'} passed${at}` +
      (optional.length ? ` Not required, and not green: ${quoted(names_of(optional))}.` : '') +
      (pull.blocked ? BLOCKED[pull.blocked] : ''),
    false,
  );
}
