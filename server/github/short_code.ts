/** Signs in to GitHub at the home with a short code. The login goes to the connection, and nowhere else. */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ShortCodeAttempt } from '../connections/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { SignInUnavailable } from '../drivers/core/sign_in.ts';
import { SignInEngine } from '../drivers/sign_in/engine.ts';
import type { OwnedChildProcesses, StopOptions } from '../lifecycle/contracts.ts';

const LOGIN_ENDS =
  'GitHub gave a login that ends after a few hours, and Regular Staff cannot renew it. Nothing is connected. Connect GitHub with a key instead.';
const CODE_RAN_OUT = 'The code ran out. Get a new code.';
/**
 * `gh` prints the reason when it stops. It stops by its own clock, or GitHub says it first.
 * A request without an answer in time has more words behind "exceeded".
 */
const RAN_OUT =
  /via web browser: (?:context deadline exceeded|authentication timed out)\s*(?:\n|$)|\bexpired_token\b/;
const REFUSED = /\baccess_denied\b/;

export interface GitHubShortCodeOptions {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** The home gets GitHub's own tool first when it has none. */
  readonly gh: () => Promise<string>;
  readonly child_processes: OwnedChildProcesses;
}
export class GitHubShortCode {
  private readonly options: GitHubShortCodeOptions;
  private readonly open = new Set<(options?: StopOptions) => Promise<void>>();
  constructor(options: GitHubShortCodeOptions) {
    this.options = options;
  }
  async start(): Promise<ShortCodeAttempt> {
    const executable = await this.options.gh();
    // A folder of its own, so the sign-in of a person on this computer is not read or changed.
    const folder = await mkdtemp(join(tmpdir(), 'panels-github-sign-in-'));
    // The flag for this is unknown to `gh` before 2.108.0, and a line that it does not know is fine.
    await writeFile(join(folder, 'config.yml'), 'expiring_credentials: disabled\n');
    let login: string | null = null;
    let login_ends = false;
    let failure: 'failed' | 'timed_out' | 'not_approved' = 'failed';
    const engine = new SignInEngine({
      label: 'GitHub',
      manifest: {
        sign_in: {
          kind: 'command',
          arguments: [
            ...['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https'],
            // The Keychain of the computer must not get this login.
            ...['--web', '--scopes', 'workflow', '--insecure-storage'],
          ],
          environment: {
            GH_CONFIG_DIR: folder,
            GH_PROMPT_DISABLED: '1',
            GH_NO_UPDATE_NOTIFIER: '1',
            GIT_CONFIG_GLOBAL: join(folder, 'gitconfig'),
            GIT_CONFIG_NOSYSTEM: '1',
          },
          link: /https:\/\/github\.com\/login\/device\b/,
          code: /\b([0-9A-Z]{4}-[0-9A-Z]{4})\b/,
        },
      },
      environment: this.options.environment,
      home: null,
      executable: () => executable,
      child_processes: this.options.child_processes,
      command_failed: (output) => {
        if (RAN_OUT.test(output)) failure = 'timed_out';
        else if (REFUSED.test(output)) failure = 'not_approved';
      },
      read_login: async () => {
        const hosts = await readFile(join(folder, 'hosts.yml'), 'utf8').catch(() => '');
        // GitHub can still give a login with an end, which `gh` keeps under a name of its own.
        login_ends = /^\s+(?:refreshable_oauth_token|refresh_token|expires_(?:in|at)):/m.test(
          hosts,
        );
        login = login_ends
          ? null
          : (/^\s+oauth_token:\s*"?([\w-]+)"?\s*$/m.exec(hosts)?.[1] ?? null);
        return { status: login ? 'authenticated' : 'unauthenticated', account_label: null };
      },
    });
    const close = async (options?: StopOptions): Promise<void> => {
      this.open.delete(close);
      try {
        await engine.shutdown(options);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    };
    this.open.add(close);
    try {
      const session = await engine.start();
      const expires_at = Math.floor(new Date(session.deadline_at).getTime() / 1000);
      return {
        user_code: session.user_code!,
        sign_in_url: session.verification_url!,
        expires_at,
        poll: async () => {
          const state = engine.read()?.state;
          if (state === 'pending') return { state: 'waiting' };
          const found = state === 'confirmed' ? login : null;
          login = null;
          await close();
          if (found !== null) return { state: 'approved', login: found };
          if (!login_ends) {
            if (failure === 'failed' && expires_at <= Date.now() / 1000) failure = 'timed_out';
            return failure === 'timed_out'
              ? { state: failure, message: CODE_RAN_OUT }
              : { state: failure };
          }
          console.warn('GitHub sign-in stopped: gh got a login with an end date or a refresh key');
          return { state: 'failed', message: LOGIN_ENDS };
        },
      };
    } catch (error) {
      await close();
      if (error instanceof SignInUnavailable) throw new PlannerError('retry_later', error.message);
      throw error;
    }
  }
  async shutdown(options?: StopOptions): Promise<void> {
    await Promise.all([...this.open].map((close) => close(options)));
  }
}
