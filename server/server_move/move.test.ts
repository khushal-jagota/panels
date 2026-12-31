/**
 * New boundaries, no existing coverage: the old server's pause and its complete list with a
 * database copy, the lift after a failure, restart recovery, and the held server's commit
 * and target-only admission on its local executor link. The copy runs in a real child process:
 * its limit, its failures and its snapshot under check-ins. Reuses the Ticket database seed,
 * a private temporary server folder, and Fastify with one loopback and one socket listener.
 */
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import type { SpawnOptions } from 'node:child_process';
import { connection_paths } from '../connections/vault.ts';
import { request as http_request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { create, fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { loadConfig } from '../core/config.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { createDatabase, onlineBackup, verifyDatabaseIntegrity } from '../core/database/index.ts';
import { HttpError } from '../core/http/errors.ts';
import { open_executor_link } from '../core/http/executor_link.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { sha256_file } from '../environments/server_state/checksums.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import {
  issue_home_machine_credential,
  register_machine,
} from '../machines/executor_credentials.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { now_ms } from '../executor/clock.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { initialize_server_location, read_server_location } from '../server_link/data.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { start_home_labels } from '../tickets/core/home_labels.ts';
import { record_checker_heartbeat } from '../stalls/checker.ts';
import { due_alarms, read_database } from '../stalls/watchdog.ts';
import type { ServerMoveHeldMarker } from './contracts.ts';
import {
  SERVER_MOVE_ATTEMPT_FILE,
  SERVER_MOVE_DIRECTORY,
  SERVER_MOVE_HELD_FILE,
  SERVER_MOVE_HELD_IDENTITY_PATH,
  SERVER_MOVE_PAUSE_LIMIT_SECONDS,
} from './contracts.ts';
import { ServerMoveAttemptStore } from './data/attempt_store.ts';
import { HeldServerMove } from './held_service.ts';
import { secrets_to_move } from './composition.ts';
import { SERVER_MOVE_AWAKE_STEP_SECONDS } from './configuration.ts';
import { startup_move_hold } from './hold.ts';
import type { ServerPackageCache } from './packages/cache.ts';
import { create_server_move_executor_routes } from './routes.ts';
import { ServerMoveCoordinator } from './service.ts';
import { state_copy_in_child } from './state_copy.ts';
import type { StateCopy } from './state_copy.ts';

const revision = 'c'.repeat(40);
/** A real child process can be slow on a busy machine. */
const WAIT = { timeout: 60_000, interval: 10 };
vi.setConfig({ testTimeout: 120_000 });
const folders: string[] = [];
const databases: Pick<Database, 'close'>[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function server_folder() {
  const root = mkdtempSync(join(tmpdir(), 'panels-move-'));
  folders.push(root);
  const database_path = join(root, 'planner.db');
  await onlineBackup(fixture_path(fixture()), database_path);
  const database = createDatabase(database_path);
  databases.push(database);
  const location = initialize_server_location(database);
  const target = database.write((tx) => {
    const grant = register_machine(tx, 'Target', 'linux');
    seed_machine_lease(tx, grant.machine_id);
    tx.run(
      "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.application_revision',?) WHERE machine_id=?",
      [revision, grant.machine_id],
    );
    return grant;
  });
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: database_path,
  });
  config.app_sha = revision;
  for (const [path, text] of [
    ['files/tickets/t_1/artifacts/plan.md', 'plan'],
    ['skills/example/SKILL.md', 'skill'],
    ['connection-secrets/key', 'key'],
  ]) {
    mkdirSync(dirname(join(root, path!)), { recursive: true });
    writeFileSync(join(root, path!), text!);
  }
  // The connector still has this open during the move.
  mkdirSync(join(root, 'connections'));
  const logins = new BetterSqlite3(join(root, 'connections/connect.sqlite'));
  logins.pragma('journal_mode = WAL');
  logins.exec("CREATE TABLE logins (sealed TEXT); INSERT INTO logins VALUES ('sealed')");
  databases.push({ close: () => void logins.close() });
  const admission = new WriteAdmission(join(root, 'update-barrier.json'));
  return {
    root,
    database_path,
    database,
    location,
    target,
    config,
    admission,
  };
}
type Folder = Awaited<ReturnType<typeof server_folder>>;

function coordinator(
  folder: Folder,
  probe: (origin: string) => Promise<unknown>,
  held_answers: () => boolean = () => true,
  options: {
    copy_state?: StateCopy;
    now?: () => number;
    secrets?: () => Promise<Record<string, Buffer>>;
    emit_change?: () => void;
    rest_connections?: () => Promise<void>;
  } = {},
) {
  const archive = join(folder.root, 'package.tar.gz');
  writeFileSync(archive, 'package');
  const packages = {
    get: async () => ({
      platform: 'linux',
      revision,
      archive_sha256: 'a'.repeat(64),
      archive_size: 7,
    }),
    archive_path: () => archive,
  } as unknown as ServerPackageCache;
  const move: ServerMoveCoordinator = new ServerMoveCoordinator({
    database: folder.database,
    data_directory: folder.root,
    database_path: folder.database_path,
    state_paths: () => ({
      server_root: folder.root,
      database_path: folder.database_path,
    }),
    revision,
    trusted_ingress: null,
    canonical_origin: 'https://old.example',
    settings: {
      settings: { apns_key_id: 'KEY1' },
      local_settings: ['package_list_url'],
    },
    secrets: options.secrets ?? (async () => ({})),
    write_admission: folder.admission,
    rest_connections: options.rest_connections ?? (async () => {}),
    update_running: () => false,
    packages,
    copy_state: options.copy_state ?? state_copy_in_child(new OneShotChildren()),
    now: options.now,
    probe: async (origin, path) =>
      path !== SERVER_MOVE_HELD_IDENTITY_PATH
        ? probe(origin)
        : held_answers()
          ? { move_id: move.view()?.move_id }
          : null,
    emit_change: options.emit_change ?? (() => {}),
  });
  return move;
}
/** A lease write that the pause admits, with a count that the copy can show. */
function check_in(folder: Folder, count: number) {
  folder.database.write((tx) =>
    tx.run(
      "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.check_in',?) WHERE machine_id=?",
      [count, folder.target.machine_id],
    ),
  );
}
function last_check_in(folder: Folder, database: Database): number {
  return database.read(
    (sql) =>
      sql.get<{ count: number }>(
        "SELECT json_extract(identity_json,'$.check_in') AS count FROM machine_presence WHERE machine_id=?",
        [folder.target.machine_id],
      )!.count,
  );
}
async function until(check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true), WAIT);
}

test('the pause holds the server and lists the database copy with every earlier write while machines check in; the commit and the switch make it the responder', async () => {
  const folder = await server_folder();
  let answer: unknown = { ...folder.location, server_url: 'https://new.example' };
  let held_answers = true;
  // The Apple key of an old service can be anywhere on its machine.
  const apple_key = join(folder.root, '../', `${basename(folder.root)}.p8`);
  folders.push(apple_key);
  const states: (string | undefined)[] = [];
  let rested_before_copy = false;
  let saves_in_rest = 0;
  let sealed_over_work = true;
  const move: ServerMoveCoordinator = coordinator(
    folder,
    async () => answer,
    () => held_answers,
    {
      secrets: () =>
        secrets_to_move(
          {
            db_path: folder.database_path,
            apns: { key_path: apple_key, key_id: 'KEY1', team_id: 'T', bundle_ids: ['b'] },
          },
          null,
        ),
      emit_change: () => states.push(folder.database.read(read_server_location)?.state),
      rest_connections: async () => {
        const { move_id } = move.view()!;
        rested_before_copy ||= !existsSync(join(folder.root, SERVER_MOVE_DIRECTORY, move_id));
        // The first rest: another save comes in, so the pause must look again before it seals.
        if (saves_in_rest++ === 0) {
          const late = folder.admission.lease('save');
          setTimeout(() => {
            sealed_over_work = folder.admission.sealed;
            late.release();
          }, 50);
        }
      },
    },
  );
  expect(() =>
    move.start(folder.target.machine_id, { server_url: 'https://old.example', port: 8767 }),
  ).toThrow(/address of this server/);
  // The home of an agent goes to this server now. The copy of the database would miss it.
  const start = () =>
    move.start(folder.target.machine_id, { server_url: 'https://new.example', port: 8767 });
  move.homes_collected = () => ['chief'];
  expect(start).toThrow(/^These agents move now: ".+" on .+\./);
  move.homes_collected = () => [];
  expect(move.is_running()).toBe(false);
  const view = move.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  expect(() =>
    move.start(folder.target.machine_id, { server_url: 'https://new.example', port: 8767 }),
  ).toThrow(/Another server move/);
  expect(move.is_running()).toBe(true);
  await until(() => move.view()?.phase === 'copying');
  expect(move.notice(folder.target.machine_id)).toEqual({ move_id: view.move_id });
  expect(move.notice(HOME_MACHINE_ID)).toBeNull();
  await expect(move.files(HOME_MACHINE_ID, view.move_id)).rejects.toThrow(/No active server move/);
  // A secret that cannot be read is found while the server still works.
  await expect(move.files(folder.target.machine_id, view.move_id)).rejects.toThrow(/could not be/);
  writeFileSync(apple_key, 'apple key');
  expect(move.instruction(folder.target.machine_id)).toMatchObject({
    settings: { apns_key_id: 'KEY1' },
    local_settings: ['package_list_url'],
  });
  const running = await move.files(folder.target.machine_id, view.move_id);
  expect(running.complete).toBe(false);
  expect(Object.keys(running.manifest)).toEqual([
    'connection-secrets/key',
    'files/tickets/t_1/artifacts/plan.md',
    'skills/example/SKILL.md',
  ]);
  expect(() => move.file(folder.target.machine_id, view.move_id, 'planner.db')).toThrow(
    /not listed/,
  );

  symlinkSync('plan.md', join(folder.root, 'files/tickets/t_1/artifacts/link.md'));
  // Check-ins go on in the pause. The copy holds every write from before it.
  const before_pause = 50;
  let count = 0,
    during_copy = 0,
    paused = false;
  while (count < before_pause) check_in(folder, ++count);
  // Risk: a sign-in used its code before the pause, and cannot save its account and its card.
  const { admission } = folder;
  const sign_in = Promise.withResolvers<void>();
  const card_saves: boolean[] = [];
  const save_card = () => admission.lease('save', (admitted) => card_saves.push(admitted));
  const signed_in = admission.lease('save', async () => {
    await sign_in.promise;
    save_card();
  });
  const pausing = move.pause(folder.target.machine_id, view.move_id).finally(() => {
    paused = true;
  });
  expect(admission.admits('write')).toBe(false);
  sign_in.resolve();
  await signed_in;
  expect(card_saves).toEqual([true]);
  while (!paused) {
    check_in(folder, ++count);
    if (existsSync(join(folder.root, SERVER_MOVE_DIRECTORY, view.move_id, 'planner.db')))
      during_copy++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  const files = await pausing;
  expect(sealed_over_work).toBe(false);
  expect(files.left_out).toEqual({ count: 1, names: ['files/tickets/t_1/artifacts/link.md'] });
  expect(during_copy).toBeGreaterThan(0);
  expect(last_check_in(folder, folder.database)).toBe(count);
  expect(await move.pause(folder.target.machine_id, view.move_id)).toBe(files);
  expect(folder.admission.sealed && folder.admission.reason === 'move').toBe(true);
  expect(move.holds_work()).toBe(true);
  expect(move.update_refusal()).toMatch(/server move is running/);
  expect(files.complete).toBe(true);
  expect(Object.keys(files.manifest).sort()).toEqual([
    'connection-secrets/key',
    'connections/connect.sqlite',
    'files/tickets/t_1/artifacts/plan.md',
    'planner.db',
    'secrets/apns-key.p8',
    'skills/example/SKILL.md',
  ]);
  for (const [path, text] of [
    ['connection-secrets/key', 'key'],
    ['secrets/apns-key.p8', 'apple key'],
  ] as const) {
    const secret = move.file(folder.target.machine_id, view.move_id, path);
    expect(readFileSync(secret.path, 'utf8')).toBe(text);
    expect(await sha256_file(secret.path)).toBe(files.manifest[path]);
    expect(statSync(secret.path).mode & 0o077).toBe(0);
  }
  expect(readFileSync(join(folder.root, SERVER_MOVE_ATTEMPT_FILE), 'utf8')).not.toContain('secret');
  const database_file = move.file(folder.target.machine_id, view.move_id, 'planner.db');
  expect(database_file.path).not.toBe(folder.database_path);
  expect(await sha256_file(database_file.path)).toBe(files.manifest['planner.db']);
  verifyDatabaseIntegrity(database_file.path);
  const logins_file = move.file(
    folder.target.machine_id,
    view.move_id,
    'connections/connect.sqlite',
  );
  expect(await sha256_file(logins_file.path)).toBe(files.manifest['connections/connect.sqlite']);
  const copied_logins = new BetterSqlite3(logins_file.path, { readonly: true });
  expect(copied_logins.prepare('SELECT sealed FROM logins').pluck().get()).toBe('sealed');
  copied_logins.close();
  const copied = createDatabase(database_file.path);
  expect(last_check_in(folder, copied)).toBeGreaterThanOrEqual(before_pause);
  copied.close();

  held_answers = false;
  expect(await move.report(folder.target.machine_id, view.move_id, { state: 'checked' })).toEqual({
    commit: false,
  });
  expect(move.view()).toMatchObject({
    phase: 'failed',
    failure: expect.stringMatching(/does not reach the held new server/),
  });
  expect(!folder.admission.writes_admitted).toBe(false);
  expect(existsSync(dirname(database_file.path))).toBe(false);

  held_answers = true;
  const second = move.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  await until(() => move.view()?.phase === 'copying');
  await move.pause(folder.target.machine_id, second.move_id);
  expect(await move.report(folder.target.machine_id, second.move_id, { state: 'checked' })).toEqual(
    {
      commit: true,
    },
  );
  expect(JSON.parse(readFileSync(join(folder.root, SERVER_MOVE_ATTEMPT_FILE), 'utf8')).phase).toBe(
    'committing',
  );
  expect(startup_move_hold(folder.root)).toBe(second.move_id);
  expect(
    await move.report(folder.target.machine_id, second.move_id, {
      state: 'failed',
      reason: 'late',
    }),
  ).toEqual({
    commit: true,
  });
  // The watchdog of the old server reads this record later, when the checker no longer runs.
  const alarms = () => due_alarms(read_database(folder.database_path), now_ms() + 3_600_000);
  expect(alarms().map(({ alarm_key }) => alarm_key)).toEqual([
    expect.stringMatching(/^checker_heartbeat_stale/),
  ]);
  await move.switched(folder.target.machine_id, second.move_id);
  // This signal ends the live connections, so the new state must be readable by then.
  expect(states.at(-1)).toBe('moved');
  expect(alarms()).toEqual([]);
  expect(folder.database.read(read_server_location)).toEqual({
    ...folder.location,
    state: 'moved',
    server_url: 'https://new.example',
  });
  expect(move.view()?.phase).toBe('moved');
  expect(folder.admission.writes_closed && move.holds_work()).toBe(true);
  await move.stop();
  expect(existsSync(join(folder.root, SERVER_MOVE_DIRECTORY, second.move_id))).toBe(false);
  // Risk: a login that changes after its copy is lost, or the old computer keeps the logins.
  expect(rested_before_copy).toBe(true);
  expect(existsSync(join(folder.root, 'connections'))).toBe(false);
  expect(existsSync(join(folder.root, 'connection-secrets'))).toBe(false);
});

test('a restart fails a paused run and lifts nothing; a committing run stays held and follows the new address', async () => {
  const folder = await server_folder();
  let answer: unknown = { ...folder.location, server_url: 'https://new.example' };
  const first = coordinator(folder, async () => answer);
  const view = first.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  await until(() => first.view()?.phase === 'copying');
  await first.pause(folder.target.machine_id, view.move_id);
  await first.stop();

  const restarted_admission = new WriteAdmission(join(folder.root, 'update-barrier.json'));
  expect(startup_move_hold(folder.root)).toBeNull();
  const after_pause = coordinator(
    { ...folder, admission: restarted_admission },
    async () => answer,
  );
  after_pause.recover();
  expect(after_pause.view()).toMatchObject({
    phase: 'failed',
    failure: expect.stringMatching(/restarted/),
  });
  expect(after_pause.holds_work() || restarted_admission.writes_closed).toBe(false);

  const second = after_pause.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  await until(() => after_pause.view()?.phase === 'copying');
  await after_pause.pause(folder.target.machine_id, second.move_id);
  await after_pause.report(folder.target.machine_id, second.move_id, { state: 'checked' });
  await after_pause.stop();

  const held_admission = new WriteAdmission(join(folder.root, 'update-barrier.json'));
  held_admission.close('move', 'sealed', startup_move_hold(folder.root)!);
  answer = {
    ...folder.location,
    server_url: 'https://new.example',
    move_number: folder.location.move_number + 1,
  };
  const committing = coordinator({ ...folder, admission: held_admission }, async () => answer);
  committing.recover();
  expect(committing.view()?.phase).toBe('committing');
  await until(() => committing.view()?.phase === 'moved');
  expect(folder.database.read(read_server_location)?.state).toBe('moved');
  expect(held_admission.writes_closed).toBe(true);
  await committing.stop();
});

/** The machine routes of one server, with its two roles. */
async function machine_routes(folder: Folder, move: ServerMoveCoordinator, held: HeldServerMove) {
  const app = Fastify();
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) reply.code(error.statusCode).send({ detail: error.detail });
    else if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  await app.register(
    create_server_move_executor_routes(
      { config: folder.config, database: folder.database, data_directory: folder.root },
      move,
      held,
    ),
  );
  return app;
}

/** A move that is ready to pause, with its copy process and clock. */
async function copying_move(
  folder: Folder,
  options: Parameters<typeof coordinator>[3] = {},
  answer: unknown = null,
) {
  const move = coordinator(folder, async () => answer, undefined, options);
  const { move_id } = move.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  await until(() => move.view()?.phase === 'copying');
  return { move, move_id, copy_folder: join(folder.root, SERVER_MOVE_DIRECTORY, move_id) };
}

/**
 * The one file takes longer than the limit, and its bytes keep the run alive. When they stop, the
 * run ends, and a machine that wakes later gets nothing more. The other limits are in the test.
 */
async function silent_target_ends_the_move(folder: Folder) {
  const { machine_id, credential } = folder.target;
  writeFileSync(join(folder.root, 'skills/example/large.bin'), Buffer.alloc(24 * 1024 * 1024));
  let late_ms = 0;
  const { move, move_id } = await copying_move(folder, { now: () => now_ms() + late_ms });
  const held = new HeldServerMove({
    database: folder.database,
    port: 8767,
    data_directory: folder.root,
    write_admission: folder.admission,
  });
  const app = await machine_routes(folder, move, held);
  await app.ready();
  const socket_path = join(folder.root, 'executor-link/server.sock');
  const link = await open_executor_link(app.server, socket_path);
  const get = (path: string) =>
    new Promise<IncomingMessage>((resolve, reject) =>
      http_request(
        {
          socketPath: socket_path,
          path: `/api/executor/server-move${path}`,
          headers: {
            'x-regular-staff-executor-id': machine_id,
            'x-regular-staff-executor-credential': credential,
          },
        },
        resolve,
      )
        .on('error', reject)
        .end(),
    );
  try {
    (await get(`/${move_id}/files`)).resume();
    await until(() => move.holds_work() === false);
    const file = await get(`/${move_id}/file?path=skills%2Fexample%2Flarge.bin`);
    expect(file.statusCode).toBe(200);
    const cut = new Promise((done) => file.once('error', done));
    let taken = 0;
    file.on('readable', () => {});
    const take = async (bytes: number) => {
      for (const enough = taken + bytes; taken < enough;) {
        const chunk: Buffer | null = file.read();
        if (chunk === null) await new Promise((done) => setTimeout(done, 5));
        else taken += chunk.length;
      }
    };
    /** The home is awake and checks its limits, in the largest steps that one check counts. */
    const awake = (minutes: number) => {
      for (let step = 0; step < (minutes * 60) / SERVER_MOVE_AWAKE_STEP_SECONDS; step++) {
        late_ms += SERVER_MOVE_AWAKE_STEP_SECONDS * 1000;
        move.check_limits();
      }
    };
    for (let part = 0; part < 2; part++) {
      awake(14);
      await take(4 * 1024 * 1024);
      // The bytes leave this server a moment after the machine makes room for them.
      await until(
        () => (move.check_limits(), (move as unknown as { silent_ms: number }).silent_ms === 0),
      );
      expect(move.view()?.phase).toBe('copying');
    }
    // A home that sleeps many times counts none of its sleep, and a clock set back gives no time.
    for (let sleep = 0; sleep < 20; sleep++) {
      late_ms += 20 * 60_000;
      move.check_limits();
    }
    expect(move.view()?.phase).toBe('copying');
    awake(6);
    late_ms -= 24 * 3600_000;
    move.check_limits();
    expect(move.view()?.phase).toBe('copying');
    awake(6);
    await until(() => move.view()?.phase === 'failed');
    expect(move.view()?.failure).toMatch(/did not answer for 15 minutes/);
    expect(move.update_refusal()).toBeNull();

    // The machine wakes. Its download is cut, each old request is refused, and it learns why.
    file.removeAllListeners('readable');
    file.resume();
    expect(await cut).toMatchObject({ code: 'ECONNRESET' });
    for (const path of ['package', 'files', 'file?path=skills%2Fexample%2FSKILL.md'])
      expect((await get(`/${move_id}/${path}`)).statusCode).toBe(404);
    expect(() => move.pause(machine_id, move_id)).toThrow(/No active server move/);
    await expect(move.report(machine_id, move_id, { state: 'checked' })).rejects.toThrow(
      /No active server move/,
    );
    expect(move.instruction(machine_id).phase).toBe('failed');
    expect(move.notice(machine_id)).toBeNull();
    expect(folder.admission.writes_admitted).toBe(true);
  } finally {
    await move.stop();
    link?.close();
    await app.close();
    rmSync(join(folder.root, 'skills/example/large.bin'));
  }
}

test('a slow download keeps the move and a silent machine ends it; a slow copy ends at the limit, and writes open again with no late step; a copy that crashes or cannot start, and a record that cannot be saved, end the same way', async () => {
  const folder = await server_folder();
  await silent_target_ends_the_move(folder);
  // Like the native copy, this one never yields its thread. It would also make its folder again.
  const entry = join(folder.root, 'endless_copy.mjs');
  const pid_file = join(folder.root, 'copy.pid');
  writeFileSync(
    entry,
    `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const { copy } = JSON.parse(process.argv[2]);
const wait = new Int32Array(new SharedArrayBuffer(4));
appendFileSync(copy, 'part');
writeFileSync(${JSON.stringify(pid_file)}, String(process.pid));
for (;;) {
  mkdirSync(dirname(copy), { recursive: true });
  appendFileSync(copy, 'part');
  Atomics.wait(wait, 0, 0, 1);
}
`,
  );
  let late_ms = 0;
  const { move, move_id, copy_folder } = await copying_move(folder, {
    copy_state: state_copy_in_child(new OneShotChildren(), entry),
    now: () => now_ms() + late_ms,
  });
  const pausing = move.pause(folder.target.machine_id, move_id);
  const refused = expect(pausing).rejects.toThrow(/did not complete/);
  await vi.waitFor(() => expect(readFileSync(pid_file, 'utf8')).toMatch(/^\d+$/), WAIT);
  expect(existsSync(join(copy_folder, 'planner.db'))).toBe(true);
  expect(folder.admission.sealed).toBe(true);

  late_ms = SERVER_MOVE_PAUSE_LIMIT_SECONDS * 1000;
  await until(() => folder.admission.writes_admitted);
  expect(move.view()).toMatchObject({
    move_id,
    phase: 'failed',
    failure: expect.stringMatching(/older than 300 seconds/),
  });
  // The next move starts at once, while the first one still ends its copy.
  const next = move.start(folder.target.machine_id, {
    server_url: 'https://new.example',
    port: 8767,
  });
  await refused;
  expect(() => process.kill(Number(readFileSync(pid_file, 'utf8')), 0)).toThrow(/ESRCH/);
  await until(() => move.view()?.phase === 'copying');
  expect(move.view()).toMatchObject({ move_id: next.move_id, failure: null });
  expect(folder.admission.writes_admitted && !move.holds_work()).toBe(true);
  expect(existsSync(copy_folder)).toBe(false);
  await move.report(folder.target.machine_id, next.move_id, { state: 'failed', reason: 'done' });
  await move.stop();

  // A copy process that crashes or cannot start ends its move the same way.
  const crash = join(folder.root, 'crash.mjs');
  writeFileSync(
    crash,
    `import { writeFileSync } from 'node:fs';
writeFileSync(JSON.parse(process.argv[2]).copy, 'part');
process.kill(process.pid, 'SIGKILL');
`,
  );
  const children = new OneShotChildren();
  let reads = 0;
  const lost_secret = async () => {
    if (++reads > 1) throw new Error('the secret is gone');
    return {};
  };
  const no_program = {
    spawn: (_command: string, args: readonly string[], options: SpawnOptions) =>
      children.spawn(join(folder.root, 'no-program'), args, options),
  } as unknown as OwnedOneShotChildren;
  for (const [copy_state, failure] of [
    [state_copy_in_child(children, crash), /without an answer \(SIGKILL\)/],
    [state_copy_in_child(children, join(folder.root, 'no-entry.mjs')), /without an answer \(1\)/],
    [state_copy_in_child(no_program), /without an answer/],
    [undefined, /the secret is gone/],
  ] as const) {
    const failed = await copying_move(
      folder,
      copy_state ? { copy_state } : { secrets: lost_secret },
    );
    if (!copy_state) await failed.move.files(folder.target.machine_id, failed.move_id);
    await expect(failed.move.pause(folder.target.machine_id, failed.move_id)).rejects.toThrow(
      failure,
    );
    expect(failed.move.view()).toMatchObject({
      phase: 'failed',
      failure: expect.stringMatching(failure),
    });
    expect(folder.admission.writes_admitted && !failed.move.holds_work()).toBe(true);
    expect(existsSync(failed.copy_folder)).toBe(false);
    await failed.move.stop();
  }

  // A full disk refuses every record: at the start of the pause, and from the commit to the limit.
  const saved_phase = () =>
    JSON.parse(readFileSync(join(folder.root, SERVER_MOVE_ATTEMPT_FILE), 'utf8')).phase;
  for (const moment of ['copying', 'paused']) {
    late_ms = 0;
    const full = await copying_move(
      folder,
      { now: () => now_ms() + late_ms },
      { ...folder.location, server_url: 'https://new.example' },
    );
    const target = folder.target.machine_id;
    const checked = () => full.move.report(target, full.move_id, { state: 'checked' });
    if (moment === 'paused') await full.move.pause(target, full.move_id);
    const disk = vi.spyOn(ServerMoveAttemptStore.prototype, 'write').mockImplementation(() => {
      throw new Error('ENOSPC: no space left on device');
    });
    try {
      if (moment === 'copying')
        await expect(full.move.pause(target, full.move_id)).rejects.toThrow(/ENOSPC/);
      else {
        // No commit without its record. The pause then still ends at the limit.
        await expect(checked()).rejects.toThrow(/ENOSPC/);
        expect(full.move.view()?.phase).toBe('paused');
        expect(folder.admission.sealed).toBe(true);
        late_ms = SERVER_MOVE_PAUSE_LIMIT_SECONDS * 1000;
        await until(() => folder.admission.writes_admitted);
      }
      expect(full.move.view()?.phase).toBe('failed');
      expect(folder.admission.writes_admitted && !full.move.holds_work()).toBe(true);
      await expect(checked()).rejects.toThrow(/No active server move/);
      await full.move.stop();
      expect(existsSync(full.copy_folder)).toBe(false);

      // The old record is still on the full disk. A restart fails that run without an exit.
      expect(saved_phase()).toBe(moment);
      const restarted = coordinator(folder, async () => null);
      restarted.recover();
      expect(restarted.view()?.phase).toBe('failed');
      expect(folder.admission.writes_admitted && !restarted.holds_work()).toBe(true);
      await restarted.stop();
    } finally {
      disk.mockRestore();
    }
    // With room on the disk again, the next restart also saves the failure.
    const recovered = coordinator(folder, async () => null);
    recovered.recover();
    expect(saved_phase()).toBe('failed');
    await recovered.stop();
  }
});

function local_request(
  socket_path: string | null,
  port: number,
  path: string,
  credential: { machine_id: string; credential: string },
  body: unknown = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const request = http_request(
      {
        ...(socket_path === null ? { host: '127.0.0.1', port } : { socketPath: socket_path }),
        method: 'POST',
        path,
        headers: {
          'content-type': 'application/json',
          'x-regular-staff-executor-id': credential.machine_id,
          'x-regular-staff-executor-credential': credential.credential,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode!,
            body: JSON.parse(Buffer.concat(chunks).toString() || '{}'),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

test('a held server answers only its target on the local link, and its commit takes the next number in one write, on the way there and back', async () => {
  const folder = await server_folder();
  const first = folder.database.write((tx) => {
    seed_machine_lease(tx, HOME_MACHINE_ID);
    tx.run(
      "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.application_revision',?) WHERE machine_id=?",
      [revision, HOME_MACHINE_ID],
    );
    return issue_home_machine_credential(tx, 'linux');
  });
  const stays = create(folder.database, { title: 'Stays on the first machine' });
  const joined = create(folder.database, {
    title: 'Runs on the other machine',
    machine_id: folder.target.machine_id,
  });
  /** One pass of the correction that each server runs beside its work. */
  const correct_labels = async (admission: WriteAdmission, corrected: () => void) => {
    const stop = start_home_labels(folder.database, admission);
    try {
      await vi.waitFor(corrected, WAIT);
    } finally {
      stop();
    }
  };
  const labels = () =>
    folder.database.read((sql) =>
      [stays, joined].map(({ id }) => {
        const ticket = read_ticket(sql, id);
        return [ticket.machine_id, ticket.locale];
      }),
    );
  expect(labels()).toEqual([
    [HOME_MACHINE_ID, 'vps'],
    [folder.target.machine_id, 'external'],
  ]);
  const other = folder.database.write((tx) => register_machine(tx, 'Other', 'darwin'));
  const marker: ServerMoveHeldMarker = {
    move_id: 'move-1',
    target_machine_id: folder.target.machine_id,
    server_url: 'https://new.example',
    server_id: folder.location.server_id,
    move_number: folder.location.move_number,
  };
  writeFileSync(join(folder.root, SERVER_MOVE_HELD_FILE), JSON.stringify(marker));
  folder.admission.close('move', 'sealed', startup_move_hold(folder.root)!);
  const held = new HeldServerMove({
    database: folder.database,
    port: 8767,
    data_directory: folder.root,
    write_admission: folder.admission,
  });
  held.recover();
  expect(folder.admission.writes_closed).toBe(true);
  // Its checker does not run yet, and the copied heartbeat gets old. That is no fault.
  folder.database.write((tx) => record_checker_heartbeat(tx, 1));
  expect(due_alarms(read_database(folder.database_path), now_ms())).toEqual([]);
  const app = await machine_routes(
    folder,
    coordinator(folder, async () => null),
    held,
  );
  await app.listen({ host: '127.0.0.1', port: 0 });
  const port = (app.server.address() as { port: number }).port;
  const socket_path = join(folder.root, 'executor-link/server.sock');
  const link = await open_executor_link(app.server, socket_path);
  try {
    const probe = '/api/executor/server-move/held/probe';
    expect((await local_request(null, port, probe, folder.target)).status).toBe(403);
    expect((await local_request(socket_path, port, probe, other)).status).toBe(403);
    const job = await local_request(socket_path, port, probe, folder.target);
    expect(job.status).toBe(200);
    const answer_path = `${probe}/${String(job.body.job_id)}`;
    expect(
      (await local_request(socket_path, port, answer_path, folder.target, { nonce: 'x' })).status,
    ).toBe(409);
    expect(
      (
        await local_request(socket_path, port, answer_path, folder.target, {
          nonce: job.body.nonce,
        })
      ).body,
    ).toEqual({ answered: true });
    const commit = '/api/executor/server-move/held/commit';
    // One Ticket refuses each change. It cannot stop the switch.
    folder.database.write((tx) =>
      tx.run(
        `CREATE TRIGGER refuses BEFORE UPDATE ON tickets WHEN NEW.id='${stays.id}' BEGIN SELECT RAISE(ABORT,'refused'); END`,
      ),
    );
    expect(
      (await local_request(socket_path, port, commit, folder.target, { move_id: 'other' })).status,
    ).toBe(409);
    const reply = await local_request(socket_path, port, commit, folder.target, {
      move_id: 'move-1',
      old_command: '/home/a/.local/bin/panels',
      left_out: { count: 21, names: ['files/chief/AGENTS.md'] },
      local_settings: ['package_list_url'],
    });
    // The copied heartbeat is the old checker's. The watchdog must wait for the new one.
    expect(due_alarms(read_database(folder.database_path), now_ms())).toEqual([]);
    expect(due_alarms(read_database(folder.database_path), now_ms() + 3_600_000)).toHaveLength(1);
    expect(held.result()).toMatchObject({
      phase: 'moved',
      target_machine_id: folder.target.machine_id,
      note: 'The command /home/a/.local/bin/panels on this machine still opens the old server. 21 links or special files were not copied to the new server. They stay on the old machine: "files/chief/AGENTS.md" and 20 more. These settings name a service on the old machine, so the new server does not have them: package_list_url.',
    });
    expect(reply.body).toEqual({
      server_id: folder.location.server_id,
      move_number: folder.location.move_number + 1,
    });
    expect(folder.database.read(read_server_location)).toEqual({
      ...folder.location,
      move_number: folder.location.move_number + 1,
      server_url: 'https://new.example',
    });
    expect(
      folder.database.read((sql) => sql.all('SELECT machine_id FROM machines WHERE is_home=1')),
    ).toEqual([{ machine_id: folder.target.machine_id }]);
    // Each Ticket stays on its machine. Only the label "on the home" changes, also for the other
    // Tickets when one is refused. The next pass corrects that one.
    const expected_failure = vi.spyOn(console, 'error').mockImplementation(() => {});
    await correct_labels(folder.admission, () => {
      expect(expected_failure).toHaveBeenCalledTimes(1);
      expect(labels()).toEqual([
        [HOME_MACHINE_ID, 'vps'],
        [folder.target.machine_id, 'vps'],
      ]);
    });
    expected_failure.mockRestore();
    folder.database.write((tx) => tx.run('DROP TRIGGER refuses'));
    await correct_labels(folder.admission, () =>
      expect(labels()).toEqual([
        [HOME_MACHINE_ID, 'external'],
        [folder.target.machine_id, 'vps'],
      ]),
    );
    expect(existsSync(join(folder.root, SERVER_MOVE_HELD_FILE))).toBe(false);
    expect(!folder.admission.writes_admitted).toBe(false);
    expect((await local_request(socket_path, port, probe, folder.target)).status).toBe(404);
  } finally {
    link?.close();
    await app.close();
  }

  // A new Ticket that names no machine starts on the new home.
  const unnamed = create(folder.database, { title: 'Names no machine' });
  expect([unnamed.machine_id, unnamed.locale]).toEqual([folder.target.machine_id, 'vps']);

  // A commit that stopped before it removed its marker finishes at the next start.
  writeFileSync(join(folder.root, SERVER_MOVE_HELD_FILE), JSON.stringify(marker));
  const admission = new WriteAdmission(join(folder.root, 'update-barrier.json'));
  admission.close('move', 'sealed', startup_move_hold(folder.root)!);
  new HeldServerMove({
    database: folder.database,
    port: 8767,
    data_directory: folder.root,
    write_admission: admission,
  }).recover();
  expect(admission.writes_closed || existsSync(join(folder.root, SERVER_MOVE_HELD_FILE))).toBe(
    false,
  );

  // The way back: the home refuses itself, and the first machine is a target like any other.
  const back = coordinator({ ...folder, admission }, async () => null);
  const request = { server_url: 'https://old.example.test', port: 8767 };
  expect(() => back.start(folder.target.machine_id, request)).toThrow(/already runs on this/);
  const { move_id } = back.start(HOME_MACHINE_ID, request);
  const location = folder.database.read(read_server_location)!;
  writeFileSync(
    join(folder.root, SERVER_MOVE_HELD_FILE),
    JSON.stringify({
      move_id,
      target_machine_id: HOME_MACHINE_ID,
      server_url: request.server_url,
      server_id: location.server_id,
      move_number: location.move_number,
    } satisfies ServerMoveHeldMarker),
  );
  const returned = new HeldServerMove({
    database: folder.database,
    port: 8767,
    data_directory: folder.root,
    write_admission: admission,
  });
  expect(returned.commit(first.machine_id, { move_id }).move_number).toBe(location.move_number + 1);
  expect(returned.result()).toBeNull();
  await correct_labels(admission, () =>
    expect(labels()).toEqual([
      [HOME_MACHINE_ID, 'vps'],
      [folder.target.machine_id, 'external'],
    ]),
  );
  await back.stop();
});
