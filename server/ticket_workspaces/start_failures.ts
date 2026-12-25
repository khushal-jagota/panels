/** A machine sends these sentences as failure text, and the home reads the cause back from them. */
export type StartFailureCause =
  | 'git_missing'
  | 'github_not_connected'
  | 'github_other_account'
  | 'github_no_access'
  | 'account_removed'
  | 'account_not_signed_in'
  | 'machine_code_old';

export const GIT_MISSING = 'Git is missing on this machine.';
export function github_not_connected(repository: string): string {
  return `GitHub is not connected on this machine. The Worker could not get ${repository}.`;
}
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
export const MACHINE_CODE_OLD = 'Update Regular Staff on this machine first.';
export const ACCOUNT_NOT_SIGNED_IN = 'This account is not signed in on this machine.';
export function account_not_signed_in(name: string): string {
  return ACCOUNT_NOT_SIGNED_IN.replace('This account', () => `The account "${name}"`);
}
export function account_removed(name: string): string {
  return `The account "${name}" was removed.`;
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
  ['account_removed', /The account "[^"\n]{1,24}" was removed\./],
  [
    'account_not_signed_in',
    /(?:This account|The account "[^"\n]{1,24}") is not signed in on this machine\./,
  ],
  ['machine_code_old', /Update Regular Staff on this machine first\./],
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
