/**
 * Why a machine could not get a Ticket's code, for the causes that a person can cure. A machine
 * sends one of these sentences as its failure text. The home reads the cause back from it, and
 * puts the machine's own name in place of "this machine".
 */
export type StartFailureCause =
  'git_missing' | 'github_not_connected' | 'github_other_account' | 'github_no_access';

export const GIT_MISSING = 'Git is missing on this machine.';
export function github_not_connected(repository: string): string {
  return `GitHub is not connected on this machine. The Worker could not get ${repository}.`;
}
/** Git keeps a sign-in of its own that works, and its account cannot open the repository. */
export function github_other_account(
  repository: string,
  git_account: string,
  connected_account: string,
): string {
  return `Git on this machine cannot open ${repository}. Git there uses the account ${git_account}, not ${connected_account}.`;
}
export function github_no_access(repository: string, account: string): string {
  return `GitHub does not let ${account} open ${repository} from this machine.`;
}

const REPOSITORY = '[\\w.-]+/[\\w.-]+';
const ACCOUNT = '[\\w-]+';
const SENTENCES: readonly (readonly [StartFailureCause, RegExp])[] = [
  ['git_missing', /Git is missing on this machine\./],
  [
    'github_not_connected',
    new RegExp(
      `GitHub is not connected on this machine\\. The Worker could not get ${REPOSITORY}\\.`,
    ),
  ],
  [
    'github_other_account',
    new RegExp(
      `Git on this machine cannot open ${REPOSITORY}\\. Git there uses the account ${ACCOUNT}, not ${ACCOUNT}\\.`,
    ),
  ],
  [
    'github_no_access',
    new RegExp(`GitHub does not let ${ACCOUNT} open ${REPOSITORY} from this machine\\.`),
  ],
];

/** The cause a machine's failure text names, with its sentence for `machine_name`, or null. */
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
