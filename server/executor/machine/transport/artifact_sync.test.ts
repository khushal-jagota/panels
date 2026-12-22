/** Real spool rows and the real file worker. Only the two home requests are scripted. */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { FileManifest } from '../../wire.generated.ts';
import { FilesService } from '../files.ts';
import { create_machine_output_publication } from '../runner/publication.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { ExecutorHttpError } from './errors.ts';
import { MachineArtifactSync } from './artifact_sync.ts';
import type { ArtifactSyncOptions, MoveFilesAnswer } from './artifact_sync.ts';
import {
  ExecutorPaths,
  MAX_ARTIFACT_UPLOADS,
  TICKET_FILES_MAX_ATTEMPTS,
} from '../configuration.ts';
import { check_home_arrivals } from '../../testing/home_arrivals.ts';
import { read_arrival_notice } from './ticket_file_arrival.ts';

/** Null uses the real disk. */
const disk = vi.hoisted(
  (): { free: number | null; link_refused: string | null; mac: string | null } => ({
    free: null,
    link_refused: null,
    mac: null,
  }),
);
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const { mac_names } = await import('../../testing/mac_names.ts');
  return {
    ...real,
    ...mac_names(real, () => disk.mac),
    statfs: async (path: string) =>
      disk.free === null ? real.statfs(path) : { bavail: disk.free, bsize: 1 },
    link: async (from: string, to: string) => {
      if (disk.link_refused !== null && from.endsWith(disk.link_refused))
        throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      return real.link(from, to);
    },
  };
});

const stop_options = () => ({ deadline: performance.now() / 1000 + 10 });
const clock = {
  monotonic: () => performance.now() / 1000,
  now_ns: () => BigInt(Date.now()) * 1_000_000n,
};
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function fixture(
  transfer: Partial<ArtifactSyncOptions['transfer']> = {},
  scope: ArtifactSyncOptions['scope'] = 'ticket',
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'artifact-sync-')));
  const tickets = join(root, 'owners');
  const former = join(root, 'former-server', 'files', 'sprint-items');
  const ticket = join(scope === 'manager' ? former : tickets, scope);
  mkdirSync(join(ticket, 'artifacts'), { recursive: true });
  if (scope === 'manager')
    writeFileSync(join(root, 'manager-workspaces.json'), JSON.stringify({ m_new: scope }));
  const paths = new ExecutorPaths(root, {
    tickets,
    chief: join(root, 'chief'),
    managers: former,
  });
  if (scope === 'ticket') mkdirSync(join(ticket, 'logs'));
  const store = await OutboxStore.open(join(root, 'spool'), clock, stop_options(), () => {});
  const files = new FilesService();
  const uploads: string[] = [],
    removals: string[] = [],
    warnings: string[] = [],
    scans: string[] = [];
  const sent: ArtifactSyncOptions['transfer'] = {
    async upload_ticket_file(manifest: FileManifest) {
      uploads.push(`${manifest.relative_path} ${manifest.sha256}`);
    },
    async remove_ticket_file(manifest: FileManifest) {
      removals.push(manifest.relative_path);
    },
    // A home from before the file list.
    async list_ticket_files() {
      throw new ExecutorHttpError(404, 'not_found', 'Not found');
    },
    async download_ticket_file() {},
    async confirm_ticket_files() {},
    async list_served_artifacts() {
      return { files: [], unsent: [] };
    },
    async confirm_home() {},
    ...transfer,
  };
  const sync = new MachineArtifactSync({
    scope,
    store,
    files,
    transfer: sent,
    owners_root: scope === 'manager' ? paths.managers : paths.ticket_folders,
    home_for_owner(owner) {
      scans.push(owner);
      return scope === 'manager' ? paths.manager_home(owner) : join(paths.ticket_folders, owner);
    },
    ...(scope === 'manager'
      ? {
          owner_for_folder: (folder: string) => paths.manager_workspaces.owner_for_folder(folder),
          inventory_owner: (owner: string) =>
            paths.manager_workspaces.existing_folder(owner) ?? owner,
          former_owners_root: paths.former_manager_root,
        }
      : {}),
    now_ns: clock.now_ns,
    warn: (message) => warnings.push(message),
  });
  cleanup.push(async () => {
    await sync.stop(stop_options());
    await files.stop(stop_options());
    await store.stop(stop_options());
    rmSync(root, { recursive: true, force: true });
  });
  /** A file old enough that its timestamp alone proves it unchanged. */
  const write = (path: string, text: string, age_seconds = 60, owner: string = scope) => {
    const file = join(scope === 'manager' ? former : tickets, owner, path);
    writeFileSync(file, text);
    const at = Date.now() / 1000 - age_seconds;
    utimesSync(file, at, at);
  };
  return { root, ticket, store, sync, transfer: sent, uploads, removals, warnings, scans, write };
}

test('each changed artifact goes once, a deleted one is removed, and other folders stay local', async () => {
  const f = await fixture();
  mkdirSync(join(f.ticket, 'artifacts/deep'));
  mkdirSync(join(f.ticket, 'build'));
  mkdirSync(join(f.root, 'foreign'));
  f.write('artifacts/a.txt', 'first');
  f.write('artifacts/deep/b.txt', 'nested');
  f.write('build/app.bin', 'a large build product');
  f.write('logs/tools.md', '- a problem');
  writeFileSync(join(f.root, 'foreign/secret'), 'outside the Ticket');
  symlinkSync(join(f.root, 'foreign'), join(f.ticket, 'artifacts/link'), 'dir');

  // A restart resumes: the start pass finds the Ticket folder without any new item.
  f.sync.start();
  await f.sync.settled();
  expect([...f.uploads].sort()).toEqual([
    `artifacts/a.txt ${sha('first')}`,
    `artifacts/deep/b.txt ${sha('nested')}`,
    `logs/tools.md ${sha('- a problem')}`,
  ]);

  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.uploads).toHaveLength(3);

  f.write('artifacts/a.txt', 'second', 30);
  rmSync(join(f.ticket, 'artifacts/deep/b.txt'));
  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.uploads.slice(3)).toEqual([`artifacts/a.txt ${sha('second')}`]);
  expect(f.removals).toEqual(['artifacts/deep/b.txt']);

  // A missing folder is not proof that its files were deleted.
  renameSync(join(f.ticket, 'artifacts'), join(f.ticket, 'moved'));
  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.removals).toHaveLength(1);
  expect(f.store.home_files('ticket', 'ticket').map((row) => row.relative_path)).toEqual([
    'artifacts/a.txt',
    'logs/tools.md',
  ]);

  // The Ticket ran on another machine and comes back. The home has newer files.
  renameSync(join(f.ticket, 'moved'), join(f.ticket, 'artifacts'));
  f.write('artifacts/a.txt', 'late write of an old process');
  f.write('artifacts/only-here.txt', 'never sent');
  f.write('artifacts/large.bin', 'a large file that both have');
  f.write('logs/.panels-checkout.json', 'this checkout');
  // A container of the Worker can leave files that this user cannot read or remove.
  for (const folder of ['fixed', 'closed']) {
    mkdirSync(join(f.ticket, 'artifacts', folder));
    f.write(`artifacts/${folder}/out.txt`, 'from a container');
  }
  chmodSync(join(f.ticket, 'artifacts/fixed'), 0o555);
  chmodSync(join(f.ticket, 'artifacts/closed'), 0o000);
  const own = (path: string) => readFileSync(join(f.ticket, path), 'utf8');
  const home = new Map([
    ['artifacts/a.txt', 'newer plan'],
    ['artifacts/fixed/out.txt', 'from a container'],
    ['artifacts/large.bin', 'a large file that both have'],
    ['artifacts/new/c.txt', 'picture'],
    ['logs/tools.md', '- a problem'],
  ]);
  const listed = (relative_path: string, sha256: string, byte_count: number) => ({
    scope: 'ticket' as const,
    owner_id: 'ticket',
    relative_path,
    sha256,
    byte_count,
  });
  const served = () =>
    [...home].map(([path, text]) => listed(path, sha(text), Buffer.byteLength(text)));
  const long_name = `artifacts/${'n'.repeat(300)}.txt`;
  let offline = true;
  let unconfirmed = 0;
  let downloads: string[] = [];
  const confirmed: string[] = [];
  Object.assign(f.transfer, {
    list_ticket_files: async () => ({
      files: [
        ...served(),
        listed('artifacts/huge.bin', sha('huge'), Number.MAX_SAFE_INTEGER),
        listed(long_name, sha('long'), 4),
      ],
      unsent: Array.from({ length: 25 }, (_, n) => ({
        relative_path: `artifacts/private-${n}`,
        reason: 'unreadable' as const,
      })),
    }),
    download_ticket_file: async (manifest: FileManifest, target: string) => {
      downloads.push(manifest.relative_path);
      if (offline && manifest.relative_path === 'artifacts/a.txt') throw new Error('home is away');
      writeFileSync(target, home.get(manifest.relative_path)!);
    },
    confirm_ticket_files: async (ticket_id: string) => {
      confirmed.push(ticket_id);
      if (confirmed.length <= unconfirmed) throw new Error('the answer was lost');
    },
  } satisfies Partial<ArtifactSyncOptions['transfer']>);
  /** Each move brings the files once. */
  let move = 1;
  let move_note: string | null = 'Branch old is no longer on origin.';
  const bring = () =>
    f.sync.bring_before_start(
      'ticket',
      { move_id: `move-${move}`, move_note },
      new AbortController().signal,
    );
  /** Runs each pause between two tries at once. */
  const with_pauses = async (tries: () => number, count: number) => {
    for (let done = 1; done < count; done++) {
      await vi.waitFor(() => expect(tries()).toBe(done), { timeout: 5000 });
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(60_000);
    }
  };
  const old_uploads = f.uploads.length;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const failed = expect(bring()).rejects.toThrow('"artifacts/a.txt": home is away');
  await with_pauses(
    () => downloads.filter((path) => path === 'artifacts/a.txt').length,
    TICKET_FILES_MAX_ATTEMPTS,
  );
  await failed;
  // A failure leaves the old folders whole, and nobody hears that the files arrived.
  expect(own('artifacts/a.txt')).toBe('late write of an old process');
  expect(existsSync(join(f.ticket, 'artifacts/new'))).toBe(false);
  expect(confirmed).toEqual([]);

  // The next start brings only what is still missing. The swap succeeds, then the home's answer
  // is lost, and the next tries add no second copy of the earlier files.
  offline = false;
  downloads = [];
  unconfirmed = 2;
  const brought = bring();
  await with_pauses(() => confirmed.length, unconfirmed + 1);
  await brought;
  vi.useRealTimers();
  expect(downloads).toEqual(['artifacts/a.txt']);
  expect(confirmed).toHaveLength(unconfirmed + 1);
  for (const [path, text] of home) expect(own(path)).toBe(text);
  expect(own('logs/.panels-checkout.json')).toBe('this checkout');
  const [date, ...more] = readdirSync(join(f.ticket, 'earlier-files'));
  expect(more).toEqual([]);
  const earlier = join(f.ticket, 'earlier-files', date);
  expect(readdirSync(earlier)).toEqual(['artifacts']);
  // What cannot be checked or removed stays, and it does not stop the start.
  expect(readdirSync(join(earlier, 'artifacts')).sort()).toEqual([
    'a.txt',
    'closed',
    'fixed',
    'link',
    'only-here.txt',
  ]);
  // The Worker's own write changes one file.
  expect(statSync(join(f.ticket, 'artifacts/large.bin')).nlink).toBe(1);
  const notice = (await read_arrival_notice(f.ticket))!;
  expect(notice.text).toContain(join(f.ticket, 'earlier-files'));
  expect(notice.text).toContain(move_note);
  expect(notice.text).toContain(
    'because the free disk space of this machine is too small for it: "artifacts/huge.bin".',
  );
  expect(notice.text).toContain(`does not accept its name: "${long_name}"`);
  const private_names = Array.from({ length: 20 }, (_, n) => `"artifacts/private-${n}"`).join(', ');
  expect(notice.text).toContain(`because the home cannot read it: ${private_names} and 5 more.`);
  expect(notice.text).toContain('`panels file get /files/tickets/ticket/artifacts/<path in ');
  // The brought files do not go back, and a file that is not here is not removed at the home.
  const removals = f.removals.length;
  f.store.note_ticket_activity('ticket');
  await f.sync.settled();
  expect(f.uploads).toHaveLength(old_uploads);
  expect(f.removals).toHaveLength(removals);

  // A return with nothing left over has no message. A full disk stops no file that is here.
  for (const folder of ['fixed', 'closed']) chmodSync(join(earlier, 'artifacts', folder), 0o755);
  rmSync(join(f.ticket, 'earlier-files'), { recursive: true });
  Object.assign(f.transfer, {
    list_ticket_files: async () => ({ files: served(), unsent: [] }),
  });
  disk.free = 0;
  move = 2;
  move_note = null;
  downloads = [];
  await bring();
  expect(downloads).toEqual([]);
  expect(own('artifacts/large.bin')).toBe('a large file that both have');
  expect(existsSync(join(f.ticket, 'earlier-files'))).toBe(false);
  expect(await read_arrival_notice(f.ticket)).toBeNull();
  // Where a file gets no second name, a copy must fit too. The file then stays where it is kept.
  disk.link_refused = 'large.bin';
  move = 3;
  await bring();
  Object.assign(disk, { free: null, link_refused: null });
  const [kept] = readdirSync(join(f.ticket, 'earlier-files'));
  expect(readdirSync(join(f.ticket, 'earlier-files', kept, 'artifacts'))).toEqual(['large.bin']);
  expect((await read_arrival_notice(f.ticket))!.text).toContain('too small for it: "artifacts/lar');
  move = 4;
  await bring();
  expect(own('artifacts/large.bin')).toBe('a large file that both have');

  // After a server move this machine sent nothing yet. The home already has the same files. The
  // person hears the names that never go to the home, but not the record of this checkout.
  const forget = () => {
    for (const row of f.store.home_files('ticket', 'ticket'))
      f.store.forget_home_file('ticket', 'ticket', row.relative_path);
  };
  const sent_by = async (work: () => Promise<unknown>) => {
    const before = f.uploads.length;
    await work();
    return f.uploads.slice(before).map((line) => line.split(' ')[0]);
  };
  forget();
  f.write('artifacts/only-now.txt', 'new');
  f.write('artifacts/a%2Fb.html', 'no plain name');
  symlinkSync(join(f.root, 'foreign'), join(f.ticket, 'artifacts/link'), 'dir');
  expect(
    await sent_by(async () =>
      expect(await f.sync.send_before_move('ticket')).toEqual({
        problem: null,
        refused: ['artifacts/a%2Fb.html', 'artifacts/link'],
      }),
    ),
  ).toEqual(['artifacts/only-now.txt']);
  // The list only saves uploads. Without it, each file still goes.
  forget();
  Object.assign(f.transfer, {
    list_ticket_files: async () => {
      throw new Error('The server did not return its identity.');
    },
  });
  expect(
    (await sent_by(async () => (await f.sync.send_before_move('ticket')).problem)).sort(),
  ).toEqual([...home.keys(), 'artifacts/only-now.txt'].sort());
});

test('an item is queued while an upload still runs, and a failed or refused file delays nothing', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const attempts: string[] = [];
  let answered: MoveFilesAnswer | undefined;
  let sent: Promise<void> | undefined;
  let runs_elsewhere = true;
  let offline = false;
  const f = await fixture({
    async upload_ticket_file(manifest: FileManifest) {
      attempts.push(manifest.relative_path);
      if (manifest.relative_path === 'artifacts/refused.txt')
        throw new ExecutorHttpError(400, 'validation', 'invalid file');
      if (manifest.relative_path === 'artifacts/back.txt') {
        if (!runs_elsewhere) return;
        throw new ExecutorHttpError(403, 'agent_forbidden', 'Ticket runs on another machine');
      }
      if (manifest.relative_path === 'artifacts/late.txt') {
        if (!offline) return;
        throw new Error('home is offline');
      }
      if (attempts.filter((path) => path === manifest.relative_path).length === 1) {
        await held;
        throw new Error('home is offline');
      }
    },
  });
  const scripted = f.transfer.upload_ticket_file;
  f.write('artifacts/large.bin', 'slow bytes');
  f.write('artifacts/refused.txt', 'never accepted');
  f.sync.start();
  const publication = create_machine_output_publication(f.store);
  const add = (submission_id: string) =>
    publication.add(
      { submission_id, conversation_id: 'conversation', kind: 'backend_event', payload: {} },
      { owner: { kind: 'ticket', id: 'ticket' } },
    );
  try {
    await vi.waitFor(() =>
      expect([...attempts].sort()).toEqual(['artifacts/large.bin', 'artifacts/refused.txt']),
    );
    await add('tool_result');
    await add('turn_end');
    expect(f.store.pending().map((row) => row.submission_id)).toEqual(['tool_result', 'turn_end']);
    expect(attempts).toHaveLength(2);
    // A move asks for the files of a stopped Worker. The answer waits for the slow upload.
    sent = f.sync.send_before_move('ticket').then((answer) => {
      answered = answer;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBeUndefined();
  } finally {
    release();
  }
  await vi.waitFor(
    () =>
      expect(f.store.home_files('ticket', 'ticket').map((row) => row.relative_path)).toEqual([
        'artifacts/large.bin',
      ]),
    { timeout: 5000 },
  );
  await sent;
  await f.sync.settled();
  // The person hears the name of the file that stays on this machine only.
  expect(answered).toEqual({ problem: null, refused: ['artifacts/refused.txt'] });
  // One retry for the offline failure. Later passes neither send the refused file again nor
  // delete it from this disk.
  expect((await f.sync.send_before_move('ticket')).problem).toBeNull();
  expect(attempts.filter((path) => path === 'artifacts/refused.txt')).toHaveLength(1);
  expect(readFileSync(join(f.ticket, 'artifacts/refused.txt'), 'utf8')).toBe('never accepted');
  expect(attempts.filter((path) => path === 'artifacts/large.bin')).toHaveLength(2);
  expect(f.warnings.some((line) => line.includes('home is offline'))).toBe(true);
  expect(f.warnings.some((line) => line.includes('artifacts/refused.txt: HTTP 400'))).toBe(true);

  // A file is refused while its Ticket runs on another machine. It goes after the Ticket is back.
  f.write('artifacts/back.txt', 'written early');
  expect((await f.sync.send_before_move('ticket')).problem).toBeNull();
  const held_paths = () => f.store.home_files('ticket', 'ticket').map((row) => row.relative_path);
  expect(held_paths()).not.toContain('artifacts/back.txt');
  runs_elsewhere = false;
  expect((await f.sync.send_before_move('ticket')).problem).toBeNull();
  expect(held_paths()).toContain('artifacts/back.txt');

  // A file that does not go stops the move after 30 seconds, and the person reads its name.
  offline = true;
  f.write('artifacts/late.txt', 'last words');
  const refused_move = f.sync.send_before_move('ticket');
  await vi.waitFor(() =>
    expect(f.warnings.some((line) => line.includes('artifacts/late.txt'))).toBe(true),
  );
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await refused_move).problem).toMatch(
    /could not send "artifacts\/late\.txt".*home is offline/,
  );
  // The next try moves bytes for longer than one answer. The old failure is over.
  const slow = Promise.withResolvers<void>();
  let uploading = false;
  f.transfer.upload_ticket_file = async (_manifest, _source, _signal, moved) => {
    moved?.();
    uploading = true;
    await slow.promise;
  };
  const moving = f.sync.send_before_move('ticket');
  await vi.waitFor(() => expect(uploading).toBe(true));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await moving).toMatchObject({ sending: true });
  // The same file fails twice in this move. Bytes that move no longer hide it, and the person
  // reads why.
  const second = Promise.withResolvers<void>();
  let again = false;
  f.transfer.upload_ticket_file = async () => {
    again = true;
    await second.promise;
  };
  slow.reject(new Error('home is full'));
  const failures = () => f.warnings.filter((line) => line.includes('home is full')).length;
  await vi.waitFor(() => expect(failures()).toBe(1));
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() => expect(again).toBe(true));
  const third = Promise.withResolvers<void>();
  uploading = false;
  f.transfer.upload_ticket_file = async (_manifest, _source, _signal, moved) => {
    moved?.();
    uploading = true;
    await third.promise;
  };
  second.reject(new Error('home is full'));
  await vi.waitFor(() => expect(failures()).toBe(2));
  const fails_twice = f.sync.send_before_move('ticket');
  await vi.waitFor(() => expect(uploading).toBe(true));
  await vi.advanceTimersByTimeAsync(30_000);
  const answer = await fails_twice;
  expect(answer.problem).toMatch(/could not send "artifacts\/late\.txt".*home is full/);
  expect(answer.sending).toBeUndefined();
  // The person tries the move again. The file only waits for its turn now, and it failed before
  // this move.
  const turn = Promise.withResolvers<void>();
  uploading = false;
  f.transfer.upload_ticket_file = async () => {
    uploading = true;
    await turn.promise;
  };
  third.reject(new Error('home is full'));
  await vi.waitFor(() => expect(failures()).toBe(3));
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  await vi.advanceTimersByTimeAsync(10_000);
  await vi.waitFor(() => expect(uploading).toBe(true));
  const waits = f.sync.send_before_move('ticket');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await waits).toMatchObject({ sending: true });
  turn.reject(new Error('home is full'));
  f.transfer.upload_ticket_file = scripted;
  // Nothing moves the timers now, so only the new request can end the pause.
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
  offline = false;
  expect((await f.sync.send_before_move('ticket')).problem).toBeNull();
  expect(held_paths()).toContain('artifacts/late.txt');

  // A removal fails once and then works. A slow upload after it is not blamed for it.
  rmSync(join(f.ticket, 'artifacts/late.txt'));
  f.write('artifacts/after.txt', 'slow');
  const { remove_ticket_file } = f.transfer;
  let removals = 0;
  f.transfer.remove_ticket_file = async (...file) => {
    if (++removals === 1) throw new Error('home is offline');
    return remove_ticket_file(...file);
  };
  const last = Promise.withResolvers<void>();
  uploading = false;
  f.transfer.upload_ticket_file = async () => {
    uploading = true;
    await last.promise;
  };
  const removed = f.sync.send_before_move('ticket');
  await vi.waitFor(() => expect(removals).toBe(1));
  await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(1));
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.waitFor(() => expect(uploading).toBe(true));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await removed).toMatchObject({ sending: true });
  last.resolve();
  await f.sync.settled();
});

test('Tickets share upload slots and shutdown does not start queued uploads', async () => {
  const active = new Map<string, () => void>();
  const started: string[] = [];
  const f = await fixture({
    async upload_ticket_file(manifest, _source, signal) {
      expect(signal?.aborted).toBe(false);
      const name = `${manifest.owner_id}/${manifest.relative_path}`;
      const gate = Promise.withResolvers<void>();
      started.push(name);
      active.set(name, gate.resolve);
      try {
        await gate.promise;
        signal?.throwIfAborted();
      } finally {
        active.delete(name);
      }
    },
  });
  const other = 'other';
  mkdirSync(join(f.root, 'owners', other, 'artifacts'), { recursive: true });
  mkdirSync(join(f.root, 'owners', other, 'logs'));
  for (let n = 0; n < 8; n++) f.write(`artifacts/${n}.txt`, String(n));
  f.write('artifacts/small.txt', 'other Ticket', 60, other);
  mkdirSync(join(f.root, 'owners/moving/artifacts'), { recursive: true });
  f.write('artifacts/plan.txt', 'moving Ticket', 60, 'moving');
  const read_versions = vi.spyOn(f.store, 'home_files');
  try {
    f.sync.request('ticket');
    await vi.waitFor(() => expect(active.size).toBe(MAX_ARTIFACT_UPLOADS));
    f.sync.request(other);
    await vi.waitFor(() => expect(read_versions).toHaveBeenCalledWith('ticket', other));
    expect(started).toHaveLength(MAX_ARTIFACT_UPLOADS);
    // A Ticket whose move waits asks last and still gets the first free place.
    const move = f.sync.send_before_move('moving');
    await vi.waitFor(() => expect(read_versions).toHaveBeenCalledWith('ticket', 'moving'));

    active.values().next().value!();
    await vi.waitFor(() => expect(active.has('moving/artifacts/plan.txt')).toBe(true));
    expect(started).toHaveLength(MAX_ARTIFACT_UPLOADS + 1);
    active.get('moving/artifacts/plan.txt')!();
    expect((await move).problem).toBeNull();
    await vi.waitFor(() => expect(active.has(`${other}/artifacts/small.txt`)).toBe(true));
    expect(active.size).toBe(MAX_ARTIFACT_UPLOADS);

    let stopped = false;
    const stopping = f.sync.stop(stop_options()).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    for (const release of active.values()) release();
    await stopping;
    expect(active.size).toBe(0);
    expect(started).toHaveLength(MAX_ARTIFACT_UPLOADS + 2);
  } finally {
    for (const release of active.values()) release();
    read_versions.mockRestore();
  }
});

test('a later pass waits to replace or remove files while an earlier upload is active', async () => {
  const old = 'older version';
  const replacement = 'replacement version';
  const original = 'artifacts/update.txt';
  const removed = 'artifacts/remove.txt';
  const old_upload = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const operations: string[] = [];
  const f = await fixture({
    async upload_ticket_file(manifest) {
      if (manifest.relative_path === original && manifest.sha256 === sha(old)) {
        started.resolve();
        await old_upload.promise;
      }
      operations.push(manifest.relative_path + ' ' + manifest.sha256);
    },
    async remove_ticket_file(manifest) {
      operations.push(`remove ${manifest.relative_path}`);
    },
  });
  try {
    f.write(original, old);
    f.write(removed, old);
    f.sync.request('ticket');
    await started.promise;
    await vi.waitFor(() => expect(operations).toEqual([`${removed} ${sha(old)}`]));
    f.write(original, replacement, 30);
    rmSync(join(f.ticket, removed));
    f.sync.request('ticket');
    expect(f.scans).toEqual(['ticket']);
    old_upload.resolve();
    await f.sync.settled();
    expect(f.scans).toEqual(['ticket', 'ticket']);
    expect(operations).toEqual([
      `${removed} ${sha(old)}`,
      `${original} ${sha(old)}`,
      `remove ${removed}`,
      `${original} ${sha(replacement)}`,
    ]);
  } finally {
    old_upload.resolve();
  }
});

test("a Manager's artifacts use its current identity after it binds its existing home", async () => {
  const sent: string[] = [];
  const f = await fixture(
    {
      async upload_ticket_file(manifest: FileManifest) {
        sent.push(`${manifest.scope}:${manifest.owner_id} ${manifest.relative_path}`);
      },
    },
    'manager',
  );
  mkdirSync(join(f.ticket, 'artifacts/deep'));
  mkdirSync(join(f.ticket, 'logs'));
  f.write('artifacts/page.md', 'visible');
  f.write('artifacts/deep/b.txt', 'nested');
  f.write('logs/tools.md', 'private');
  f.write('CLAUDE.md', 'instructions');
  f.sync.start();
  await f.sync.settled();
  expect(sent).toEqual(['manager:m_new page.md', 'manager:m_new deep/b.txt']);

  // A Manager's activity, not a Ticket's, starts its pass.
  rmSync(join(f.ticket, 'artifacts/deep/b.txt'));
  f.store.note_ticket_activity('manager');
  await f.sync.settled();
  expect(f.removals).toEqual([]);
  f.store.note_manager_activity('m_new');
  await f.sync.settled();
  expect(f.removals).toEqual(['deep/b.txt']);
  expect(f.store.home_files('manager', 'manager').map((row) => row.relative_path)).toEqual([
    'page.md',
  ]);
  expect(f.store.home_files('ticket', 'manager')).toEqual([]);
  expect(f.store.home_files('manager', 'm_new')).toEqual([]);

  // The whole home of a moved Manager arrives over what this machine already has.
  await check_home_arrivals(f.root, (folder) => (disk.mac = folder));
});
