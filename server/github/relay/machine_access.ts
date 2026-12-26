/** What this machine gives its agents, its command runs and its own checkouts to reach GitHub. */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { git_environment, git_settings, write_gh_settings } from './agent_settings.ts';
import type { RelayPlace } from './agent_settings.ts';
import { MachineGitHubRelay } from './machine.ts';
import type { GitHubCaller, MachineGitHubRelayOptions } from './machine.ts';

const ITSELF = 'machine';

export interface MachineGitHubAccessOptions {
  /** Unix sockets have short paths, so this folder sits beside the socket of the machine code. */
  readonly folder: string;
  readonly home: string;
  /** The agent or the command run with this ID and secret. */
  identify(id: string, secret: string): GitHubCaller | null;
  readonly send: MachineGitHubRelayOptions['send'];
}
export class MachineGitHubAccess {
  private readonly options: MachineGitHubAccessOptions;
  private readonly relay: MachineGitHubRelay;
  private readonly secret = randomBytes(32).toString('base64url');
  private place: RelayPlace | null = null;
  private stopping: Promise<void> | null = null;
  constructor(options: MachineGitHubAccessOptions) {
    this.options = options;
    this.relay = new MachineGitHubRelay({
      identify: (id, secret) =>
        id === ITSELF
          ? same(secret, this.secret)
            ? { child: null, command_run: null }
            : null
          : options.identify(id, secret),
      send: options.send,
    });
  }
  async start(): Promise<void> {
    const { folder } = this.options;
    // No agent of an earlier start is left, and its names no longer open anything.
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const { certificate, ...at } = await this.relay.start(join(folder, 'gh.sock'));
    const certificate_file = join(folder, 'certificate.pem');
    await writeFile(certificate_file, certificate, { mode: 0o600 });
    this.place = { ...at, certificate_file };
  }
  /** For the Git that Regular Staff runs itself. */
  readonly own_git_environment = (): Record<string, string> =>
    this.place ? git_environment(git_settings(this.place, `${ITSELF}.${this.secret}`)) : {};
  async environment_for(id: string, secret: string): Promise<Record<string, string>> {
    if (!this.place) throw new Error('GitHub access did not start on this machine.');
    const caller = `${id}.${secret}`;
    return {
      ...git_environment(git_settings(this.place, caller)),
      ...(await write_gh_settings(
        join(this.options.folder, id),
        this.place,
        caller,
        join(this.options.home, '.config', 'gh'),
      )),
    };
  }
  async forget(id: string): Promise<void> {
    await rm(join(this.options.folder, id), { recursive: true, force: true });
  }
  async stop(_options: StopOptions): Promise<void> {
    this.stopping ??= this.relay.close();
    await this.stopping;
  }
  settled(): Promise<void> {
    return this.stopping ?? Promise.resolve();
  }
}
function same(supplied: string, expected: string): boolean {
  const [left, right] = [Buffer.from(supplied), Buffer.from(expected)];
  return left.length === right.length && timingSafeEqual(left, right);
}
