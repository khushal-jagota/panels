/**
 * GitHub on this machine, through GitHub's own tool `gh`. The tool keeps the sign-in, and Git
 * asks the tool for it. Regular Staff stores no sign-in: a token is only in memory here, while
 * GitHub is asked whether Git's own saved sign-in still works. No text from `gh` or Git that can
 * hold one is logged or returned.
 */
import { homedir } from 'node:os';
import { BackendCommands } from '../conversation/snapshot/commands.ts';
import type { CommandOutcome } from '../conversation/snapshot/contracts.ts';
import { driver_environment } from '../drivers/core/environment.ts';
import { SignInUnavailable } from '../drivers/core/sign_in.ts';
import type { DriverSignInController, SignInSession } from '../drivers/core/sign_in.ts';
import { SignInEngine } from '../drivers/sign_in/engine.ts';
import type { SignInReading } from '../drivers/sign_in/engine.ts';
import { git } from '../environments/ticket_scratch/collect.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
} from '../lifecycle/contracts.ts';
import {
  github_no_access,
  github_not_connected,
  github_other_account,
} from '../ticket_workspaces/start_failures.ts';
import type { GitHubRepository, GitHubStatus } from './contracts.ts';
import { github_repository, uses_github_sign_in } from './logic/repository.ts';

const HOST = 'github.com';
/** `gh` can renew an expiring sign-in during any call, and a stop in the middle can lose it. */
const GH_SECONDS = 60;
const LIST_SECONDS = 100;
const GITHUB_ANSWER_SECONDS = 15;
/** Git's own words when GitHub wants a sign-in, or hides the repository from the one it got. */
const REFUSED =
  /could not read (?:Username|Password)|Authentication failed|Invalid username or (?:password|token)|Repository not found|fatal: repository '[^']*' not found|returned error: 40[13]\b|Write access to repository not granted/i;

type GitSignIn =
  /** Git has no saved sign-in for GitHub, or GitHub refuses the one it has. */
  | { readonly works: false }
  /** `account` is null when GitHub did not name it. */
  | { readonly works: true; readonly account: string | null };

export interface GitHubMachineOptions {
  /** The machine account's own environment. Only the names an agent gets are used from it. */
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  executable_path(name: string): string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  /** Where GitHub answers questions about a sign-in. */
  readonly api?: string;
}

export class GitHubMachine {
  private readonly options: GitHubMachineOptions;
  private readonly commands: BackendCommands;
  private readonly engine: SignInEngine;
  readonly sign_in: DriverSignInController;

  constructor(options: GitHubMachineOptions) {
    this.options = options;
    this.commands = new BackendCommands(options.one_shot_children);
    this.engine = new SignInEngine({
      label: 'GitHub',
      manifest: {
        sign_in: {
          kind: 'command',
          // The rights `gh auth login` asks for in a terminal when Git uses its sign-in.
          arguments: [
            ...['auth', 'login', '--hostname', HOST, '--git-protocol', 'https'],
            ...['--web', '--scopes', 'workflow'],
          ],
          environment: GH_ENVIRONMENT,
          link: /https:\/\/github\.com\/login\/device\b/,
          code: /\b([0-9A-Z]{4}-[0-9A-Z]{4})\b/,
        },
      },
      environment: options.environment,
      home: null,
      executable: () => this.gh(),
      child_processes: options.child_processes,
      read_login: (signal) => this.read_new_sign_in(signal),
    });
    this.sign_in = {
      read: () => this.engine.read(),
      start: () => this.start(),
      cancel: (session_id) => this.engine.cancel(session_id),
      sign_out: () => this.sign_out(),
    };
  }

  async status(signal?: AbortSignal): Promise<GitHubStatus> {
    const gh_installed = this.options.executable_path('gh') !== null;
    const [git_installed, login] = await Promise.all([
      this.git_is_installed(signal),
      gh_installed ? this.login(signal) : ({ status: 'unauthenticated', account: null } as const),
    ]);
    return {
      git_installed,
      gh_installed,
      state:
        login.status === 'authenticated'
          ? 'connected'
          : login.status === 'unauthenticated'
            ? 'not_connected'
            : 'unknown',
      account: login.account,
    };
  }

  /** The repositories the account can push to, the latest change first. */
  async repositories(signal?: AbortSignal): Promise<GitHubRepository[]> {
    const answer = await this.run_gh(
      [
        ...['api', '--hostname', HOST, '--paginate', 'user/repos?per_page=100&sort=pushed'],
        '--jq',
        '.[] | select(.archived | not) | select(.permissions.push) | {full_name, default_branch, is_private: .private}',
      ],
      LIST_SECONDS,
      signal,
    );
    if (answer.exit_code !== 0)
      throw new SignInUnavailable(
        reads_signed_out(answer)
          ? 'GitHub is not connected on this machine.'
          : 'GitHub did not answer with the list of code. Try again.',
      );
    // A sign-in that came from the person's own terminal can be unknown to Git.
    await this.let_git_sign_in(signal);
    return answer.standard_output
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as GitHubRepository);
  }

  /** Git takes `gh`'s sign-in for GitHub from now on, in place of the one it used. */
  async use_for_git(signal?: AbortSignal): Promise<void> {
    const answer = await this.run_gh(['auth', 'setup-git', '--hostname', HOST], GH_SECONDS, signal);
    if (answer.exit_code !== 0)
      throw new SignInUnavailable('Git on this machine did not take the GitHub sign-in.');
  }

  /** See `WorkspaceOptions.explain_refused_clone`. */
  async explain_refused_clone(
    repository_url: string,
    stderr: string,
  ): Promise<'retry' | { readonly sentence: string } | null> {
    if (!uses_github_sign_in(repository_url) || !REFUSED.test(stderr)) return null;
    const repository = github_repository(repository_url)!;
    const [login, saved] = await Promise.all([
      this.options.executable_path('gh') === null
        ? ({ status: 'unauthenticated', account: null } as const)
        : this.login(),
      this.git_sign_in(),
    ]);
    if (login.status === 'unknown') return null;
    const connected = login.status === 'authenticated';
    if (!saved.works) {
      if (!connected) return { sentence: github_not_connected(repository) };
      await this.use_for_git();
      return 'retry';
    }
    if (!connected) return { sentence: github_no_access(repository, saved.account) };
    const opens = await this.run_gh(
      ['api', '--hostname', HOST, `repos/${repository}`, '--silent'],
      GH_SECONDS,
    );
    return {
      sentence:
        opens.exit_code === 0 && saved.account !== login.account
          ? github_other_account(repository, saved.account, login.account!)
          : github_no_access(repository, login.account),
    };
  }

  shutdown(options?: StopOptions): Promise<void> {
    return this.engine.shutdown(options);
  }

  private gh(): string {
    const path = this.options.executable_path('gh');
    if (path === null) throw new SignInUnavailable("GitHub's tool gh is missing on this machine.");
    return path;
  }
  private async git_is_installed(signal?: AbortSignal): Promise<boolean> {
    const answer = await this.git(['--version'], signal).catch((error: unknown) => {
      signal?.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    // A Mac without Apple's tools has a `git` that only offers to install them.
    return answer?.returncode === 0;
  }
  /** A machine that is connected already needs no code. */
  private async start(): Promise<SignInSession> {
    if (!(await this.git_is_installed()))
      throw new SignInUnavailable('Git is missing on this machine. Install it, then try again.');
    const login = await this.login();
    if (login.status !== 'authenticated') return this.engine.start();
    await this.let_git_sign_in();
    const now = new Date();
    return {
      session_id: 'connected',
      state: 'confirmed',
      verification_url: null,
      user_code: null,
      started_at: now,
      deadline_at: now,
      detail: 'Signed in.',
      account_label: login.account,
      paste: null,
    };
  }
  /** A new sign-in counts once GitHub answers to it and Git can use it. */
  private async read_new_sign_in(signal: AbortSignal): Promise<SignInReading> {
    const login = await this.login(signal);
    if (login.status === 'authenticated') await this.let_git_sign_in(signal);
    return { status: login.status, account_label: login.account };
  }
  private async sign_out(): Promise<void> {
    const session = this.engine.read();
    if (session !== null) await this.engine.cancel(session.session_id);
    const login = await this.login();
    if (login.status === 'unknown')
      throw new SignInUnavailable('GitHub did not answer, so nothing changed. Try again.');
    if (login.account !== null) await this.end_sign_in(login.account);
    // Git goes back to what it used before. A machine that never had these lines answers 5.
    await this.git([
      ...['config', '--global', '--unset-all', `credential.https://${HOST}.helper`],
      '^$|auth git-credential$',
    ]);
  }
  private async end_sign_in(account: string): Promise<void> {
    const logout = ['auth', 'logout', '--hostname', HOST];
    const help = (await this.run_gh([...logout, '--help'], GH_SECONDS)).standard_output;
    // Since the version with this option, `gh` ends the sign-in at GitHub itself.
    if (!help.includes('--no-revoke')) await this.revoke();
    // An account can stand beside others since the version with this option.
    if (help.includes('--user')) logout.push('--user', account);
    const answer = await this.run_gh(logout, GH_SECONDS, undefined, {
      // `gh` also removes GitHub sign-ins from Git's own helpers. Those are the person's.
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    });
    if (answer.exit_code !== 0)
      throw new SignInUnavailable('GitHub did not confirm the end of the sign-in. Try again.');
  }
  /** Ends the sign-in at GitHub first. A failure leaves it in place, so the person can try again. */
  private async revoke(): Promise<void> {
    const token = await this.run_gh(['auth', 'token', '--hostname', HOST], GH_SECONDS);
    const response = await this.ask_github('credentials/revoke', {
      method: 'POST',
      body: JSON.stringify({ credentials: [token.standard_output.trim()] }),
    }).catch(() => null);
    if (token.exit_code !== 0 || !response?.ok)
      throw new SignInUnavailable('GitHub did not confirm the end of the sign-in. Try again.');
  }

  /** Who `gh` is signed in as. Only a clear answer from GitHub counts as signed out. */
  private async login(
    signal?: AbortSignal,
  ): Promise<{ readonly status: SignInReading['status']; readonly account: string | null }> {
    const answer = await this.run_gh(
      ['api', '--hostname', HOST, 'user', '--jq', '.login'],
      GH_SECONDS,
      signal,
    );
    const account = answer.standard_output.trim();
    if (answer.exit_code === 0 && account !== '') return { status: 'authenticated', account };
    return { status: reads_signed_out(answer) ? 'unauthenticated' : 'unknown', account: null };
  }
  /** Leaves a Git that reaches GitHub alone. Any other Git takes `gh`'s sign-in. */
  private async let_git_sign_in(signal?: AbortSignal): Promise<void> {
    if (!(await this.git_sign_in(signal)).works) await this.use_for_git(signal);
  }
  private async git_sign_in(signal?: AbortSignal): Promise<GitSignIn> {
    const answer = await this.git(
      ['-c', 'core.askPass=', '-c', 'credential.interactive=false', 'credential', 'fill'],
      signal,
      `protocol=https\nhost=${HOST}\n\n`,
    );
    const password = /^password=(.+)$/m.exec(answer.stdout)?.[1];
    if (answer.returncode !== 0 || password === undefined) return { works: false };
    const response = await this.ask_github('user', {
      headers: { authorization: `Bearer ${password}` },
      signal,
    }).catch(() => {
      signal?.throwIfAborted();
      return null;
    });
    if (response?.status === 401) return { works: false };
    // No answer is no reason to replace what the person set up.
    if (!response?.ok) return { works: true, account: null };
    const { login } = (await response.json()) as { login?: unknown };
    return { works: true, account: typeof login === 'string' ? login : null };
  }

  private ask_github(path: string, init: RequestInit): Promise<Response> {
    const limit = AbortSignal.timeout(GITHUB_ANSWER_SECONDS * 1000);
    return fetch(`${this.options.api ?? `https://api.${HOST}`}/${path}`, {
      ...init,
      redirect: 'error',
      headers: { ...init.headers, accept: 'application/vnd.github+json', 'user-agent': 'panels' },
      signal: init.signal ? AbortSignal.any([init.signal, limit]) : limit,
    });
  }
  private run_gh(
    args: readonly string[],
    timeout_seconds: number,
    signal?: AbortSignal,
    environment_overrides?: Readonly<Record<string, string>>,
  ): Promise<CommandOutcome> {
    return this.commands.run(
      [this.gh(), ...args],
      { timeout_seconds, signal, environment_overrides },
      this.environment(),
    );
  }
  private git(args: readonly string[], signal?: AbortSignal, input?: string) {
    return git(
      this.options.environment.HOME ?? homedir(),
      args,
      {
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(GH_SECONDS * 1000)])
          : AbortSignal.timeout(GH_SECONDS * 1000),
        git_execution: {
          children: this.options.one_shot_children,
          environment: this.environment(),
        },
      },
      input,
    );
  }
  /** The sign-in is the one a Worker's own `gh` and Git find, so a stray GH_TOKEN stays out. */
  private environment(): Record<string, string> {
    return {
      ...driver_environment(this.options.environment, undefined, ['LANG']),
      ...GH_ENVIRONMENT,
    };
  }
}

const GH_ENVIRONMENT = {
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  // Git Credential Manager must not open a window on a machine that nobody looks at.
  GCM_INTERACTIVE: 'never',
} as const;
function reads_signed_out(answer: CommandOutcome): boolean {
  // `gh` exits with 4 when it has no sign-in at all.
  return answer.exit_code === 4 || /HTTP 401|gh auth login/.test(answer.standard_error);
}
