export interface GitHubStatus {
  readonly git_installed: boolean;
  /** GitHub's own tool, `gh`, which keeps the sign-in. */
  readonly gh_installed: boolean;
  /** A Mac without Git, which Apple's tools can install. */
  readonly apple_tools?: true;
  /** A Linux system without Git, when we know the command that installs it. */
  readonly git_command?: string;
  /** 'unknown': GitHub did not answer, so nobody can say. */
  readonly state: 'connected' | 'not_connected' | 'unknown';
  readonly account: string | null;
  readonly installing_gh?: boolean;
  readonly gh_install_failure?: string;
}
export interface GitHubRepository {
  /** `owner/name` */
  readonly full_name: string;
  readonly default_branch: string;
}
/** The key that GitHub has among the machine controls. It is no backend, and no driver has it. */
export const GITHUB_CONTROL_KEY = 'github';
