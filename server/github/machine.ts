/** The programs that work with GitHub needs on one machine. The sign-in is at the home. */
import { readFile } from 'node:fs/promises';
import { linux_install_command } from '../core/install_command.ts';
import { BackendCommands } from '../conversation/snapshot/commands.ts';
import { driver_environment } from '../drivers/core/environment.ts';
import { SignInUnavailable } from '../drivers/core/sign_in.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import type { GitHubPrograms } from './contracts.ts';

const ANSWER_SECONDS = 15;

export interface GitHubMachineOptions {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  executable_path(name: string): string | null;
  readonly one_shot_children: OwnedOneShotChildren;
}
export class GitHubMachine {
  private readonly options: GitHubMachineOptions;
  private readonly commands: BackendCommands;
  constructor(options: GitHubMachineOptions) {
    this.options = options;
    this.commands = new BackendCommands(options.one_shot_children);
  }
  async status(): Promise<GitHubPrograms> {
    const git_installed = await this.git_is_installed();
    const git_command = git_installed
      ? undefined
      : linux_install_command(await readFile('/etc/os-release', 'utf8').catch(() => ''), 'git');
    return {
      git_installed,
      gh_installed: this.options.executable_path('gh') !== null,
      ...(!git_installed && process.platform === 'darwin' ? { apple_tools: true as const } : {}),
      ...(git_command === undefined ? {} : { git_command }),
    };
  }
  /** Opens Apple's own window on the Mac. The person agrees there, and Apple installs its tools. */
  async install_git(): Promise<void> {
    if (process.platform !== 'darwin')
      throw new SignInUnavailable('Install Git on this machine, then check again.');
    const { exit_code } = await this.run(['/usr/bin/xcode-select', '--install']);
    // It also refuses while its window is open already.
    if (exit_code !== 0 && !(await this.git_is_installed()))
      throw new SignInUnavailable("Apple's window did not open. Look on the Mac, then try again.");
  }
  private async git_is_installed(): Promise<boolean> {
    const git = this.options.executable_path('git');
    if (git === null) return false;
    // Without Apple's tools, this Git can open Apple's window itself. The person may have closed it.
    if (git === '/usr/bin/git' && process.platform === 'darwin')
      return (await this.run(['/usr/bin/xcode-select', '-p'])).exit_code === 0;
    return (await this.run([git, '--version'])).exit_code === 0;
  }
  private run(argv: readonly string[]) {
    return this.commands.run(
      [...argv],
      { timeout_seconds: ANSWER_SECONDS },
      driver_environment(this.options.environment, undefined, ['LANG']),
    );
  }
}
