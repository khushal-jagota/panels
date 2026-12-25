/** A restore of an older backup must leave a home that its machines still accept. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { run } from '../cli/main.ts';
import { createDatabase, onlineBackup } from '../core/database/index.ts';
import type { Database } from '../core/database/contracts.ts';
import { open_executor_link } from '../core/http/executor_link.ts';
import { create_database_backup } from '../environments/backup/capture.ts';
import { restore_database_snapshot } from '../environments/backup/restore.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { CONNECTORS } from '../executor/machine/transport/http.ts';
import { HttpSessions, read_bounded } from '../executor/machine/transport/sessions.ts';
import type { MachineCredentialGrant } from '../machines/contracts.ts';
import { authenticate_executor, register_machine } from '../machines/executor_credentials.ts';
import { home_machine_id } from '../machines/home.ts';
import { SERVER_MOVE_HELD_FILE } from '../server_move/contracts.ts';
import { HeldServerMove } from '../server_move/held_service.ts';
import { startup_move_hold } from '../server_move/hold.ts';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { initialize_server_location, read_server_location } from './data.ts';
import { install_server_link } from './http.ts';
import { MachineServerLink } from './machine.ts';

vi.setConfig({ testTimeout: 120_000 });
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const REVISION = 'f'.repeat(40);

async function private_home() {
  const root = mkdtempSync(join(tmpdir(), 'rh-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'home');
  const path = join(folder, 'planner.db');
  mkdirSync(folder);
  await onlineBackup(fixture_path(fixture()), path);
  let database: Database = createDatabase(path);
  cleanups.push(() => database.close());
  const location = initialize_server_location(database);

  const key = join(root, 'key.pem');
  const certificate = join(root, 'cert.pem');
  execFileSync(
    'openssl',
    // prettier-ignore
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', certificate,
      '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'],
    { stdio: 'ignore' },
  );
  let awake: Database | undefined;
  const serve = async (app: FastifyInstance) => {
    const read = () => awake ?? database;
    install_server_link(app, () => read().read(read_server_location)!);
    app.post('/api/executor/lease', async (request) =>
      authenticate_executor(
        read(),
        String(request.headers['x-panels-executor-id']),
        String(request.headers['x-panels-executor-credential']),
      ),
    );
    await app.listen({ host: '127.0.0.1', port: 0 });
    cleanups.push(() => app.close());
    return (app.server.address() as AddressInfo).port;
  };
  const https = { key: readFileSync(key), cert: readFileSync(certificate) };
  // A joined machine uses HTTPS, and the machine of the home uses the local link.
  const origin = `https://127.0.0.1:${await serve(Fastify({ https }) as unknown as FastifyInstance)}`;
  const local = Fastify();
  await serve(local);
  const socket = join(root, 'l/server.sock');
  const link = await open_executor_link(local.server, socket);
  cleanups.push(() => link?.close());

  /** Each call is a new start of the machine code. It returns the machine that got the lease. */
  const lease = async (grant: MachineCredentialGrant, address: string) => {
    const saved = new MachineServerLink(join(root, 'machines', grant.machine_id), address);
    const sessions = new HttpSessions(address, CONNECTORS, {
      tls: { ca: readFileSync(certificate) },
      server_link: saved,
    });
    const ask = () =>
      sessions.request(
        {
          loop: 'lease',
          method: 'POST',
          path: '/api/executor/lease',
          body: Buffer.from('{}'),
          timeout: 5,
        },
        {
          'Content-Type': 'application/json',
          'X-Panels-Executor-ID': grant.machine_id,
          'X-Panels-Executor-Credential': grant.credential,
        },
        async (response) => (await read_bounded(response, 4096)).toString(),
      );
    try {
      // The first answer after a move only tells the machine the new number.
      return await ask().catch(ask);
    } finally {
      await sessions.close();
    }
  };
  return {
    root,
    folder,
    path,
    origin,
    socket,
    lease,
    server_id: location.server_id,
    get database() {
      return database;
    },
    /** An old copy of the home starts again at the address of the home. */
    wake(old: Database) {
      awake = old;
      cleanups.push(() => old.close());
    },
    join: (name: string) => database.write((tx) => register_machine(tx, name, 'linux')),
    backup: () => create_database_backup(path, join(folder, 'backups'), REVISION),
    location: () => database.read(read_server_location)!,
    home_machine: () => database.read(home_machine_id),
    move_to(target: MachineCredentialGrant) {
      const { server_id, move_number } = database.read(read_server_location)!;
      const marker = {
        move_id: 'move',
        target_machine_id: target.machine_id,
        server_url: origin,
        server_id,
        move_number,
      };
      writeFileSync(join(folder, SERVER_MOVE_HELD_FILE), JSON.stringify(marker));
      const write_admission = new WriteAdmission(join(folder, 'update-barrier.json'));
      write_admission.close('move', 'sealed', startup_move_hold(folder)!);
      new HeldServerMove({ database, port: 1, data_directory: folder, write_admission }).commit(
        target.machine_id,
        { move_id: 'move' },
      );
    },
    /** The command that a person runs, while the home is stopped. */
    async restore(snapshot: string, damage?: () => void) {
      database.close();
      damage?.();
      const result = await run(
        [
          'environment',
          'restore',
          '--snapshot',
          snapshot,
          '--destination-db',
          path,
          '--live-stopped',
        ],
        { HOME: root, PLAN_TEST_MODE: '1' },
      );
      database = createDatabase(path);
      return result;
    },
  };
}

test('after a restore, a joined machine and the machine of the home connect, and an old home is still refused', async () => {
  const home = await private_home();
  const joined = home.join('Joined');
  const before_new_machine = await home.backup();
  const first = home.join('First');
  const before_moves = await home.backup();
  const old_home = join(home.root, 'old-home.db');
  await onlineBackup(home.path, old_home);
  home.move_to(first);
  const between_moves = await home.backup();
  const second = home.join('Second');
  home.move_to(second);
  const place = home.location();
  expect(place).toMatchObject({ move_number: 2, server_url: home.origin, state: 'active' });

  const connects = async () => {
    expect(await home.lease(joined, home.origin)).toBe(joined.machine_id);
    expect(await home.lease(second, home.socket)).toBe(second.machine_id);
  };
  await connects();
  for (const snapshot of [between_moves, before_moves, before_new_machine]) {
    const work = home.database.write((tx) =>
      tx.run("UPDATE machines SET name='After the backup' WHERE machine_id=?", [joined.machine_id]),
    );
    expect(work.changes).toBe(1);
    expect(await home.restore(snapshot)).toMatchObject({ exit_code: 0, stderr: '' });
    expect(home.location()).toEqual(place);
    expect(home.home_machine()).toBe(second.machine_id);
    // The rest of the database is the backup.
    expect(
      home.database.read((sql) =>
        sql.get('SELECT name FROM machines WHERE machine_id=?', [joined.machine_id]),
      ),
    ).toEqual({ name: 'Joined' });
    await connects();
  }

  home.wake(createDatabase(old_home));
  await expect(home.lease(joined, home.origin)).rejects.toThrow('older move number');
  await expect(home.lease(second, home.socket)).rejects.toThrow('older move number');
});

test('a home that moved away stays moved, and a backup with a higher number repairs an active home', async () => {
  const home = await private_home();
  const target = home.join('Target');
  const before_move = await home.backup();
  home.move_to(target);
  const after_move = await home.backup();
  const set = (move_number: number, server_url: string | null, state: string) =>
    home.database.write((tx) =>
      tx.run('UPDATE server_link SET move_number=?,server_url=?,state=?', [
        move_number,
        server_url,
        state,
      ]),
    );
  for (const snapshot of [before_move, after_move]) {
    set(0, 'https://new.example', 'moved');
    expect(await home.restore(snapshot)).toMatchObject({ exit_code: 0, stderr: '' });
    expect(home.location()).toMatchObject({
      move_number: 0,
      server_url: 'https://new.example',
      state: 'moved',
    });
  }
  set(0, null, 'active');
  expect(await home.restore(after_move)).toMatchObject({ exit_code: 0, stderr: '' });
  expect(home.location()).toMatchObject({ move_number: 1, server_url: home.origin });
  expect(home.home_machine()).toBe(target.machine_id);
});

test('a restore without a readable place of the same home, and an update that goes back, give the exact backup', async () => {
  const home = await private_home();
  const target = home.join('Target');
  const snapshot = await home.backup();
  const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const image = digest(join(snapshot, 'database.sqlite'));
  home.move_to(target);

  const damaged = await home.restore(snapshot, () => writeFileSync(home.path, 'not a database'));
  expect(damaged.exit_code).toBe(0);
  expect(damaged.stderr).toContain('Machines and apps can refuse this home.');
  expect(damaged.stderr).toContain('A backup from after the last move');
  expect(home.location()).toMatchObject({ move_number: 0, state: 'active' });

  home.database.write((tx) =>
    tx.run("UPDATE server_link SET server_id='another home',move_number=5"),
  );
  expect(await home.restore(snapshot)).toMatchObject({ exit_code: 0, stderr: '' });
  expect(home.location()).toMatchObject({ server_id: home.server_id, move_number: 0 });

  const empty = join(home.root, 'empty/planner.db');
  const restored = await run(
    ['environment', 'restore', '--snapshot', snapshot, '--destination-db', empty, '--live-stopped'],
    { HOME: home.root, PLAN_TEST_MODE: '1' },
  );
  expect(restored).toMatchObject({ exit_code: 0, stderr: '' });
  expect(digest(empty)).toBe(image);

  home.move_to(target);
  home.database.close();
  await restore_database_snapshot(snapshot, home.path, { live_stopped: true });
  expect(digest(home.path)).toBe(image);
  expect(readdirSync(home.folder).filter((name) => name.includes('.restore-'))).toEqual([]);
});
