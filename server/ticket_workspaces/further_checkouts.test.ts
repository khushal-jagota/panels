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
import { FifoLock } from '../conversation/runtime/state.ts';
import { answer_ticket_code } from '../executor/machine/runner/ticket_code.ts';
import { unexpected_workspaces } from '../executor/machine/testing/runner_fixture.ts';
import { OWNERSHIP_FILE } from './contracts.ts';
import { cleanup_local_workspaces, prepare_workspace } from './filesystem.ts';
import { git } from './filesystem/shared.ts';
import { inspect_work_move } from './filesystem/work_move.ts';
import { unpushed_files } from './filesystem/unpushed_files.ts';
import type { FurtherRepository, ProjectRepository, WorkspaceOptions } from './contracts.ts';

let root: string;
const ticket = 't_01234567';
const AUTHOR = ['-c', 'user.name=Synthetic proof', '-c', 'user.email=proof@example.test'];
const options: WorkspaceOptions = {
  snapshot_ticket_scratch: () => [],
  prune_ticket_scratch: () => true,
};
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'further-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});
async function run(path: string, ...args: string[]): Promise<string> {
  const result = await git(path, [...AUTHOR, ...args], {
    ...options,
    checkout_asks_first: false,
  });
  expect(result.returncode, result.stderr).toBe(0);
  return result.stdout.trim();
}
async function published(name: string, branches: readonly string[]): Promise<string> {
  const remote = join(root, `${name}.git`);
  const source = join(root, `${name}-source`);
  mkdirSync(source);
  await run(root, 'init', '--bare', '-b', 'main', remote);
  await run(source, 'init', '-b', 'main');
  await run(source, 'remote', 'add', 'origin', remote);
  for (const branch of branches) {
    if (branch !== 'main') await run(source, 'switch', '-c', branch);
    writeFileSync(join(source, 'code.txt'), `${name} ${branch}\n`);
    await run(source, 'add', '.');
    await run(source, 'commit', '-m', branch);
    await run(source, 'push', 'origin', branch);
  }
  return remote;
}
const NETWORK = new Set(['clone', 'fetch', 'ls-remote', 'switch']);
/** Two adds at once for a Ticket that has its main checkout. The download waits for `finish`. */
async function held_add(
  ticket_id: string,
  repository: ProjectRepository & { further: FurtherRepository[]; default_branch: string },
) {
  const { further: _further, ...main } = repository;
  const ticket_folders = join(root, 'files', 'tickets');
  const folder = join(ticket_folders, ticket_id);
  mkdirSync(folder, { recursive: true });
  await prepare_workspace(folder, ticket_id, main, options);
  const gate = join(root, `gate-${ticket_id}`);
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
        tell_worker,
        workspace: {
          mirror_root: join(root, 'mirrors'),
          git_execution: {
            environment: process.env,
            children: {
              ...unexpected_workspaces.workspace_git.children,
              spawn: ((_git: string, args: string[], spawn_options: object) => {
                const command = args.find((arg) => NETWORK.has(arg));
                if (command) network.push({ command, locked: workspace_lock.locked });
                const held = 'while [ ! -e "$0" ]; do sleep 0.02; done; exec git "$@"';
                return command === 'switch'
                  ? spawn('sh', ['-c', held, gate, ...args], spawn_options)
                  : spawn('git', args, spawn_options);
              }) as never,
            },
          },
        },
      },
    );
  const adds = Promise.all([add(), add()]);
  await vi.waitFor(() => expect(network.map(({ command }) => command)).toContain('switch'), 10_000);
  return {
    folder,
    network,
    tell_worker,
    workspace_lock,
    add,
    async finish() {
      writeFileSync(gate, '');
      expect((await adds).map(({ error }) => error)).toEqual([null, null]);
      expect(readdirSync(folder).filter((name) => name.startsWith('.clone-'))).toEqual([]);
    },
  };
}
const head = (checkout: string) => run(checkout, 'rev-parse', 'HEAD');

// Risk: the work in a second repository is lost, or the Ticket stands in the way of its own cleanup,
// because only the main checkout was looked at.
test('each checkout of a Ticket starts, is cleaned, comes back and moves with its own work', async () => {
  const app = await published('shop-app', ['main', 'release']);
  const server = await published('shop-server', ['main']);
  const repository = {
    name: 'shop-app',
    repository_url: app,
    default_branch: 'main',
    starting_branch: 'release',
    further: [{ name: 'shop-server', repository_url: server, default_branch: 'main' }],
  };
  const tickets = join(root, 'files', 'tickets');
  // Risk: one slow download stops each new agent on the machine, or two adds spoil the checkout.
  const { folder, network, tell_worker: tell_added, ...added } = await held_add(ticket, repository);
  const main = join(folder, 'worktree');
  const further = join(folder, 'shop-server');
  try {
    (await added.workspace_lock.acquire(performance.now() / 1000 + 2))();
    await run(main, 'push', 'origin', 'HEAD');
    expect((await inspect_work_move(folder, true, options, repository)).published_branch).toBe(
      await run(main, 'branch', '--show-current'),
    );
  } finally {
    await added.finish();
  }
  expect(network.filter(({ locked }) => locked)).toEqual([]);
  expect(network.filter(({ command }) => command === 'clone')).toHaveLength(1);
  expect(tell_added).toHaveBeenCalledOnce();
  // A stop fell between the finished checkout and its place in the marker.
  const marker_path = join(folder, OWNERSHIP_FILE);
  const { further: _unsaved, ...stopped } = JSON.parse(readFileSync(marker_path, 'utf8'));
  writeFileSync(marker_path, JSON.stringify(stopped));
  expect((await added.add()).error).toBeNull();
  expect(tell_added).toHaveBeenCalledTimes(2);
  // Cleanup can take the main checkout during the download.
  const ended = await held_add('t_89abcdef', repository);
  rmSync(join(ended.folder, 'worktree'), { recursive: true });
  await ended.finish();
  expect(existsSync(join(ended.folder, 'shop-server'))).toBe(false);
  expect(ended.tell_worker).not.toHaveBeenCalled();
  // The starting branch counts where it exists. Code can name its neighbor by its repository name.
  expect(readFileSync(join(main, 'code.txt'), 'utf8')).toBe('shop-app release\n');
  expect(readFileSync(join(further, '../shop-app/code.txt'), 'utf8')).toBe('shop-app release\n');
  expect(readFileSync(join(further, 'code.txt'), 'utf8')).toBe('shop-server main\n');
  const branch = await run(main, 'branch', '--show-current');
  expect(await run(further, 'branch', '--show-current')).toBe(branch);

  writeFileSync(join(further, 'code.txt'), 'changed\n');
  writeFileSync(join(further, 'new.txt'), 'new\n');
  expect(await unpushed_files(folder, repository, options)).toEqual([
    { name: 'shop-app', unpushed_files: 0 },
    { name: 'shop-server', unpushed_files: 2 },
  ]);
  await run(further, 'add', '.');
  await run(further, 'commit', '-m', 'work in the server');
  expect(await unpushed_files(folder, repository, options)).toContainEqual({
    name: 'shop-server',
    unpushed_files: 2,
  });
  const done = new Map([[ticket, { ticket_id: ticket, done_at: 1, deleted: false }]]);
  const clean = () =>
    cleanup_local_workspaces(tickets, done, 2, { ...options, report_path: join(root, 'report') });
  await expect(inspect_work_move(folder, true, options, repository)).rejects.toThrow();
  await clean();
  expect([main, further].map((path) => existsSync(path))).toEqual([true, true]);

  await run(further, 'push', 'origin', 'HEAD');
  await run(main, 'push', 'origin', 'HEAD');
  const work = await head(further);
  expect(await unpushed_files(folder, repository, options)).toContainEqual({
    name: 'shop-server',
    unpushed_files: 0,
  });
  // Nothing but its own list shows a stash, so this checkout looks finished.
  writeFileSync(join(further, 'code.txt'), 'set aside\n');
  await run(further, 'stash');
  await expect(inspect_work_move(folder, true, options, repository)).rejects.toThrow(
    `stashed work in ${further}`,
  );
  await clean();
  expect(await run(further, 'stash', 'list')).toContain('stash@{0}');
  await run(further, 'stash', 'drop');
  const proof = await inspect_work_move(folder, true, options, repository);
  expect(proof.further).toEqual([
    { name: 'shop-server', published_branch: branch, published_revision: work },
  ]);
  await clean();
  expect([main, further].map((path) => existsSync(path))).toEqual([false, false]);
  // The Ticket moves after its cleanup too, from the record that cleanup left.
  expect(await inspect_work_move(folder, true, options, repository)).toEqual(proof);

  await prepare_workspace(folder, ticket, repository, options);
  expect(await head(further)).toBe(work);
  const elsewhere = join(root, 'other-machine', ticket);
  mkdirSync(elsewhere, { recursive: true });
  await prepare_workspace(
    elsewhere,
    ticket,
    {
      ...repository,
      published_branch: proof.published_branch,
      published_revision: proof.published_revision,
      further: [{ ...repository.further![0]!, ...proof.further![0]! }],
    },
    options,
  );
  expect(await head(join(elsewhere, 'shop-server'))).toBe(work);
  expect(await run(join(elsewhere, 'shop-server'), 'branch', '--show-current')).toBe(branch);
  // Risk: the third move names the same branches and commits as the first, and the Worker continues
  // on the branch that the other machine left.
  const move = async (to: string, move_id: string, from: string | null, target = repository) => {
    const { further: work = [], ...main_work } = from
      ? await inspect_work_move(from, true, options, target)
      : proof;
    const moved = {
      ...target,
      ...main_work,
      further: target.further!.map((item) => ({ ...item, ...work[0] })),
    };
    writeFileSync(join(to, '.arrived-move'), move_id);
    await prepare_workspace(to, ticket, moved, { ...options, after_move: true });
    return moved;
  };
  const returned = join(root, 'first-machine', ticket);
  mkdirSync(returned, { recursive: true });
  await move(returned, 'move-0', null);
  const here = ['worktree', 'shop-server'].map((name) => join(returned, name));
  const there = ['worktree', 'shop-server'].map((name) => join(elsewhere, name));
  const states = (paths: string[]) =>
    Promise.all(
      paths.map(async (path) => [await run(path, 'branch', '--show-current'), await head(path)]),
    );
  const left = await states(here);
  // The checkouts there are older than the recorded IDs, and the first start after a move adds one.
  const first = await move(elsewhere, 'move-1', null);
  for (const path of there) {
    await run(path, 'switch', '-c', 'review');
    await run(path, 'commit', '--allow-empty', '-m', 'work there');
    await run(path, 'push', 'origin', 'HEAD');
  }
  const reviewed = await states(there);
  // A later start of the same move leaves the branch of the Worker alone.
  await prepare_workspace(elsewhere, ticket, first, options);
  expect(await states(there)).toEqual(reviewed);
  const second = await move(returned, 'move-2', elsewhere, first);
  expect(await states(here)).toEqual(reviewed);
  for (const path of here) await run(path, 'switch', branch);
  expect(await states(here)).toEqual(left);
  const third = await move(elsewhere, 'move-3', returned, second);
  expect(await states(there)).toEqual(left);
  expect([third.published_branch, third.published_revision]).toEqual(left[0]);

  // The folder is gone, and so is its branch on origin.
  await run(further, 'push', 'origin', '--delete', branch);
  rmSync(further, { recursive: true });
  const tell_worker = vi.fn(async (_words: string) => {});
  await prepare_workspace(folder, ticket, repository, { ...options, tell_worker });
  expect(readFileSync(join(further, 'code.txt'), 'utf8')).toBe('shop-server main\n');
  expect(tell_worker.mock.calls).toEqual([[expect.stringContaining('shop-server was lost')]]);

  // Risk: the recorded name of a renamed branch blocks a move, or a side branch that only this
  // machine has is left behind.
  const inspect = () => inspect_work_move(folder, true, options, repository);
  for (const checkout of [main, further]) {
    await run(checkout, 'branch', '-m', 'new-name');
    await run(checkout, 'commit', '--allow-empty', '-m', 'work');
    await run(checkout, 'push', 'origin', 'HEAD');
    const proof = { published_branch: 'new-name', published_revision: await head(checkout) };
    expect(await inspect()).toMatchObject(
      checkout === main ? proof : { further: [{ name: 'shop-server', ...proof }] },
    );

    await run(checkout, 'switch', '-c', 'side');
    await run(checkout, 'commit', '--allow-empty', '-m', 'side work');
    await run(checkout, 'switch', 'new-name');
    await expect(inspect()).rejects.toThrow(`unpushed work in ${checkout}`);
    // A merged pull request keeps its commits after its branch is deleted.
    await run(checkout, 'push', 'origin', 'side:refs/pull/7/head');
    await inspect();
    await run(checkout, 'push', 'origin', 'HEAD:refs/pull/8/head');
    await run(checkout, 'push', 'origin', '--delete', 'new-name');
    expect(await inspect()).toMatchObject(
      checkout === main ? proof : { further: [{ name: 'shop-server', ...proof }] },
    );
  }

  // The Ticket comes back. A side branch here stays, so it does not stop the start.
  await run(main, 'switch', '-c', 'only-here');
  await run(main, 'commit', '--allow-empty', '-m', 'only here');
  const only_here = await head(main);
  await run(main, 'switch', 'new-name');
  const newer = await run(join(root, 'shop-app-source'), 'rev-parse', 'main');
  const returning = { ...repository, published_branch: 'new-name', published_revision: newer };
  await prepare_workspace(folder, ticket, returning, options);
  expect(await head(main)).toBe(newer);
  expect(await run(main, 'rev-parse', 'only-here')).toBe(only_here);
}, 20_000);

// Risk: after seven days only the logs are left, and the reopened Ticket forgets the branches that
// its Worker pushed.
test('a Ticket that reopens after seven days gets each checkout back on its own branch', async () => {
  const [app, server, wiki] = [
    await published('shop-app', ['main']),
    await published('shop-server', ['main']),
    await published('wiki', ['main']),
  ];
  const further = [
    { name: 'shop-server', repository_url: server, default_branch: 'main' },
    { name: 'wiki', repository_url: wiki, default_branch: 'main' },
  ];
  const repository = { name: 'shop-app', repository_url: app, default_branch: 'main', further };
  const tickets = join(root, 'files', 'tickets');
  const folder = join(tickets, ticket);
  mkdirSync(folder, { recursive: true });
  const main = await prepare_workspace(folder, ticket, repository, options);
  const checkout = join(folder, 'shop-server');
  for (const path of [main, checkout]) {
    await run(path, 'switch', '-c', 'own-name');
    await run(path, 'commit', '--allow-empty', '-m', 'work');
    await run(path, 'push', 'origin', 'HEAD');
  }
  // One checkout without a branch does not cost the others theirs.
  await run(join(folder, 'wiki'), 'switch', '--detach');
  const work = [await head(main), await head(checkout)];
  const done = new Map([[ticket, { ticket_id: ticket, done_at: 1, deleted: false }]]);
  const report_path = join(root, 'report');
  await cleanup_local_workspaces(tickets, done, 8 * 86_400, { ...options, report_path });
  expect(readdirSync(folder)).toEqual(['logs']);
  // A name that is no folder of this Ticket is left out.
  const record_path = join(folder, 'logs', '.panels-checkout.json');
  const record = JSON.parse(readFileSync(record_path, 'utf8'));
  record.further['../elsewhere'] = { branch: 'own-name', revision: work[0] };
  writeFileSync(record_path, JSON.stringify(record));

  await prepare_workspace(folder, ticket, repository, options);
  const marker = JSON.parse(readFileSync(join(folder, OWNERSHIP_FILE), 'utf8'));
  expect(Object.keys(marker.further).sort()).toEqual(['shop-server', 'wiki']);
  expect([await head(main), await head(checkout)]).toEqual(work);
  expect(await run(checkout, 'branch', '--show-current')).toBe('own-name');
}, 20_000);
