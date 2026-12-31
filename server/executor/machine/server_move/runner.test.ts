import { createHash } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { createServer, Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type {
  ServerMoveInstallRequest,
  ServerMoveRemoveRequest,
} from '../../../server_move/contracts.ts';
import { free_loopback_port } from '../../../testing/free_port.ts';
import type { MachineServerRecord } from '../../../server_link/contracts.ts';
import { home_command_wrapper } from '../../../installation/logic/home.ts';
import { FilesService } from '../files.ts';
import { old_server_database } from '../testing/old_server.ts';
import { atomic_record } from '../runtime/records.ts';
import { executor_link_server_folders } from '../transport/executor_link.ts';
import { CONNECTORS } from '../transport/http.ts';
import { HttpSessions } from '../transport/sessions.ts';
import type { HttpRequest, ReplyReader } from '../transport/contracts.ts';
import { ServerMoveFailure } from './contracts.ts';
import { place_for_server } from './old_servers.ts';
import { MachineServerMove } from './runner.ts';

/** Each case runs several whole moves, with real files, and the machine can be busy. */
vi.setConfig({ testTimeout: 60_000 });

const OLD = 'https://old.example';
const MOVE = 'move-1';
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
interface Answer {
  readonly status?: number;
  readonly body: Buffer | string | object;
  readonly headers?: Record<string, string>;
}
type Route = (body: unknown) => Answer;
const roots: string[] = [],
  workers: FilesService[] = [],
  runners: MachineServerMove[] = [];
/** The port of a case that names none. */
let free_port: number;
beforeEach(async () => {
  free_port = await free_loopback_port();
});
afterEach(async () => {
  for (const runner of runners.splice(0))
    await runner.stop({ deadline: performance.now() / 1000 + 5 });
  for (const files of workers.splice(0)) {
    await files.stop({ deadline: performance.now() / 1000 + 5 });
    await files.settled();
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(
  options: {
    package_bytes?: Buffer;
    commit?: boolean;
    garbled_check?: boolean;
    port?: number;
    /** What the old server does with a failure report. Null loses the connection. */
    failure_report?: () => Answer | null;
    /** The home ended the run while this machine slept: every later request of the run is refused. */
    ended_at?: 'package' | 'pause';
    /** The first server of this machine works in this folder of the account. */
    own_server?: string;
    /** This machine does not let the new server run after a logout. */
    stops_at_logout?: boolean;
    left_out?: { count: number; names: string[] };
    /** A folder name that makes the account folder longer. */
    account?: string;
  } = {},
) {
  // Short, because the path of the new server's socket has a limit.
  const base = realpathSync(mkdtempSync(tmpdir() + '/'));
  roots.push(base);
  const home = join(base, options.account ?? '');
  mkdirSync(home, { recursive: true });
  const root = join(home, 'executor');
  const link = join(home, 'new-server.sock');
  const archive = Buffer.from('sealed server package');
  const files_before = { 'state/a.json': '{"a":1}', 'state/gone.json': 'removed later' };
  const files_after = {
    'state/a.json': '{"a":2}',
    'planner.db': 'database copy',
    'files/tickets/t1/artifacts/note.md': 'written in the pause',
  };
  const listed = (entries: Record<string, string>) =>
    Object.fromEntries(Object.entries(entries).map(([path, text]) => [path, sha(text)]));
  let paused = false,
    ended = false,
    move_number = 4;
  const reports: unknown[] = [],
    requests: string[] = [],
    identity_on_old: boolean[] = [],
    installs: (ServerMoveInstallRequest | ServerMoveRemoveRequest)[] = [],
    saved: string[] = [],
    commits: unknown[] = [],
    logs: string[] = [];
  const instruction = {
    move_id: MOVE,
    phase: 'copying',
    server_url: 'https://new.example',
    port: options.port ?? free_port,
    server_id: 'server-1',
    move_number,
    package: {
      platform: 'linux',
      revision: 'a'.repeat(40),
      archive_sha256: sha(archive),
      archive_size: archive.length,
    },
    trusted_ingress: null,
    settings: { tick_seconds: '30' },
    local_settings: ['package_list_url'],
  };
  const state_file = (path: string): Answer => {
    const text = (paused ? files_after : files_before) as Record<string, string | undefined>;
    const bytes = text[path];
    if (bytes === undefined) return { status: 404, body: { error: { code: 'missing' } } };
    return { body: bytes, headers: { 'x-regular-staff-file-sha256': sha(bytes) } };
  };
  const routes: Record<string, Route> = {
    [`${OLD} GET /api/executor/server-move`]: () => ({ body: instruction }),
    [`${OLD} GET /api/executor/server-move/${MOVE}/package`]: () => ({
      body: options.package_bytes ?? archive,
    }),
    [`${OLD} GET /api/executor/server-move/${MOVE}/files`]: () => ({
      body: { complete: false, manifest: listed(files_before) },
    }),
    [`${OLD} POST /api/executor/server-move/${MOVE}/pause`]: () => {
      paused = true;
      const manifest = {
        ...listed(files_after),
        'files/tickets/t1/artifacts/note.md': sha('listed before the edit'),
        'files/tickets/t1/artifacts/gone.md': sha('removed in the pause'),
      };
      return { body: { complete: true, manifest, left_out: options.left_out } };
    },
    [`${OLD} POST /api/executor/server-move/${MOVE}/report`]: (body) => {
      if ((body as { state: string }).state === 'failed' && options.failure_report) {
        const answer = options.failure_report();
        if (answer === null) throw new Error('The connection was lost.');
        if (answer.status !== undefined) return answer;
      }
      reports.push(body);
      if (options.garbled_check && (body as { state: string }).state === 'checked') {
        instruction.phase = 'committing';
        return { body: 'not json' };
      }
      return {
        body: {
          commit: (body as { state: string }).state === 'checked' && options.commit !== false,
        },
      };
    },
    [`${OLD} POST /api/executor/server-move/${MOVE}/switched`]: () => ({ body: {} }),
    [`${link} POST /api/executor/server-move/held/probe`]: () => ({
      body: { job_id: 'job-1', nonce: 'nonce-1' },
    }),
    [`${link} POST /api/executor/server-move/held/probe/job-1`]: (body) => {
      expect(body).toEqual({ nonce: 'nonce-1' });
      return { body: { answered: true } };
    },
    [`${link} GET /api/server-link`]: () => ({
      body: {
        server_id: 'server-1',
        move_number,
        server_url: 'https://new.example',
        state: 'active',
      },
    }),
    [`${link} POST /api/executor/server-move/held/commit`]: (body) => {
      commits.push(body);
      move_number = 5;
      return { body: { server_id: 'server-1', move_number } };
    },
  };
  class ScriptedSession extends HttpSessions {
    private readonly target: string;
    private readonly checks_identity: boolean;
    constructor(address: string, checks_identity: boolean) {
      super(address, CONNECTORS);
      this.target = address;
      this.checks_identity = checks_identity;
    }
    override async request<T>(
      input: HttpRequest,
      _headers: Readonly<Record<string, string>>,
      consume: ReplyReader<T>,
    ): Promise<T> {
      const path = input.path.split('?')[0]!;
      const key = `${this.target} ${input.method} ${path}`;
      requests.push(key);
      if (options.ended_at && path.endsWith('/' + options.ended_at)) ended = true;
      if (this.target === OLD && path.endsWith('/switched'))
        identity_on_old.push(this.checks_identity);
      const route =
        routes[key] ??
        (path.endsWith('/file')
          ? () => state_file(new URL(input.path, 'http://x').searchParams.get('path')!)
          : undefined);
      if (!route) throw new Error(`unscripted ${key}`);
      const body = input.body
        ? JSON.parse(Buffer.from(input.body as Uint8Array).toString())
        : undefined;
      // The instruction still names the ended run, so the machine learns that it failed.
      if (ended && this.target === OLD) instruction.phase = 'failed';
      const answer: Answer =
        ended && path.includes(MOVE)
          ? { status: 404, body: { error: { code: 'not_found', message: 'No active move.' } } }
          : route(body);
      const response = new IncomingMessage(new Socket());
      response.statusCode = answer.status ?? 200;
      response.headers = { ...answer.headers };
      response.push(
        Buffer.isBuffer(answer.body) || typeof answer.body === 'string'
          ? Buffer.from(answer.body)
          : Buffer.from(JSON.stringify(answer.body)),
      );
      response.push(null);
      try {
        return await consume(response);
      } finally {
        response.destroy();
      }
    }
    override async close(): Promise<void> {}
  }
  const files = new FilesService();
  workers.push(files);
  const runner = new MachineServerMove({
    root,
    machine_id: 'machine-b',
    platform: 'linux',
    home,
    saved_folders:
      options.own_server === undefined
        ? null
        : executor_link_server_folders(
            join(home, options.own_server, 'data/executor-link/server.sock'),
          ),
    files,
    authentication_headers: () => ({ 'X-Regular-Staff-Executor-ID': 'machine-b' }),
    server_address: () => OLD,
    server_session: () => new ScriptedSession(OLD, true),
    session: (address) => new ScriptedSession(address, false),
    save_server_address: async (address): Promise<MachineServerRecord> => {
      saved.push(address);
      return { server_url: address, server_id: 'server-1', highest_move_number: move_number };
    },
    extract: async (_archive, destination) => {
      await mkdir(join(destination, 'server/installation'), { recursive: true });
    },
    async stay_on() {
      if (options.stops_at_logout) throw new ServerMoveFailure('It stops after a logout.');
    },
    installer: async (_payload, request) => {
      installs.push(request);
      if (request.command === 'remove') {
        rmSync(request.root, { recursive: true, force: true });
        return '';
      }
      await mkdir(request.root, { recursive: true });
      await rename(request.data_directory, join(request.root, 'data'));
      return JSON.stringify({
        root: request.root,
        data_directory: join(request.root, 'data'),
        executor_link: link,
      });
    },
    log: (message) => logs.push(message),
  });
  runners.push(runner);
  const install_root = join(home, '.local/share/regular-staff-home');
  const work = join(root, 'server-move', MOVE);
  return {
    runner,
    home,
    root,
    work,
    link,
    install_root,
    files,
    reports,
    requests,
    identity_on_old,
    installs,
    saved,
    commits,
    logs,
  };
}
async function settle(runner: MachineServerMove): Promise<void> {
  for (let index = 0; index < 3; index++) await runner.settled();
}

test('a committed move carries exactly the complete list and switches with the old server told plainly, also back to a machine with old server folders', async () => {
  const move = fixture();
  move.runner.start();
  await settle(move.runner);
  move.runner.notice({ move_id: MOVE });
  move.runner.notice({ move_id: MOVE });
  await settle(move.runner);
  const install = move.installs[0] as ServerMoveInstallRequest;
  expect(move.installs.map((request) => request.command)).toEqual(['install']);
  expect(install.held).toEqual({
    move_id: MOVE,
    target_machine_id: 'machine-b',
    server_url: 'https://new.example',
    server_id: 'server-1',
    move_number: 4,
  });
  expect((await readdir(join(move.install_root, 'data/state'))).sort()).toEqual(['a.json']);
  expect(readFileSync(join(move.install_root, 'data/state/a.json'), 'utf8')).toBe('{"a":2}');
  expect(readFileSync(join(move.install_root, 'data/planner.db'), 'utf8')).toBe('database copy');
  expect(await readdir(join(move.install_root, 'data/files/tickets/t1/artifacts'))).toEqual([
    'note.md',
  ]);
  expect(move.reports).toEqual([{ state: 'checked' }]);
  expect(move.saved).toEqual([move.link]);
  expect(move.requests.filter((key) => key.endsWith('/held/commit'))).toHaveLength(1);
  expect(move.identity_on_old).toEqual([false]);
  expect(existsSync(move.work)).toBe(false);
  expect(install).toMatchObject({ root: move.install_root, service: 'com.regularstaff.home' });

  // The server comes back a second time. It takes the next free folder and service name, and
  // leaves each older folder as it is. The panels command follows.
  const back = fixture();
  const left = { state: 'moved', server_id: 'server-1' } as const;
  const olds = [
    await old_server(back.home, 'panels-home', left),
    await old_server(back.home, 'regular-staff-home-2', left),
    await old_server(back.home, 'regular-staff-home', left),
  ];
  const units = join(back.home, '.config/systemd/user');
  await mkdir(units, { recursive: true });
  // The third name is taken too: the first server of this machine had its own folder.
  const first = join(back.home, 'my server');
  old_server_database(join(first, 'data'), left).close();
  await writeFile(
    join(units, 'com.regularstaff.home-3.service'),
    `[Service]\nWorkingDirectory=${first}\n`,
  );
  // Of the fourth name only the machine code service is left. It is not free either.
  await writeFile(join(units, 'com.regularstaff.home-4.machine.service'), '[Service]\n');
  const command = join(back.home, '.local/bin/panels');
  await mkdir(dirname(command), { recursive: true });
  await writeFile(command, home_command_wrapper(olds[1]!), { mode: 0o755 });
  const staff = join(dirname(command), 'staff');
  await writeFile(staff, home_command_wrapper(olds[1]!, 'staff'), { mode: 0o755 });
  const contents = () =>
    olds.map((root) =>
      readdirSync(join(root, 'data'), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [entry.name, sha(readFileSync(join(entry.parentPath, entry.name)))]),
    );
  const before = contents();
  await run_move(back);
  const fifth = join(back.home, '.local/share/regular-staff-home-5');
  expect(back.installs).toMatchObject([
    { command: 'install', root: fifth, service: 'com.regularstaff.home-5' },
  ]);
  expect(back.saved).toEqual([back.link]);
  expect(contents()).toEqual(before);
  expect(readFileSync(command, 'utf8')).toBe(home_command_wrapper(fifth));
  expect(readFileSync(staff, 'utf8')).toBe(home_command_wrapper(fifth, 'staff'));
  expect(statSync(command).mode & 0o777).toBe(0o755);
  expect(back.commits).toEqual([
    { move_id: MOVE, old_command: null, local_settings: ['package_list_url'] },
  ]);

  // The first server of this machine has its own folder and a command that a person wrote. The
  // command stays, and the person hears of it.
  const left_out = { count: 1, names: ['files/chief/AGENTS.md'] };
  const own = fixture({ own_server: 'Deployments/current', left_out });
  old_server_database(join(own.home, 'Deployments/current/data'), left).close();
  const written = join(own.home, '.local/bin/panels');
  await mkdir(dirname(written), { recursive: true });
  const script = '#!/bin/sh\nset -eu\n\nexec "$HOME/Deployments/current/app/bin/panels" "$@"\n';
  await writeFile(written, script, { mode: 0o755 });
  await run_move(own);
  expect(own.installs).toMatchObject([
    { root: own.install_root, service: 'com.regularstaff.home' },
  ]);
  expect(readFileSync(written, 'utf8')).toBe(script);
  expect(own.commits).toEqual([
    { move_id: MOVE, old_command: written, left_out, local_settings: ['package_list_url'] },
  ]);
  expect(own.logs).toContainEqual(
    expect.stringContaining(`The command ${written} on this machine still opens the old server.`),
  );
});

test('an installed server or a busy port stops the move before any download; a package that differs from its digest fails closed; a lost report goes again, and an ended run leaves nothing', async () => {
  const occupied = fixture();
  await mkdir(occupied.install_root, { recursive: true });
  await writeFile(join(occupied.install_root, 'marker'), 'another server');
  occupied.runner.start();
  await settle(occupied.runner);
  occupied.runner.notice({ move_id: MOVE });
  await settle(occupied.runner);
  expect(occupied.reports).toEqual([
    { state: 'failed', reason: `A server is already installed at ${occupied.install_root}.` },
  ]);
  expect(occupied.requests.filter((key) => /\/(package|files|pause)$/.test(key))).toEqual([]);
  expect(occupied.installs).toEqual([]);
  expect(readFileSync(join(occupied.install_root, 'marker'), 'utf8')).toBe('another server');
  expect(existsSync(occupied.work)).toBe(false);

  const logged_out = fixture({ stops_at_logout: true });
  await run_move(logged_out);
  expect(logged_out.reports).toEqual([{ state: 'failed', reason: 'It stops after a logout.' }]);
  expect(logged_out.requests.filter((key) => /\/(package|files|pause)$/.test(key))).toEqual([]);
  expect(existsSync(logged_out.work)).toBe(false);

  // Only a folder that this same server left is no refusal, also behind a free default folder.
  for (const [name, record] of [
    ['panels-home', { state: 'active', server_id: 'server-1' }],
    ['panels-home', { state: 'moved', server_id: 'another' }],
    ['panels-home-2', { state: 'active', server_id: 'another' }],
    ['regular-staff-home', { state: 'active', server_id: 'another' }],
    ['regular-staff-home-2', { state: 'active', server_id: 'another' }],
  ] as const) {
    const other = fixture();
    const root = await old_server(other.home, name, record);
    await run_move(other);
    expect(other.reports).toEqual([
      { state: 'failed', reason: `A server is already installed at ${root}.` },
    ]);
    expect(other.requests.some((key) => key.endsWith('/package'))).toBe(false);
  }

  // The server came back under the other name. Only its active copy blocks another move.
  for (const platform of ['darwin', 'linux'] as const) {
    const names =
      platform === 'darwin'
        ? ['Library/Application Support/PanelsHome', 'Library/Application Support/RegularStaff']
        : ['.local/share/panels-home', '.local/share/regular-staff-home'];
    for (const active of names) {
      const { home } = fixture();
      for (const name of names)
        old_server_database(join(home, name, 'data'), {
          state: name === active ? 'active' : 'moved',
          server_id: 'server-1',
        }).close();
      await expect(
        place_for_server({ home, platform, server_id: 'server-1', saved_folders: null }),
      ).rejects.toThrow('A server is already installed at ' + join(home, active) + '.');
    }
  }

  // The same rule judges the folder of the first server, which can be anywhere. An old server that
  // stopped before it learned of its move gets the one hint that helps.
  for (const phase of [null, 'committing']) {
    const own = fixture({ own_server: 'Deployments/current' });
    const root = join(own.home, 'Deployments/current');
    const record = { state: 'active', server_id: 'server-1' } as const;
    old_server_database(join(root, 'data'), record).close();
    if (phase !== null)
      await writeFile(
        join(root, 'data/move-attempt.json'),
        JSON.stringify({ phase, server_id: 'server-1' }),
      );
    await run_move(own);
    expect(own.reports).toEqual([
      {
        state: 'failed',
        reason:
          phase === null
            ? `A server is already installed at ${root}.`
            : `The old server at ${root} stopped before it learned that it moved. Start it once, then move the server again.`,
      },
    ]);
    expect(own.requests.some((key) => key.endsWith('/package'))).toBe(false);
  }

  // A folder whose socket path is too long is refused before the copy, not in the pause.
  for (const length of [24, 25, 26, 27]) {
    const home = '/Users/' + 'a'.repeat(length);
    const place = place_for_server({
      home,
      platform: 'darwin',
      server_id: 'server-1',
      saved_folders: null,
    });
    if (length === 27) await expect(place).rejects.toThrow(/too long/);
    else
      expect(await place).toEqual({
        root: join(
          home,
          'Library/Application Support',
          length === 24 ? 'RegularStaff' : 'PanelsHome',
        ),
        service: 'com.regularstaff.home',
      });
  }
  const long = fixture({ account: 'a'.repeat(60) });
  await run_move(long);
  expect(long.reports).toEqual([
    {
      state: 'failed',
      reason: expect.stringMatching(/new server folder is \d+ characters too long/),
    },
  ]);
  expect(long.requests.some((key) => key.endsWith('/package'))).toBe(false);

  // A busy port ends the run just as early, and the refusal names a free one.
  const holder = createServer();
  await new Promise<void>((done) => holder.listen({ host: '127.0.0.1', port: 0 }, done));
  const { port } = holder.address() as AddressInfo;
  const busy = fixture({ port });
  await run_move(busy);
  holder.close();
  const [{ reason }] = busy.reports as [{ reason: string }];
  const free = /^Port (\d+) is busy on this machine\. Port (\d+) is free/.exec(reason)!;
  expect(Number(free[1])).toBe(port);
  expect(Number(free[2])).toBeGreaterThan(port);
  expect(busy.requests.some((key) => key.endsWith('/package'))).toBe(false);

  const move = fixture({ package_bytes: Buffer.from('sealed server packagE') });
  move.runner.start();
  await settle(move.runner);
  move.runner.notice({ move_id: MOVE });
  await settle(move.runner);
  expect(move.reports).toEqual([
    { state: 'failed', reason: 'The server package does not match its digest.' },
  ]);
  expect(move.requests.some((key) => key.endsWith('/pause'))).toBe(false);
  expect(move.installs).toEqual([]);
  expect(existsSync(move.work)).toBe(false);

  // A lost report goes again with each notice, until the old server takes it or ended the run.
  for (const last of [{ body: {} }, { status: 404, body: { error: { code: 'not_found' } } }]) {
    let attempts = 0;
    const lost = fixture({
      package_bytes: Buffer.from('sealed server packagE'),
      failure_report: () => (++attempts < 3 ? null : last),
    });
    await run_move(lost);
    for (let lease = 0; lease < 5; lease++) {
      lost.runner.notice({ move_id: MOVE });
      await settle(lost.runner);
    }
    expect(attempts).toBe(3);
    expect(lost.reports).toHaveLength(last.status === undefined ? 1 : 0);
    expect(lost.requests.filter((key) => key.endsWith('/package'))).toHaveLength(1);
    expect(existsSync(lost.work)).toBe(false);
  }

  // The home ended the run while this machine slept. It removes its copy and installs nothing.
  for (const ended_at of ['package', 'pause'] as const) {
    const late = fixture({ ended_at });
    await run_move(late);
    expect(late.requests.some((key) => key.endsWith('/' + ended_at))).toBe(true);
    expect(late.installs).toEqual([]);
    expect(existsSync(late.install_root)).toBe(false);
    expect(existsSync(late.work)).toBe(false);
    const before = late.requests.length;
    late.runner.notice({ move_id: MOVE });
    await settle(late.runner);
    expect(late.requests).toHaveLength(before);
  }
});

/** What a server that moved away, or another server, left on this machine. */
async function old_server(
  home: string,
  name: string,
  record: { state: 'active' | 'moved'; server_id: string },
) {
  const root = join(home, '.local/share', name);
  old_server_database(join(root, 'data'), record).close();
  await mkdir(join(root, 'data/files/tickets/t_old'), { recursive: true });
  await writeFile(join(root, 'data/files/tickets/t_old/notes.md'), 'work of the first machine');
  return root;
}
async function run_move(move: ReturnType<typeof fixture>) {
  move.runner.start();
  await settle(move.runner);
  move.runner.notice({ move_id: MOVE });
  await settle(move.runner);
}

test('a refused commit removes the installed server and the move folder, and never switches', async () => {
  const move = fixture({ commit: false });
  move.runner.start();
  await settle(move.runner);
  move.runner.notice({ move_id: MOVE });
  await settle(move.runner);
  expect(move.installs.map((request) => request.command)).toEqual(['install', 'remove']);
  expect(move.reports).toEqual([
    { state: 'checked' },
    { state: 'failed', reason: 'The old server did not commit the move.' },
  ]);
  expect(move.saved).toEqual([]);
  expect(existsSync(move.install_root)).toBe(false);
  expect(existsSync(move.work)).toBe(false);
});

test('after a restart a committed leftover finishes its switch even though no server knows the run', async () => {
  const move = fixture();
  await mkdir(join(move.work, 'payload'), { recursive: true });
  await mkdir(move.install_root, { recursive: true });
  await writeFile(join(move.install_root, 'marker'), '');
  await atomic_record(move.files, join(move.work, 'run.json'), {
    instruction: {
      move_id: MOVE,
      phase: 'paused',
      server_url: 'https://new.example',
      port: 8800,
      server_id: 'server-1',
      move_number: 4,
      package: {
        platform: 'linux',
        revision: 'a'.repeat(40),
        archive_sha256: 'b'.repeat(64),
        archive_size: 1,
      },
      trusted_ingress: null,
    },
    old_address: OLD,
    installation: {
      root: move.install_root,
      service: 'com.regularstaff.home',
      executor_link: move.link,
    },
    checked_at_ms: 1,
    committed: true,
  });
  move.runner.start();
  await settle(move.runner);
  expect(move.installs).toEqual([]);
  expect(move.saved).toEqual([move.link]);
  expect(existsSync(join(move.install_root, 'marker'))).toBe(true);
  expect(existsSync(move.work)).toBe(false);
});

test('after checked, an unclear answer follows the committing phase and never removes the new server', async () => {
  const move = fixture({ garbled_check: true });
  move.runner.start();
  await settle(move.runner);
  move.runner.notice({ move_id: MOVE });
  await settle(move.runner);
  expect(move.installs.map((request) => request.command)).toEqual(['install']);
  expect(move.reports).toEqual([{ state: 'checked' }]);
  expect(move.saved).toEqual([move.link]);
  expect(existsSync(join(move.install_root, 'data/planner.db'))).toBe(true);
  expect(existsSync(move.work)).toBe(false);
});
