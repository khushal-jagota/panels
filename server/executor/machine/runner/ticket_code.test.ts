import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { OWNERSHIP_FILE } from '../../../ticket_workspaces/contracts.ts';
import { prepare_workspace } from '../../../ticket_workspaces/filesystem.ts';
import { git } from '../../../ticket_workspaces/filesystem/shared.ts';
import { inspect_work_move } from '../../../ticket_workspaces/filesystem/work_move.ts';
import { unexpected_workspaces } from '../testing/runner_fixture.ts';
import { answer_ticket_code } from './ticket_code.ts';

const ticket_id = 't_01234567';
const AUTHOR = ['-c', 'user.name=Synthetic proof', '-c', 'user.email=proof@example.test'];
const NETWORK = new Set(['clone', 'fetch', 'ls-remote', 'switch']);
// The checkout is there, but it has no files yet.
const HELD = 'while [ ! -e "$0" ]; do sleep 0.02; done; exec git "$@"';
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ticket-code-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
async function run(path: string, ...args: string[]): Promise<string> {
  const result = await git(path, [...AUTHOR, ...args], { checkout_asks_first: false });
  expect(result.returncode, result.stderr).toBe(0);
  return result.stdout.trim();
}
async function published(name: string): Promise<string> {
  const [remote, source] = [join(root, `${name}.git`), join(root, `${name}-source`)];
  await run(root, 'init', '--bare', '-b', 'main', remote);
  await run(root, 'init', '-b', 'main', source);
  writeFileSync(join(source, 'code.txt'), `${name}\n`);
  await run(source, 'add', '.');
  await run(source, 'commit', '-m', 'first');
  await run(source, 'push', remote, 'main');
  return remote;
}
/** A running Ticket gets `shop-server`, and its download stops until `finish`. */
async function held_add() {
  const main = { repository_url: await published('shop-app'), default_branch: 'main' };
  const repository = {
    ...main,
    further: [
      {
        name: 'shop-server',
        repository_url: await published('shop-server'),
        default_branch: 'main',
      },
    ],
  };
  const ticket_folders = join(root, 'tickets');
  const folder = join(ticket_folders, ticket_id);
  mkdirSync(folder, { recursive: true });
  const worktree = await prepare_workspace(folder, ticket_id, main);
  await run(worktree, 'push', 'origin', 'HEAD');

  const gate = join(root, 'gate');
  const workspace_lock = new FifoLock();
  const network: { command: string; locked: boolean }[] = [];
  const tell_worker = vi.fn(async () => {});
  const add = () =>
    answer_ticket_code(
      { ticket_id, operation: 'prepare', repository, notice: 'It is here.' },
      new AbortController().signal,
      {
        ticket_folders,
        workspace_lock,
        workspace: {
          mirror_root: join(root, 'mirrors'),
          git_execution: {
            environment: process.env,
            children: {
              ...unexpected_workspaces.workspace_git.children,
              spawn: ((_git: string, args: string[], options: object) => {
                const command = args.find((arg) => NETWORK.has(arg));
                if (command) network.push({ command, locked: workspace_lock.locked });
                return command === 'switch'
                  ? spawn('sh', ['-c', HELD, gate, ...args], options)
                  : spawn('git', args, options);
              }) as never,
            },
          },
        },
        tell_worker,
      },
    );
  const adds = [add(), add()];
  await vi.waitFor(() => expect(network.map(({ command }) => command)).toContain('switch'), 10_000);
  return {
    adds,
    folder,
    worktree,
    repository,
    network,
    tell_worker,
    workspace_lock,
    finish: () => writeFileSync(gate, ''),
  };
}
const unfinished = (folder: string) =>
  readdirSync(folder).filter((name) => name.startsWith('.clone-'));

// Risk: one slow download stops each new agent on the machine, or two adds spoil the checkout.
test('other agents start and the Ticket can move while a repository downloads', async () => {
  const { adds, folder, worktree, repository, network, tell_worker, workspace_lock, finish } =
    await held_add();
  try {
    const release = await workspace_lock.acquire(performance.now() / 1000 + 2);
    release();
    expect(unfinished(folder)).toHaveLength(1);
    expect((await inspect_work_move(folder, true, {}, repository)).published_branch).toBe(
      await run(worktree, 'branch', '--show-current'),
    );
  } finally {
    finish();
    await Promise.all(adds);
  }
  expect((await Promise.all(adds)).map(({ error }) => error)).toEqual([null, null]);
  expect(network.filter(({ locked }) => locked)).toEqual([]);
  expect(network.filter(({ command }) => command === 'clone')).toHaveLength(1);
  expect(tell_worker).toHaveBeenCalledOnce();
  const further = join(folder, 'shop-server');
  expect(readFileSync(join(further, 'code.txt'), 'utf8')).toBe('shop-server\n');
  const branch = await run(worktree, 'branch', '--show-current');
  expect(await run(further, 'branch', '--show-current')).toBe(branch);
  const marker = JSON.parse(readFileSync(join(folder, OWNERSHIP_FILE), 'utf8'));
  expect(marker.further).toMatchObject({ 'shop-server': { branch } });
  expect(unfinished(folder)).toEqual([]);
}, 20_000);

// Risk: cleanup takes the checkout during the download, and the add leaves a stray one.
test('a download that outlives the checkout of its Ticket is discarded', async () => {
  const { adds, folder, worktree, tell_worker, finish } = await held_add();
  rmSync(worktree, { recursive: true });
  finish();
  expect((await Promise.all(adds)).map(({ error }) => error)).toEqual([null, null]);
  expect(existsSync(join(folder, 'shop-server'))).toBe(false);
  expect(unfinished(folder)).toEqual([]);
  expect(tell_worker).not.toHaveBeenCalled();
}, 20_000);
