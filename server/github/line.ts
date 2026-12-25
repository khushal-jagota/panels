/** The way to GitHub of one process: a thread with the connections, and what speaks through it. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubClient } from './client.ts';
import { HomeGitHubRelay } from './relay/home.ts';
import { GitHubOutgoing } from './relay/outgoing.ts';

export class GitHubLine {
  readonly client: GitHubClient;
  readonly relay: HomeGitHubRelay;
  private outgoing: Promise<{ readonly thread: GitHubOutgoing; readonly folder: string }> | null =
    null;
  private closed = false;
  constructor() {
    const address = async () => (await this.speak()).thread.address();
    this.client = new GitHubClient(address);
    this.relay = new HomeGitHubRelay({ outgoing: address });
  }
  /** Starts at the first use. A socket path is short, so the folder is not in the data folder. */
  private speak() {
    if (this.closed) throw new Error('GitHub access is stopping.');
    return (this.outgoing ??= mkdtemp(join(tmpdir(), 'panels-github-')).then((folder) => ({
      thread: new GitHubOutgoing(join(folder, 'out.sock')),
      folder,
    })));
  }
  async close(): Promise<void> {
    this.closed = true;
    this.relay.close();
    const outgoing = await this.outgoing;
    await outgoing?.thread.close();
    if (outgoing) await rm(outgoing.folder, { recursive: true, force: true });
  }
}
