/** A machine or its Git shows these sentences, and the home reads the cause back from the failure text. */
export type StartFailureCause =
  | 'model_required'
  | 'git_missing'
  | 'github_not_connected'
  | 'github_no_access'
  | 'account_removed'
  | 'account_not_signed_in'
  | 'account_not_in_cloud'
  | 'machine_code_old';

export const GIT_MISSING = 'Git is missing on this machine.';
export function github_not_connected(repository: string): string {
  return `GitHub is not connected. The Worker could not get ${repository}.`;
}
export function github_no_access(repository: string, account: string): string {
  return `GitHub does not let ${account} open ${repository}.`;
}
export const MACHINE_CODE_OLD = 'Update Regular Staff on this machine first.';
export const ACCOUNT_NOT_SIGNED_IN = 'This account is not signed in on this machine.';
export function account_not_signed_in(name: string): string {
  return ACCOUNT_NOT_SIGNED_IN.replace('This account', () => `The account "${name}"`);
}
/** A cloud computer uses only the sign-in that the home gives it. */
export function account_not_in_cloud(name: string, first_name: string): string {
  return `A cloud computer cannot use the account "${name}". Choose the account "${first_name}" (--account "${first_name}").`;
}
export function account_removed(name: string): string {
  return `The account "${name}" was removed.`;
}

const REPOSITORY = '[\\w.-]+/[\\w.-]+';
const SENTENCES: readonly (readonly [StartFailureCause, RegExp])[] = [
  ['model_required', /Choose a model first/],
  ['git_missing', /Git is missing on this machine\./],
  [
    'github_not_connected',
    new RegExp(`GitHub is not connected\\. The Worker could not get ${REPOSITORY}\\.`),
  ],
  ['github_no_access', new RegExp(`GitHub does not let .{1,100}? open ${REPOSITORY}\\.`)],
  ['account_removed', /The account "[^"\n]{1,24}" was removed\./],
  [
    'account_not_signed_in',
    /(?:This account|The account "[^"\n]{1,24}") is not signed in on this machine\./,
  ],
  [
    'account_not_in_cloud',
    /A cloud computer cannot use the account "[^"\n]{1,24}"\. Choose the account "([^"\n]{1,24})" \(--account "\1"\)\./,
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
