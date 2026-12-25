import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { DATABASE_NAME, DATABASE_USER, START_LIMIT_SECONDS } from './configuration.ts';
import type { MemoryFolder } from '../folder.ts';
import {
  MemoryCommandFailed,
  free_port,
  run_command,
  start_program,
  type RecordedProcesses,
} from './processes.ts';
import type { MemoryPrograms } from './programs.ts';

type PostgresProgram = Parameters<MemoryPrograms['postgres']>[0];

/** The Postgres of the memory: one private folder, this machine only, a new port at each start. */
export class MemoryPostgres {
  readonly #folder: MemoryFolder;
  readonly #programs: MemoryPrograms;
  readonly #children: OwnedChildProcesses;
  readonly #password: string;
  readonly #temporary: string;
  readonly #signal: AbortSignal | undefined;
  #port: number;
  constructor(
    folder: MemoryFolder,
    programs: MemoryPrograms,
    children: OwnedChildProcesses,
    password: string,
    signal?: AbortSignal,
    port = 0,
  ) {
    this.#folder = folder;
    this.#programs = programs;
    this.#children = children;
    this.#password = password;
    this.#temporary = folder.temporary;
    this.#signal = signal;
    this.#port = port;
  }
  /** Null while no Postgres runs on this folder. The nightly backup is another process. */
  static running_port(folder: MemoryFolder): number | null {
    const record = join(folder.database, 'postmaster.pid');
    if (!existsSync(record)) return null;
    const [pid, , , port] = readFileSync(record, 'utf8').split('\n');
    try {
      process.kill(Number(pid), 0);
    } catch {
      return null;
    }
    return Number(port);
  }
  get url(): string {
    return `postgresql://${DATABASE_USER}:${this.#password}@127.0.0.1:${this.#port}/${DATABASE_NAME}`;
  }
  async #run(name: PostgresProgram, args: readonly string[], allowed = [0]) {
    const result = await run_command(
      this.#children,
      [this.#programs.postgres(name), ...args],
      { PATH: '/usr/bin:/bin', LANG: 'C', TMPDIR: this.#temporary, PGPASSWORD: this.#password },
      { signal: this.#signal },
    );
    if (result.code === null || !allowed.includes(result.code))
      throw new MemoryCommandFailed(name, result);
    return result;
  }
  get #server() {
    return ['-h', '127.0.0.1', '-p', String(this.#port), '-U', DATABASE_USER];
  }
  async make_folder(): Promise<void> {
    const password_file = join(this.#folder.root, 'new-password');
    writeFileSync(password_file, this.#password, { mode: 0o600 });
    try {
      await this.#run('initdb', [
        '-D',
        this.#folder.database,
        '-U',
        DATABASE_USER,
        `--pwfile=${password_file}`,
        '--auth=scram-sha-256',
        '--locale-provider=builtin',
        '--locale=C.UTF-8',
        '-E',
        'UTF8',
      ]);
    } catch (error) {
      rmSync(this.#folder.database, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(password_file, { force: true });
    }
  }
  /** A killed server can leave Postgres on. It must end before a second one opens the folder. */
  async stop_leftover(): Promise<void> {
    if (MemoryPostgres.running_port(this.#folder) === null) return;
    await this.#run('pg_ctl', ['stop', '-D', this.#folder.database, '-m', 'fast', '-w']);
  }
  async start(recorded: RecordedProcesses): Promise<ChildProcess> {
    this.#port ||= await free_port();
    const program = this.#programs.postgres('postgres');
    const child = start_program(
      this.#children,
      [
        program,
        '-D',
        this.#folder.database,
        '-c',
        'listen_addresses=127.0.0.1',
        '-c',
        `port=${this.#port}`,
        '-c',
        'unix_socket_directories=',
      ],
      { PATH: '/usr/bin:/bin', LANG: 'C', TMPDIR: this.#temporary },
      join(this.#folder.logs, 'postgres.log'),
    );
    recorded.add(child, program);
    const limit = performance.now() + START_LIMIT_SECONDS * 1000;
    const ready = [...this.#server.slice(0, 4), '-q'];
    while ((await this.#run('pg_isready', ready, [0, 1, 2])).code !== 0) {
      if (child.exitCode !== null || child.signalCode !== null || performance.now() > limit)
        throw new Error('Postgres did not start. Its log is in the folder of the memory.');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return child;
  }
  async create_database(): Promise<void> {
    await this.#run('createdb', [...this.#server, DATABASE_NAME]);
  }
  async replace_database(dump: string): Promise<void> {
    await this.#run('dropdb', [...this.#server, '--if-exists', '--force', DATABASE_NAME]);
    await this.create_database();
    await this.#run('pg_restore', [
      ...this.#server,
      '--no-owner',
      '--exit-on-error',
      '--dbname',
      DATABASE_NAME,
      dump,
    ]);
  }
  /** The rows of one table, as the text of COPY. */
  async rows_in_dump(dump: string, table: string): Promise<Record<string, string | undefined>[]> {
    const { out } = await this.#run('pg_restore', [
      '--data-only',
      `--table=${table}`,
      '-f',
      '-',
      dump,
    ]);
    const lines = out.split('\n');
    const start = lines.findIndex((line) => line.startsWith('COPY '));
    const columns = /\((.*)\) FROM stdin;$/.exec(lines[start] ?? '')?.[1]?.split(', ');
    const end = lines.indexOf('\\.', start);
    if (columns === undefined || end === -1) throw new Error(`The copy has no table ${table}`);
    return lines.slice(start + 1, end).map((line) => {
      const values = line.split('\t');
      return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
    });
  }
  async dump(file: string): Promise<void> {
    await this.#run('pg_dump', [
      ...this.#server,
      '--format=custom',
      // The leases of the programs that run now. In a restored database they block GBrain.
      '--exclude-table-data=gbrain_cycle_locks',
      '--file',
      file,
      DATABASE_NAME,
    ]);
  }
}
