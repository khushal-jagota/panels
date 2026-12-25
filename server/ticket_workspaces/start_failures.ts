/** Git shows these sentences on a machine, and the home reads the cause back from the failure text. */
export type StartFailureCause = 'git_missing' | 'github_not_connected' | 'github_no_access';

export const GIT_MISSING = 'Git is missing on this machine.';
export function github_not_connected(repository: string): string {
  return `GitHub is not connected. The Worker could not get ${repository}.`;
}
export function github_no_access(repository: string, account: string): string {
  return `GitHub does not let ${account} open ${repository}.`;
}

const REPOSITORY = '[\\w.-]+/[\\w.-]+';
const SENTENCES: readonly (readonly [StartFailureCause, RegExp])[] = [
  ['git_missing', /Git is missing on this machine\./],
  [
    'github_not_connected',
    new RegExp(`GitHub is not connected\\. The Worker could not get ${REPOSITORY}\\.`),
  ],
  ['github_no_access', new RegExp(`GitHub does not let .{1,100}? open ${REPOSITORY}\\.`)],
];

export function read_start_failure(
  detail: string,
  machine_name: string,
): { readonly cause: StartFailureCause; readonly sentence: string } | null {
  for (const [cause, pattern] of SENTENCES) {
    const match = pattern.exec(detail);
    if (match !== null)
      return { cause, sentence: match[0].replace('this machine', () => machine_name) };
  }
  return null;
}
