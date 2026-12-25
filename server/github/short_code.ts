/** Signs in to GitHub at the home with a short code. The login goes to the connection, and nowhere else. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlannerError } from '../core/contracts.ts';
import { SignInUnavailable } from '../drivers/core/sign_in.ts';
import { SignInEngine } from '../drivers/sign_in/engine.ts';
import type { OwnedChildProcesses, StopOptions } from '../lifecycle/contracts.ts';

export interface ShortCodeAttempt {
  readonly user_code: string;
  readonly sign_in_url: string;
  readonly expires_at: number;
  /** `approved` one time only. The login is gone after that. */
  poll(): Promise<
    | { readonly state: 'waiting' | 'failed' }
    | { readonly state: 'approved'; readonly login: string }
  >;
  cancel(): Promise<void>;
}
export interface GitHubShortCodeOptions {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  /** The home gets GitHub's own tool first when it has none. */
  readonly gh: () => Promise<string>;
  readonly child_processes: OwnedChildProcesses;
}
export class GitHubShortCode {
  private readonly options: GitHubShortCodeOptions;
  private readonly open = new Set<SignInEngine>();
  constructor(options: GitHubShortCodeOptions) {
    this.options = options;
  }
  async start(): Promise<ShortCodeAttempt> {
    const executable = await this.options.gh();
    // A folder of its own, so the sign-in of a person on this computer is not read or changed.
    const folder = await mkdtemp(join(tmpdir(), 'panels-github-sign-in-'));
    let login: string | null = null;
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
      read_login: async () => {
        const hosts = await readFile(join(folder, 'hosts.yml'), 'utf8').catch(() => '');
        login = /^\s+oauth_token:\s*"?([\w-]+)"?\s*$/m.exec(hosts)?.[1] ?? null;
        return { status: login ? 'authenticated' : 'unauthenticated', account_label: null };
      },
    });
    this.open.add(engine);
    const close = async (): Promise<void> => {
      this.open.delete(engine);
      try {
        await engine.shutdown();
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    };
    try {
      const session = await engine.start();
      return {
        user_code: session.user_code!,
        sign_in_url: session.verification_url!,
        expires_at: Math.floor(new Date(session.deadline_at).getTime() / 1000),
        poll: async () => {
          const state = engine.read()?.state;
          if (state === 'pending') return { state: 'waiting' };
          const found = state === 'confirmed' ? login : null;
          login = null;
          await close();
          return found === null ? { state: 'failed' } : { state: 'approved', login: found };
        },
        cancel: close,
      };
    } catch (error) {
      await close();
      if (error instanceof SignInUnavailable) throw new PlannerError('retry_later', error.message);
      throw error;
    }
  }
  async shutdown(options?: StopOptions): Promise<void> {
    await Promise.all([...this.open].map((engine) => engine.shutdown(options)));
  }
}
