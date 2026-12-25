/** The programs on one machine that work with GitHub needs. */
export interface GitHubPrograms {
  readonly git_installed: boolean;
  /** GitHub's own tool. Regular Staff installs it when it is missing. */
  readonly gh_installed: boolean;
  /** A Mac without Git, which Apple's tools can install. */
  readonly apple_tools?: true;
  /** A Linux system without Git, when we know the command that installs it. */
  readonly git_command?: string;
}
export interface GitHubRepository {
  /** `owner/name` */
  readonly full_name: string;
  readonly default_branch: string;
}
/** A repository and the account that opens it. A Project from it keeps this account. */
export interface AccountRepository extends GitHubRepository {
  readonly account_id: string;
  /** The name of the account at GitHub. */
  readonly account: string | null;
}
/** The key that GitHub has among the machine controls. It is no backend, and no driver has it. */
export const GITHUB_CONTROL_KEY = 'github';
