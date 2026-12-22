/** GitHub on one machine: who is signed in there, and the code that the account can change. */
export interface GitHubStatus {
  readonly git_installed: boolean;
  /** GitHub's own tool, `gh`, which keeps the sign-in. */
  readonly gh_installed: boolean;
  /** 'unknown': GitHub did not answer, so nobody can say. */
  readonly state: 'connected' | 'not_connected' | 'unknown';
  readonly account: string | null;
}
export interface GitHubRepository {
  /** `owner/name` */
  readonly full_name: string;
  readonly default_branch: string;
  readonly is_private: boolean;
}
/** The key that GitHub has among the machine controls. It is no backend, and no driver has it. */
export const GITHUB_CONTROL_KEY = 'github';
