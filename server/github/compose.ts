/** What the home runs for GitHub. The login stays in this process and in its thread for GitHub. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { GitHubClient } from './client.ts';
import { GITHUB_CONTROL_KEY } from './contracts.ts';
import { HomeGitHubRelay } from './relay/home.ts';
import { GitHubOutgoing } from './relay/outgoing.ts';
import { PROGRAM_TOOLS } from './logic/tools.ts';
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
  private readonly client: GitHubClient;
  private readonly short_code: GitHubShortCode;
  private readonly options: HomeGitHubOptions;
  private readonly relay: HomeGitHubRelay;
  private outgoing: Promise<{ readonly thread: GitHubOutgoing; readonly folder: string }> | null =
    null;
  private stopping: Promise<void> | null = null;
  constructor(options: HomeGitHubOptions) {
    this.options = options;
    const address = async () => (await this.speak()).thread.address();
    this.client = new GitHubClient(address);
    this.relay = new HomeGitHubRelay({ outgoing: address });
    this.short_code = new GitHubShortCode({
      environment: options.environment ?? process.env,
      gh: () => this.gh(),
      child_processes: options.child_processes,
    });
  }
  /** What the connection of GitHub needs beside the connector. */
  readonly program: ServiceProgram = {
    tools: Object.values(PROGRAM_TOOLS).map((tool) => ({
      ...tool,
      input_schema: { type: 'object' },
    })),
    use_instead: 'Use git or gh for this.',
    send: (login, input) => send_allowed(this.client, login, input),
    login_works: (login) => this.client.login_works(login),
    sign_in: {
      start: () => this.short_code.start(),
      end: (login) => this.client.end_login(login),
    },
  };
  connect(database: Database, connections: ConnectionOperations): HomeGitHubAccess {
    const { client, relay } = this;
    const access = new HomeGitHubAccess({ database, connections, client, relay });
    bind_branch_reader(database, access);
    return access;
  }
  /** A socket path is short, so the folder is not in the data folder of the home. */
  private speak() {
    if (this.stopping) throw new Error('GitHub access is stopping.');
    return (this.outgoing ??= mkdtemp(join(tmpdir(), 'panels-github-')).then((folder) => ({
      thread: new GitHubOutgoing(join(folder, 'out.sock')),
      folder,
    })));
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
      this.relay.close();
      await this.short_code.shutdown(options);
      const outgoing = await this.outgoing;
      await outgoing?.thread.close();
      if (outgoing) await rm(outgoing.folder, { recursive: true, force: true });
    })());
  }
  settled(): Promise<void> {
    return this.stopping ?? Promise.resolve();
  }
}
