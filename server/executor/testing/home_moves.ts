/** The whole home of a Manager and of The Boss goes to another machine and comes back. */
import { supervisor_agent_key, supervisor_with_id } from '../../managers/supervisors.ts';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { chmod, lutimes, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import type { Database } from '../../core/database/contracts.ts';

import { seed_the_boss, seed_shared_skills } from '../../worker_types/shipped.ts';
import { read_work, write_work_destination } from '../../work_moves/data.ts';
import { awaited_home_request, homes_that_move } from '../../work_moves/homes_data.ts';
import { ExecutorPaths, HOME_ARRIVING_FOLDER } from '../machine/configuration.ts';
import type { FilesService } from '../machine/files.ts';
import { OutboxStore } from '../machine/storage/outbox.ts';
import { MachineArtifactSync } from '../machine/transport/artifact_sync.ts';
import { MachineFileTransport } from '../machine/transport/files.ts';
import { HomeDepartures } from '../machine/transport/home_departure.ts';
import type { MachineHttpClient } from '../machine/transport/http.ts';
import { MovingHomes } from '../moving_homes.ts';
import { unsafe_homes } from './home_arrivals.ts';
import type { HomeExecutorRegistry } from '../registry.ts';
import type { WorkMoveSourceRequest, WorkMoveSourceResult } from '../wire.generated.ts';

const OLD_DATE = 1_700_000_000.123;
const stop_options = () => ({ deadline: performance.now() / 1000 + 5 });
const arrival_files = ['.arrival-notice', '.arrived-move', 'earlier-files'];
/** Each path with its kind, rights, date and content. */
function tree(root: string): Record<string, unknown[]> {
  const found: Record<string, unknown[]> = {};
  const visit = (folder: string) => {
    for (const name of readdirSync(join(root, folder)).sort()) {
      const path = folder ? `${folder}/${name}` : name;
      if (!folder && arrival_files.includes(name)) continue;
      const info = lstatSync(join(root, path));
      if (info.isSocket()) continue;
      const facts = [info.mode & 0o777, Math.round(info.mtimeMs)];
      if (info.isSymbolicLink()) found[path] = ['link', readlinkSync(join(root, path)), facts[1]];
      else if (info.isDirectory()) {
        found[path] = ['folder', ...facts];
        visit(path);
      } else found[path] = ['file', ...facts, readFileSync(join(root, path), 'utf8')];
    }
  };
  visit('');
  return found;
}
/**
 * A move keeps a date to about a microsecond, so a real date near a half millisecond can round to
 * another millisecond. Call this before the move reads the home for its list.
 */
async function fix_dates(root: string): Promise<void> {
  for (const path of Object.keys(tree(root)))
    if (lstatSync(join(root, path)).mtimeMs !== OLD_DATE * 1000)
      await lutimes(join(root, path), OLD_DATE, OLD_DATE);
}
interface Options {
  root: string;
  database: Database;
  registry: HomeExecutorRegistry;
  files: FilesService;
  read: (path: string) => Promise<{ statusCode: number; body: string }>;
  machines: { machine_id: string; client: MachineHttpClient }[];
}
export async function check_home_moves(options: Options): Promise<void> {
  const { root, database, registry, files, read } = options;
  const sent: string[] = [];
  const questions: string[] = [];
  let before_send = async () => {};
  let fail_download: string | null = null;
  const make_machine = async (name: string, { machine_id, client }: Options['machines'][0]) => {
    const paths = new ExecutorPaths(join(root, name));
    const store = await OutboxStore.open(
      join(root, name, 'spool'),
      {
        monotonic: () => performance.now() / 1000,
        now_ns: () => BigInt(Date.now()) * 1_000_000n,
      },
      stop_options(),
      () => {},
    );
    const transfer = new MachineFileTransport(client, files);
    const upload = transfer.upload_ticket_file.bind(transfer);
    transfer.upload_ticket_file = async (manifest, ...rest) => {
      if (manifest.relative_path !== 'the list of the home') {
        await before_send();
        sent.push(manifest.relative_path);
      }
      return upload(manifest, ...rest);
    };
    const download = transfer.download_ticket_file.bind(transfer);
    transfer.download_ticket_file = async (manifest, ...rest) => {
      if (manifest.relative_path === fail_download) throw new Error('the disk failed');
      return download(manifest, ...rest);
    };
    const warn = () => {};
    return {
      machine_id,
      paths,
      store,
      transfer,
      departures: new HomeDepartures({
        files,
        transfer,
        list_folder: paths.run,
        departed_folder: paths.departed_homes,
        warn,
      }),
      sync: new MachineArtifactSync({
        scope: 'manager',
        store,
        files,
        transfer,
        owners_root: paths.managers,
        home_for_owner: (owner) => paths.manager_home(owner),
        now_ns: () => BigInt(Date.now()) * 1_000_000n,
        warn,
      }),
      folder: (owner_id: string) =>
        owner_id === 'chief' ? paths.chief_home : paths.manager_home(owner_id),
    };
  };
  const a = await make_machine('machine-a', options.machines[0]!);
  const b = await make_machine('machine-b', options.machines[1]!);
  type Machine = typeof a;
  let answer = (result: WorkMoveSourceResult): WorkMoveSourceResult => result;
  // The mailbox is the only part of the way that does not run here.
  Object.assign(registry, {
    async ask_until_answered(machine_id: string, request: WorkMoveSourceRequest) {
      const machine = [a, b].find((one) => one.machine_id === machine_id)!;
      questions.push(`${machine === a ? 'a' : 'b'} ${request.home!.step}`);
      const folder = machine.folder(request.owner_id);
      const result = answer(
        await machine.departures.answer(request.owner_id, folder, request.home!),
      );
      if (result.error) throw new Error(result.error);
      return result;
    },
  });
  const manager = 'm_roses';
  database.write((tx) =>
    tx.run(
      "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) SELECT ?,'Roses',id,'codex','sample',1,1 FROM projects LIMIT 1",
      [manager],
    ),
  );
  database.write((tx) => {
    seed_shared_skills(tx);
    seed_the_boss(tx);
  });
  for (const owner_id of [manager, 'chief']) {
    const owner =
      owner_id === 'chief'
        ? { kind: 'chief' as const }
        : { kind: 'manager' as const, id: owner_id };
    const kind = owner.kind;
    const key = supervisor_agent_key(supervisor_with_id(owner_id));
    database.write((tx) =>
      tx.run(
        'INSERT INTO agents(agent_key,machine_id) VALUES(?,?) ON CONFLICT(agent_key) DO UPDATE SET machine_id=excluded.machine_id',
        [key, a.machine_id],
      ),
    );
    const from = a.folder(owner_id);
    const to = b.folder(owner_id);
    const held = join(root, 'moving-homes', owner_id);
    // The agent never ran, so there is nothing to bring, and the move says so.
    const nothing = registry.begin_home_move(owner);
    await nothing.prepare(a.machine_id, b.machine_id);
    expect(await nothing.finish(a.machine_id, b.machine_id)).toEqual({
      home: null,
      note: expect.stringContaining(`no home folder for this agent at "${from}"`),
    });
    await nothing.end();
    const write = async (folder: string, path: string, text: string, mode = 0o644) => {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await rm(join(folder, path), { force: true });
      await writeFile(join(folder, path), text);
      await chmod(join(folder, path), mode);
      await utimes(join(folder, path), OLD_DATE, OLD_DATE);
    };
    await write(from, 'CLAUDE.md', `the memory of ${owner_id}`);
    await write(from, 'rules/git.md', 'Never push on Friday.');
    await write(from, 'scripts/water.sh', '#!/bin/sh\necho water\n', 0o755);
    await write(from, 'scripts/.env', 'KEY=fictional', 0o600);
    await write(from, 'artifacts/report.txt', 'ten roses');
    await write(from, 'artifacts/copy.txt', 'ten roses', 0o600);
    await write(from, '.git/objects/ab', 'object', 0o444);
    await mkdir(join(from, 'ideas/empty'), { recursive: true });
    await symlink('CLAUDE.md', join(from, 'AGENTS.md'));
    await symlink(join(from, 'rules'), join(from, 'ideas/rules'));
    await symlink('/nowhere/roses', join(from, 'ideas/gone'));
    await utimes(join(from, 'rules'), OLD_DATE, OLD_DATE);
    const socket = createServer().listen(join(from, 'agent.sock'));
    await once(socket, 'listening');
    const served = join(root, 'files', kind === 'chief' ? 'chief' : `managers/${owner_id}`);

    /** One move. The agent works during `prepare` and is stopped during `finish`. */
    const move = async (source: Machine, target: Machine, while_working = async () => {}) => {
      const home_move = registry.begin_home_move(owner);
      try {
        expect(() => registry.begin_home_move(owner)).toThrow('already moves');
        await home_move.prepare(source.machine_id, target.machine_id);
        await while_working();
        const { home, note } = await home_move.finish(source.machine_id, target.machine_id);
        database.write((tx) =>
          write_work_destination(
            tx,
            owner,
            read_work(tx, owner),
            target.machine_id,
            { published_branch: null, published_revision: null },
            1,
            undefined,
            home,
          ),
        );
        return note;
      } finally {
        await home_move.end();
      }
    };
    const bring = (machine: Machine) => {
      const request = database.read((sql) => awaited_home_request(sql, owner_id));
      return machine.sync.bring_home_before_start(
        owner_id,
        machine.folder(owner_id),
        request.home_list!,
        { move_id: request.move_id!, move_note: request.move_note! },
        new AbortController().signal,
      );
    };
    const waits = () => database.read((sql) => awaited_home_request(sql, owner_id));

    // A server move and the move of a home exclude each other.
    let server_moves = true;
    let collected: () => readonly string[] = () => [];
    registry.exclude_server_move((homes) => {
      collected = homes;
      return { is_running: () => server_moves };
    });
    expect(() => registry.begin_home_move(owner)).toThrow('The server moves now');
    server_moves = false;
    const begun = registry.begin_home_move(owner);
    expect(database.read((sql) => homes_that_move(sql, collected()))).toMatch(
      /^These agents move now: ".+" on joined\./,
    );
    // A Manager that is deleted in that time has no name to say.
    expect(database.read((sql) => homes_that_move(sql, ['m_deleted']))).toBeNull();
    await begun.end();
    expect(database.read((sql) => homes_that_move(sql, collected()))).toBeNull();

    // The server refuses a list that names a path outside the home, before it uses it.
    const homes = new MovingHomes(join(root, 'home.db'));
    await mkdir(held, { recursive: true });
    for (const [entries, problem] of unsafe_homes) {
      const list = '0'.repeat(64);
      await writeFile(join(held, list), entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
      await expect(homes.entries(owner_id, list)).rejects.toThrow(problem);
    }
    await homes.remove(owner_id);
    await homes.stop();

    // Each refusal comes before the stop, names the files and leaves nothing at the server.
    const place = (change: object) => (result: WorkMoveSourceResult) =>
      result.home?.place
        ? { ...result, home: { place: { ...result.home.place, ...change } } }
        : result;
    const path_limit = join(to, HOME_ARRIVING_FOLDER, 'artifacts/report.tx').length;
    await write(from, 'Rules/Git.md', 'other');
    await write(from, 'ideas/caf\u00e9.md', 'one');
    await write(from, 'ideas/cafe\u0301.md', 'two');
    for (const [change, problem] of [
      [
        { ignores_case: true },
        /capital letters.*"rules".*"Rules"|capital letters.*"Rules".*"rules"/,
      ],
      [{ ignores_unicode_form: true }, /Unicode form: "ideas\/cafe/],
      [{ path_limit }, /too long: "artifacts\/report\.txt"\./],
      [{ free_bytes: 5 }, /too little free disk space/],
    ] as const) {
      answer = place(change);
      await expect(move(a, b)).rejects.toThrow(problem);
      expect(existsSync(held)).toBe(false);
    }
    answer = (result) => result;
    for (const path of ['Rules', 'ideas/caf\u00e9.md', 'ideas/cafe\u0301.md'])
      await rm(join(from, path), { recursive: true });
    await write(from, 'Earlier-Files/f', 'my own');
    await expect(move(a, b)).rejects.toThrow('"Earlier-Files" has a top name that a move uses');
    await rm(join(from, 'Earlier-Files'), { recursive: true });
    await write(from, 'logs/closed.md', 'closed', 0o000);
    await expect(move(a, b)).rejects.toThrow(
      'cannot read these files of the home: "logs/closed.md"',
    );
    await rm(join(from, 'logs/closed.md'));

    // What the server already has does not travel. A file that changes while it is sent never
    // arrives as a mixture, and the state after the stop is the one that arrives.
    await write(served, 'CLAUDE.md', `the memory of ${owner_id}`);
    await write(served, 'rules/git.md', 'an older rule here');
    sent.length = 0;
    let changed = false;
    before_send = async () => {
      if (changed) return;
      changed = true;
      await writeFile(join(from, 'rules/git.md'), 'Never push on Sunday.');
    };
    await write(to, 'CLAUDE.md', 'an old memory of the new machine');
    await write(to, 'rules/git.md', 'Never push on Sunday.');
    await write(to, 'only-here.md', 'only on the new machine');
    await move(a, b, async () => {
      await write(from, 'logs/tools.md', '- the last problem');
      await fix_dates(from);
    });
    expect(sent).not.toContain('CLAUDE.md');
    expect(sent.filter((path) => path.startsWith('artifacts/'))).toHaveLength(1);
    expect(sent).toContain('logs/tools.md');

    expect(database.read((sql) => homes_that_move(sql, []))).toMatch(
      /^The homes of these agents have not arrived: ".+" on other\./,
    );
    if (kind === 'manager') {
      const archive = (at: number | null) =>
        database.write((tx) =>
          tx.run('UPDATE managers SET archived_at=?,settled=? WHERE id=?', [at, at ?? 0, owner_id]),
        );
      archive(1);
      expect(database.read((sql) => homes_that_move(sql, []))).toMatch(
        /^The homes of these archived Managers .+: "Roses" on other\. Restore each/,
      );
      archive(null);
    }
    // Until the home arrives, only its new machine reads it, and changes nothing that is served.
    const text = 'KEY=fictional';
    const secret = {
      scope: 'home' as const,
      owner_id,
      relative_path: 'scripts/.env',
      sha256: createHash('sha256').update(text).digest('hex'),
      byte_count: text.length,
    };
    expect(readFileSync(join(held, secret.sha256), 'utf8')).toBe(text);
    expect(lstatSync(held).mode & 0o777).toBe(0o700);
    const taken = join(root, 'taken');
    const who_can_read = async () => {
      const results: boolean[] = [];
      for (const machine of [a, b]) {
        const result = await machine.transfer.download_ticket_file(secret, taken).then(
          () => true,
          (error: { code?: string }) => {
            expect(error.code).toBe('agent_forbidden');
            return false;
          },
        );
        results.push(result);
        await rm(taken, { force: true });
        await expect(
          machine.transfer.upload_ticket_file(secret, join(from, 'scripts/.env')),
        ).rejects.toMatchObject({ code: 'agent_forbidden' });
        await expect(machine.transfer.remove_ticket_file(secret)).rejects.toMatchObject({
          code: 'validation',
        });
      }
      const family = kind === 'chief' ? '/files/chief' : `/files/managers/${owner_id}`;
      await write(served, '.arriving-files/home/scripts/.env', text);
      await write(served, 'earlier-files/monday/scripts/.env', text);
      for (const path of [
        'scripts/.env',
        '.arriving-files/home/scripts/.env',
        'earlier-files/monday/scripts/.env',
        `../../moving-homes/${owner_id}/${secret.sha256}`,
        `%2e%2e/%2e%2e/moving-homes/${owner_id}/${secret.sha256}`,
      ]) {
        const response = await read(`${family}/${path}`);
        expect([path, response.statusCode]).toEqual([path, 404]);
        expect(response.body).not.toContain(text);
      }
      return results;
    };
    expect(await who_can_read()).toEqual([false, true]);
    if (kind === 'manager') {
      database.write((tx) => {
        tx.run(
          "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES('roses','codex','/','full',1,?)",
          [b.machine_id],
        );
        tx.run("UPDATE agents SET conversation_id='roses' WHERE agent_key=?", [key]);
      });
      await expect(
        b.transfer.upload_ticket_file(
          { ...secret, scope: 'manager', relative_path: 'report.txt' },
          join(from, 'scripts/.env'),
        ),
      ).rejects.toMatchObject({ code: 'retry_later' });
    }

    // A file that does not arrive leaves the folder as it was. The next try goes on from there.
    const wanted = tree(from);
    const old_home = tree(to);
    fail_download = 'scripts/water.sh';
    await expect(
      Promise.race([
        bring(b),
        new Promise((_, reject) => setTimeout(() => reject(new Error('it tries again')), 500)),
      ]),
    ).rejects.toThrow('it tries again');
    const unchanged = tree(to);
    for (const path of Object.keys(unchanged))
      if (path.startsWith('.arriv')) delete unchanged[path];
    expect(unchanged).toEqual(old_home);
    fail_download = null;
    await bring(b);
    expect(tree(to)).toEqual(wanted);
    expect(tree(from)).toEqual(wanted);
    const earlier = join(to, 'earlier-files');
    const [date] = readdirSync(earlier);
    expect(tree(join(earlier, date!))).toEqual({
      'CLAUDE.md': old_home['CLAUDE.md'],
      'only-here.md': old_home['only-here.md'],
    });
    const notice = await readFile(join(to, '.arrival-notice'), 'utf8');
    for (const words of [from, to, 'agent.sock', '/nowhere/roses', earlier])
      expect(notice).toContain(words);
    expect(waits()).toEqual({});
    expect(existsSync(held)).toBe(false);
    expect(await who_can_read()).toEqual([false, false]);
    if (kind === 'manager') {
      // The server had none of the artifacts, so the sync now sends each of them.
      sent.length = 0;
      b.sync.request(owner_id);
      await b.sync.settled();
      expect(sent.sort()).toEqual(['copy.txt', 'report.txt']);
      database.write((tx) =>
        tx.run('UPDATE agents SET conversation_id=NULL WHERE agent_key=?', [key]),
      );
    }

    // After the move back the newest home wins. What the move put aside stays on its machine.
    await writeFile(join(to, 'CLAUDE.md'), 'a newer memory');
    await rm(join(to, 'ideas/gone'));
    await rm(join(to, 'logs/tools.md'));
    await fix_dates(to);
    const newest = tree(to);
    sent.length = 0;
    await move(b, a);
    expect(sent.some((path) => path.includes('earlier-files'))).toBe(false);
    // It moves again before it arrived. The complete home is at the server, so nobody sends it.
    questions.length = 0;
    await move(a, b);
    await move(b, a);
    expect(questions).toEqual(['b place', 'a place']);
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    await bring(a);
    expect(tree(from)).toEqual(newest);
    const [back] = readdirSync(join(from, 'earlier-files'));
    expect(Object.keys(tree(join(from, 'earlier-files', back!)))).toEqual([
      'CLAUDE.md',
      'ideas',
      'ideas/gone',
      'logs',
      'logs/tools.md',
    ]);
    before_send = async () => {};
  }
  for (const machine of [a, b]) {
    await machine.sync.stop(stop_options());
    await machine.store.stop(stop_options());
  }
}
