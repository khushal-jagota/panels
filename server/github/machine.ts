/** `gh` keeps the sign-in. No text of `gh` or Git that can hold a token is logged or returned. */
import { access, appendFile, mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { managed_root } from '../conversation/snapshot/bundled.ts';
import { BackendCommands } from '../conversation/snapshot/commands.ts';
import type { CommandOutcome } from '../conversation/snapshot/contracts.ts';
import { driver_environment } from '../drivers/core/environment.ts';
import { SignInUnavailable } from '../drivers/core/sign_in.ts';
import type { DriverSignInController, SignInSession } from '../drivers/core/sign_in.ts';
import { SignInEngine } from '../drivers/sign_in/engine.ts';
import type { SignInReading } from '../drivers/sign_in/engine.ts';
import { is_record } from '../core/records.ts';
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
import type { TicketPullRequest } from '../executor/wire.generated.ts';
import type { GitHubRepository, GitHubStatus } from './contracts.ts';
import { git_install_command } from './logic/git_command.ts';
import { github_repository, uses_github_sign_in } from './logic/repository.ts';

const HOST = 'github.com';
const GH_SECONDS = 60;
const LIST_SECONDS = 100;
const NO_ANSWER = 'GitHub did not answer, so nothing changed. Try again.';
const GITHUB_ANSWER_SECONDS = 15;
/** Git's own words when GitHub wants a sign-in, or hides the repository from the one it got. */
const TICKET_PULL_REQUESTS = `query($search: String!) { search(query: $search, type: ISSUE, first: 50) {
  nodes { ... on PullRequest { number title url state isDraft additions deletions baseRefName
    headRefName repository { nameWithOwner } headRepository { nameWithOwner } } } } }`;
const REFUSED =
  /could not read (?:Username|Password)|Authentication failed|Invalid username or (?:password|token)|Repository not found|fatal: repository '[^']*' not found|returned error: 40[13]\b|Write access to repository not granted/i;

type GitSignIn =
  /** Git has no saved sign-in for GitHub, or GitHub refuses the one it has. */
  | { readonly state: 'none' }
  | { readonly state: 'works'; readonly account: string }
  /** GitHub did not say. That is no reason to replace what the person set up. */
  | { readonly state: 'unknown' };

export interface GitHubMachineOptions {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  executable_path(name: string): string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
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
      read_login: () => this.read_new_sign_in(),
    });
    this.sign_in = {
      read: () => this.engine.read(),
      start: () => this.start(),
      cancel: (session_id) => this.engine.cancel(session_id),
      sign_out: () => this.sign_out(),
    };
  }

  async status(): Promise<GitHubStatus> {
    const gh_installed = this.options.executable_path('gh') !== null;
    const [git_installed, login] = await Promise.all([
      this.git_is_installed(),
      gh_installed ? this.login() : ({ status: 'unauthenticated', account: null } as const),
    ]);
    const git_command = git_installed
      ? undefined
      : git_install_command(await readFile('/etc/os-release', 'utf8').catch(() => ''));
    return {
      git_installed,
      gh_installed,
      ...(!git_installed && process.platform === 'darwin' ? { apple_tools: true as const } : {}),
      ...(git_command === undefined ? {} : { git_command }),
      state:
        login.status === 'authenticated'
          ? 'connected'
          : login.status === 'unauthenticated'
            ? 'not_connected'
            : 'unknown',
      account: login.account,
    };
  }

  /** Opens Apple's own window on the Mac. The person agrees there, and Apple installs its tools. */
  async install_git(): Promise<void> {
    if (process.platform !== 'darwin')
      throw new SignInUnavailable('Install Git on this machine, then check again.');
    const { exit_code } = await this.commands.run(
      ['/usr/bin/xcode-select', '--install'],
      { timeout_seconds: GITHUB_ANSWER_SECONDS },
      this.environment(),
    );
    // It also refuses while its window is open already.
    if (exit_code !== 0 && !(await this.git_is_installed()))
      throw new SignInUnavailable("Apple's window did not open. Look on the Mac, then try again.");
  }

  /** The repositories the account can push to, the latest change first. */
  async repositories(): Promise<GitHubRepository[]> {
    const answer = await this.run_gh(
      [
        ...['api', '--hostname', HOST, '--paginate', 'user/repos?per_page=100&sort=pushed'],
        '--jq',
        '.[] | select(.archived | not) | select(.permissions.push) | {full_name, default_branch}',
      ],
      LIST_SECONDS,
    );
    if (answer.exit_code !== 0)
      throw new SignInUnavailable(
        reads_signed_out(answer)
          ? 'GitHub is not connected on this machine.'
          : 'GitHub did not answer with the list of code. Try again.',
      );
    // A sign-in that came from the person's own terminal can be unknown to Git.
    await this.let_git_sign_in();
    const repositories = answer.standard_output
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as GitHubRepository);
    // A push between two pages can put one repository on both.
    return [...new Map(repositories.map((item) => [item.full_name, item])).values()];
  }

  /** By the branch name that Panels gives each Ticket, in every repository that the account sees. */
  async pull_requests(ticket_id: string): Promise<TicketPullRequest[] | null> {
    if (this.options.executable_path('gh') === null) return null;
    const answer = await this.run_gh(
      [
        ...['api', 'graphql', '--hostname', HOST, '-f', `query=${TICKET_PULL_REQUESTS}`],
        ...['-f', `search=is:pr sort:created-asc head:ticket/${ticket_id}`],
      ],
      GITHUB_ANSWER_SECONDS,
    );
    if (answer.exit_code !== 0) return null;
    return ticket_pull_requests(ticket_id, answer.standard_output);
  }

  async use_for_git(): Promise<void> {
    // Our lines hide the sign-in that Git has, so they must lead to one that works.
    const { status } = await this.login();
    if (status === 'unknown') throw new SignInUnavailable(NO_ANSWER);
    if (status !== 'authenticated')
      throw new SignInUnavailable('GitHub is not connected on this machine.');
    await this.write_git_settings();
  }

  /** `gh auth setup-git` would replace the person's own lines, so ours are in an included file. */
  private async write_git_settings(): Promise<void> {
    const file = this.git_settings_file();
    const helper = `!${shell_quote(this.lasting_gh())} auth git-credential`;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const settings = ['config', '--file', file];
    const key = `credential.https://${HOST}.helper`;
    // The empty value ends the list of helpers that Git read before it.
    for (const args of [
      [...settings, '--replace-all', key, ''],
      [...settings, '--add', key, helper],
    ])
      if ((await this.git(args)).returncode !== 0) throw this.git_refused();
    if (await this.git_includes(file)) return;
    // At the end of the file, because Git reads in order. `git config --add` can put it in between.
    const path = file.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
    await appendFile(await this.global_git_settings(), `\n[include]\n\tpath = "${path}"\n`);
  }

  async explain_refused_clone(
    repository_url: string,
    stderr: string,
  ): Promise<'retry' | { readonly sentence: string } | null> {
    if (!uses_github_sign_in(repository_url) || !REFUSED.test(stderr)) return null;
    // The person's Git settings turn this address into an SSH one, and a key is no sign-in of ours.
    if (stderr.includes('Could not read from remote repository')) return null;
    const repository = github_repository(repository_url)!;
    const [login, saved] = await Promise.all([
      this.options.executable_path('gh') === null
        ? ({ status: 'unauthenticated', account: null } as const)
        : this.login(),
      this.git_sign_in(),
    ]);
    if (login.status === 'unknown' || saved.state === 'unknown') return null;
    const connected = login.status === 'authenticated';
    if (saved.state === 'none') {
      if (!connected) return { sentence: github_not_connected(repository) };
      await this.write_git_settings();
      return 'retry';
    }
    if (!connected) return { sentence: github_no_access(repository, saved.account) };
    const opens = await this.run_gh(
      ['api', '--hostname', HOST, `repos/${repository}`, '--silent'],
      GH_SECONDS,
    );
    if (opens.exit_code !== 0) {
      return /HTTP 404/.test(opens.standard_error)
        ? { sentence: github_no_access(repository, login.account!) }
        : null;
    }
    // The account can open it, so the refusal was about something that can pass.
    if (saved.account === login.account) return 'retry';
    return { sentence: github_other_account(repository, saved.account, login.account!) };
  }

  shutdown(options?: StopOptions): Promise<void> {
    return this.engine.shutdown(options);
  }

  private gh(): string {
    const path = this.options.executable_path('gh');
    if (path === null) throw new SignInUnavailable("GitHub's tool gh is missing on this machine.");
    return path;
  }
  /** Our own copy moves to a new folder with each version, and this link follows it. */
  private lasting_gh(): string {
    const copies = managed_root(join(this.home(), '.local'), 'gh');
    return this.gh().startsWith(copies + '/') ? join(copies, 'current/bin/gh') : this.gh();
  }
  private async git_is_installed(): Promise<boolean> {
    // Without Apple's tools, this Git can open Apple's window itself. The person may have closed it.
    if (this.options.executable_path('git') === '/usr/bin/git' && process.platform === 'darwin') {
      const tools = await this.commands.run(
        ['/usr/bin/xcode-select', '-p'],
        { timeout_seconds: GITHUB_ANSWER_SECONDS },
        this.environment(),
      );
      if (tools.exit_code !== 0) return false;
    }
    const answer = await this.git(['--version']).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    // A Mac without Apple's tools has a `git` that only offers to install them.
    return answer?.returncode === 0;
  }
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
  private async read_new_sign_in(): Promise<SignInReading> {
    const login = await this.login();
    if (login.status === 'authenticated') await this.let_git_sign_in();
    return { status: login.status, account_label: login.account };
  }
  private async sign_out(): Promise<void> {
    await this.engine.forget('The sign-in was cancelled by sign-out.');
    const login = await this.login();
    if (login.status === 'unknown') throw new SignInUnavailable(NO_ANSWER);
    if (login.account !== null) await this.end_sign_in(login.account);
    const file = this.git_settings_file();
    if (await this.git_includes(file))
      await this.git(['config', '--global', '--fixed-value', '--unset-all', 'include.path', file]);
    await rm(file, { force: true });
  }
  private async end_sign_in(account: string): Promise<void> {
    const logout = ['auth', 'logout', '--hostname', HOST];
    const help = (await this.run_gh([...logout, '--help'], GH_SECONDS)).standard_output;
    // Since the version with this option, `gh` ends the sign-in at GitHub itself.
    if (!help.includes('--no-revoke')) await this.revoke();
    // An account can stand beside others since the version with this option.
    if (help.includes('--user')) logout.push('--user', account);
    const answer = await this.run_gh(logout, GH_SECONDS, {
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
    // Only a sign-in of `gh` itself ends. A token that the person made can serve other places.
    if (token.exit_code === 0 && !/^gh[ou]_/.test(token.standard_output)) return;
    const response = await this.ask_github('credentials/revoke', {
      method: 'POST',
      body: JSON.stringify({ credentials: [token.standard_output.trim()] }),
    }).catch(() => null);
    if (token.exit_code !== 0 || !response?.ok)
      throw new SignInUnavailable('GitHub did not confirm the end of the sign-in. Try again.');
  }

  /** Who `gh` is signed in as. Only a clear answer from GitHub counts as signed out. */
  private async login(): Promise<{
    readonly status: SignInReading['status'];
    readonly account: string | null;
  }> {
    const answer = await this.run_gh(
      ['api', '--hostname', HOST, 'user', '--jq', '.login'],
      GH_SECONDS,
    );
    const account = answer.standard_output.trim();
    if (answer.exit_code === 0 && account !== '') return { status: 'authenticated', account };
    return { status: reads_signed_out(answer) ? 'unauthenticated' : 'unknown', account: null };
  }
  /** Leaves a Git that reaches GitHub alone. Any other Git takes `gh`'s sign-in. */
  private async let_git_sign_in(): Promise<void> {
    if ((await this.git_sign_in()).state === 'none') await this.write_git_settings();
  }
  private async git_sign_in(): Promise<GitSignIn> {
    const answer = await this.git(
      ['-c', 'core.askPass=', '-c', 'credential.interactive=false', 'credential', 'fill'],
      `protocol=https\nhost=${HOST}\n\n`,
    );
    const password = /^password=(.+)$/m.exec(answer.stdout)?.[1];
    if (answer.returncode !== 0 || password === undefined) return { state: 'none' };
    const response = await this.ask_github('user', {
      headers: { authorization: `Bearer ${password}` },
    }).catch(() => null);
    if (response?.status === 401) return { state: 'none' };
    const user: unknown = response?.ok ? await response.json().catch(() => null) : null;
    return is_record(user) && typeof user.login === 'string'
      ? { state: 'works', account: user.login }
      : { state: 'unknown' };
  }
  private git_settings_file(): string {
    return join(this.home(), '.local/share/panels/github.gitconfig');
  }
  private async global_git_settings(): Promise<string> {
    const usual = join(this.home(), '.gitconfig');
    const other = join(this.home(), '.config/git/config');
    const has = (path: string) =>
      access(path).then(
        () => true,
        () => false,
      );
    return !(await has(usual)) && (await has(other)) ? other : usual;
  }
  private async git_includes(file: string): Promise<boolean> {
    const answer = await this.git(['config', '--global', '--get-all', 'include.path']);
    return answer.stdout.split('\n').includes(file);
  }
  private git_refused(): SignInUnavailable {
    return new SignInUnavailable('Git on this machine did not take the GitHub sign-in.');
  }
  private home(): string {
    return this.options.environment.HOME ?? homedir();
  }

  private ask_github(path: string, init: RequestInit): Promise<Response> {
    const limit = AbortSignal.timeout(GITHUB_ANSWER_SECONDS * 1000);
    return fetch(`${this.options.api ?? `https://api.${HOST}`}/${path}`, {
      ...init,
      redirect: 'error',
      headers: { ...init.headers, accept: 'application/vnd.github+json', 'user-agent': 'panels' },
      signal: limit,
    });
  }
  /** Takes no signal: `gh` can renew an expiring sign-in in any call, and a stop then loses it. */
  private run_gh(
    args: readonly string[],
    timeout_seconds: number,
    environment_overrides?: Readonly<Record<string, string>>,
  ): Promise<CommandOutcome> {
    return this.commands.run(
      [this.gh(), ...args],
      { timeout_seconds, environment_overrides },
      this.environment(),
    );
  }
  private git(args: readonly string[], input?: string) {
    return git(
      this.home(),
      args,
      {
        signal: AbortSignal.timeout(GH_SECONDS * 1000),
        git_execution: {
          children: this.options.one_shot_children,
          environment: this.environment(),
        },
      },
      input,
    );
  }
  /** The names a Worker gets, so a stray GH_TOKEN of the service cannot stand in for the sign-in. */
  private environment(): Record<string, string> {
    return {
      ...driver_environment(this.options.environment, undefined, ['LANG']),
      ...GH_ENVIRONMENT,
    };
  }
}

interface FoundPullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly repository: { readonly nameWithOwner: string };
  /** Null when the fork is gone. */
  readonly headRepository: { readonly nameWithOwner: string } | null;
}
export function ticket_pull_requests(ticket_id: string, answer: string): TicketPullRequest[] {
  const found = JSON.parse(answer) as { data: { search: { nodes: FoundPullRequest[] } } };
  // The search also finds branches that only start with these words.
  const of_ticket = new RegExp(`^ticket/${ticket_id}(?![0-9a-z])`);
  return found.data.search.nodes
    .filter(({ headRefName }) => of_ticket.test(headRefName))
    .map((item) => ({
      repository: item.repository.nameWithOwner,
      head_repository: item.headRepository?.nameWithOwner ?? null,
      number: item.number,
      title: item.title,
      url: item.url,
      state:
        item.state === 'MERGED'
          ? 'merged'
          : item.state === 'CLOSED'
            ? 'closed'
            : item.isDraft
              ? 'draft'
              : 'open',
      base_branch: item.baseRefName,
      additions: item.additions,
      deletions: item.deletions,
    }));
}
function shell_quote(path: string): string {
  return `'${path.replaceAll("'", `'"'"'`)}'`;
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
