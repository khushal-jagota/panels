import { Client } from 'pg';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { DATABASE_NAME, DATABASE_USER, START_LIMIT_SECONDS } from './configuration.ts';
import type { MemoryFolder } from '../folder.ts';
import { MemoryCommandFailed, run_command } from '../command.ts';
import { runs, start_program, type RecordedProcesses } from './processes.ts';
import type { MemoryPrograms } from './programs.ts';

type CommandOptions = NonNullable<Parameters<typeof run_command>[3]>;
type PostgresProgram = Parameters<MemoryPrograms['postgres']>[0];

/** The Postgres of the memory: one private folder, this machine only, a new port at each start. */
export class MemoryPostgres {
  readonly #folder: MemoryFolder;
  readonly #programs: MemoryPrograms;
  readonly #children: OwnedChildProcesses;
  readonly #password: string;
  readonly #temporary: string;
  readonly #signal: AbortSignal | undefined;
  readonly #port: number;
  constructor(
    folder: MemoryFolder,
    programs: MemoryPrograms,
    children: OwnedChildProcesses,
    password: string,
    signal: AbortSignal | undefined,
    port: number,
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
  static async running_port(folder: MemoryFolder): Promise<number | null> {
    const record = join(folder.database, 'postmaster.pid');
    if (!existsSync(record)) return null;
    const [pid, , , port] = readFileSync(record, 'utf8').split('\n');
    return (await runs(Number(pid), folder.database)) ? Number(port) : null;
  }
  get url(): string {
    return `postgresql://${DATABASE_USER}:${this.#password}@127.0.0.1:${this.#port}/${DATABASE_NAME}`;
  }
  async #run(
    name: PostgresProgram,
    args: readonly string[],
    { allowed = [0], ...options }: { allowed?: readonly number[] } & CommandOptions = {},
  ) {
    const result = await run_command(
      this.#children,
      [this.#programs.postgres(name), ...args],
      { PATH: '/usr/bin:/bin', LANG: 'C', TMPDIR: this.#temporary, PGPASSWORD: this.#password },
      { signal: this.#signal, ...options },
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
    const record = join(this.#folder.database, 'postmaster.pid');
    if (!existsSync(record)) return;
    if ((await MemoryPostgres.running_port(this.#folder)) === null) {
      // After a power loss another program can have this number, and then Postgres does not start.
      // With a free number, Postgres itself must check the file.
      if (await runs(Number.parseInt(readFileSync(record, 'utf8')), '')) rmSync(record);
      return;
    }
    await this.#run('pg_ctl', ['stop', '-D', this.#folder.database, '-m', 'fast', '-w']);
  }
  /** Gives the program at once, so that a stop finds it before it is ready. */
  start(recorded: RecordedProcesses): ChildProcess {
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
    return child;
  }
  async ready(child: ChildProcess): Promise<void> {
    const limit = performance.now() + START_LIMIT_SECONDS * 1000;
    const ready = [...this.#server.slice(0, 4), '-q'];
    while ((await this.#run('pg_isready', ready, { allowed: [0, 1, 2] })).code !== 0) {
      if (child.exitCode !== null || child.signalCode !== null || performance.now() > limit)
        throw new Error('Postgres did not start. Its log is in the folder of the memory.');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  /** GBrain keeps derived links even after delete_page and refuses remove_link for them.
   * Restrict cleanup to soft-deleted pages of this load in the home source. */
  async remove_withdrawn_links(slugs: string[]) {
    const client = new Client({
      host: '127.0.0.1',
      port: this.#port,
      user: DATABASE_USER,
      database: DATABASE_NAME,
      password: this.#password,
      ssl: false,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
    });
    try {
      await client.connect();
      await client.query(
        `WITH gone AS (SELECT id FROM pages WHERE source_id='default' AND deleted_at IS NOT NULL AND slug=ANY($1::text[]))
         DELETE FROM links WHERE from_page_id IN (SELECT id FROM gone) OR to_page_id IN (SELECT id FROM gone)`,
        [slugs],
      );
    } finally {
      await client.end();
    }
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
  /** Each row of one table, as the text of COPY. The rows of GBrain's work hold whole pages. */
  async read_rows(
    dump: string,
    table: string,
    read: (row: Readonly<Record<string, string | undefined>>) => void,
  ): Promise<void> {
    let columns: readonly string[] | undefined;
    let at_end = false;
    const on_output_line = (line: string) => {
      if (columns === undefined)
        columns = /^COPY .*\((.*)\) FROM stdin;$/.exec(line)?.[1]?.split(', ');
      else if (line === '\\.') at_end = true;
      else if (!at_end) {
        const values = line.split('\t');
        read(Object.fromEntries(columns.map((column, index) => [column, values[index]])));
      }
    };
    const table_only = ['--data-only', `--table=${table}`, '-f', '-', dump];
    await this.#run('pg_restore', table_only, { on_output_line });
    if (!at_end) throw new Error(`The copy has no table ${table}`);
  }
  /** The dump holds the moment of `on_moment`, or one shortly before. A stop then ends it early. */
  async dump(file: string, on_moment?: (stop: () => void) => void): Promise<void> {
    const stopped = new AbortController();
    const signals = this.#signal ? [this.#signal, stopped.signal] : [stopped.signal];
    let seen = false;
    const on_message_line = (line: string) => {
      // pg_dump has read other tables by now, so its view of the database is fixed.
      if (seen || !line.endsWith('reading user-defined tables')) return;
      seen = true;
      on_moment?.(() => stopped.abort());
    };
    const args = [
      ...this.#server,
      '--verbose',
      '--format=custom',
      // Nine times as fast as the default for 5,000 pages, and the file is as small.
      '--compress=zstd:1',
      // The leases of the programs that run now. In a restored database they block GBrain.
      '--exclude-table-data=gbrain_cycle_locks',
      '--file',
      file,
      DATABASE_NAME,
    ];
    await this.#run('pg_dump', args, { signal: AbortSignal.any(signals), on_message_line });
    if (!seen) throw new Error('pg_dump did not say when it started to read');
  }
}
