/** What the home runs for GitHub. The login stays in this process and in its thread for GitHub. */
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import type { ServiceProgram } from '../connections/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { PlannerError } from '../core/contracts.ts';
import { backend_executable_path } from '../conversation/snapshot/environment.ts';
import type { MachineBackendControls } from '../executor/backend_control_relay.ts';
import type { Database } from '../core/database/contracts.ts';
import type { OwnedChildProcesses, StopOptions } from '../lifecycle/contracts.ts';
import { HomeGitHubAccess, send_allowed } from './access.ts';
import { bind_branch_reader } from './branches.ts';
import { GITHUB_CONTROL_KEY } from './contracts.ts';
import { facts_for_machine } from './data.ts';
import { GitHubLine } from './line.ts';
import { GIT_TOOLS } from './logic/tools.ts';
import { GitHubShortCode } from './short_code.ts';

/** The connect sheet waits one minute for its code. */
const INSTALL_WAIT_MS = 45_000;

export interface HomeGitHubOptions {
  readonly child_processes: OwnedChildProcesses;
  /** The home's own machine code, which can install programs. */
  readonly home_machine: () => MachineBackendControls | null;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
}
export class HomeGitHub {
  private readonly line = new GitHubLine();
  private readonly short_code: GitHubShortCode;
  private readonly options: HomeGitHubOptions;
  private stopping: Promise<void> | null = null;
  constructor(options: HomeGitHubOptions) {
    this.options = options;
    this.short_code = new GitHubShortCode({
      environment: options.environment ?? process.env,
      gh: () => this.gh(),
      child_processes: options.child_processes,
    });
  }
  /** What the connection of GitHub needs beside the connector. */
  readonly program: ServiceProgram = {
    tools: GIT_TOOLS,
    facts_for_machine,
    use_instead: 'Use git or gh for this.',
    send: (login, input) => send_allowed(this.line.client, login, input),
    login_works: (login) => this.line.client.login_works(login),
    sign_in: {
      start: () => this.short_code.start(),
      end: (login) => this.line.client.end_login(login),
      end_can_end_others: true,
    },
  };
  connect(database: Database, connections: ConnectionOperations): HomeGitHubAccess {
    const { client, relay } = this.line;
    const access = new HomeGitHubAccess(database, { connections, client, relay });
    bind_branch_reader(database, access);
    return access;
  }
  private async gh(): Promise<string> {
    const find = () => backend_executable_path('gh', this.options.environment ?? process.env);
    const found = find();
    if (found !== null) return found;
    const machine = this.options.home_machine();
    if (machine === null)
      throw new PlannerError('retry_later', 'The home machine is away. Try again.');
    const install = {
      backend_key: GITHUB_CONTROL_KEY,
      operation: 'install_backend',
      update_id: randomUUID(),
    } as const;
    const until = Date.now() + INSTALL_WAIT_MS;
    let answer = await machine.request(install);
    // The machine answers at once, and the same question again gives the result.
    while (answer.outcome === 'queued' && Date.now() < until) {
      await delay(500);
      answer = await machine.request(install);
    }
    if (answer.outcome === 'queued')
      throw new PlannerError(
        'retry_later',
        "GitHub's own tool is still being installed. Try again.",
      );
    const { detail } = answer;
    const installed = find();
    if (installed === null)
      throw new PlannerError(
        'retry_later',
        `GitHub's own tool could not be installed. ${typeof detail === 'string' ? detail : ''}`.trim(),
      );
    return installed;
  }
  close(options?: StopOptions): Promise<void> {
    return (this.stopping ??= (async () => {
      this.line.relay.close();
      await this.short_code.shutdown(options);
      await this.line.close();
    })());
  }
  settled(): Promise<void> {
    return this.stopping ?? Promise.resolve();
  }
}
