/**
 * The servers in the files of the person that a run of Regular Staff must not use, because the
 * same service is connected here. The program gets their names at the start of a run, and no file
 * of the person changes.
 *
 * It keeps the names of the last look, so a run does not wait for one. After each start it looks
 * again, only at the files of that program and at the folder of that run.
 */
import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import type { OldCopyOff } from '../../../conversation/contracts.ts';
import type { FoundConnectionItem } from '../../../connections/found_contracts.ts';
import { old_copy_of } from '../../../connections/service_match.ts';
import type { MatchedServer } from '../../../connections/service_match.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import { is_record } from '../../../core/records.ts';
import { BUILT_IN_MANIFESTS, built_in_driver_of } from '../../../drivers/built_in_manifests.ts';
import type { DriverMcpConfig, OldCopyWay } from '../../../drivers/core/manifest.ts';
import type { StartRun } from '../../wire.generated.ts';
import { folders_above } from './discovery.ts';
import type { ExtractedServer, RunFolder } from './discovery.ts';
import { list_observed_runtime_tools, observed_plugin_servers } from './observed_tools.ts';
import type { ConnectionLook, ConnectionReader } from './reader.ts';

/** Nothing here is secret. The fingerprint of a key says only that two keys are the same. */
type KeptServer = Pick<
  ExtractedServer,
  'name' | 'program' | 'host' | 'kind' | 'key_state' | 'key_hash' | 'folder' | 'in_folder'
>;
interface Kept {
  servers: KeptServer[];
  plugin_servers: Record<string, string[]>;
}
interface RunNow {
  readonly backend_key: string;
  readonly folder: string;
  readonly old_copies_off: readonly OldCopyOff[];
}
type HomeAccounts = NonNullable<StartRun['old_copies']>;

/** Tried with every program. Another character can end or split a rule of a program. */
const SAFE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_ ./@:-]*$/u;
const SWITCHED: readonly OldCopyWay[] = ['off', 'refused', 'tools_refused'];

const mcp_of = (backend: string): DriverMcpConfig | undefined =>
  built_in_driver_of(backend)?.manifest.mcp_config;
const mcp_named = (program: string): DriverMcpConfig | undefined =>
  BUILT_IN_MANIFESTS.find(({ manifest }) => manifest.mcp_config?.program_name === program)?.manifest
    .mcp_config;

function way_for(mcp: DriverMcpConfig, name: string): OldCopyWay {
  const can_switch = SAFE_NAME.test(name) && (mcp.switchable_names?.test(name) ?? true);
  return SWITCHED.includes(mcp.old_copy) && !can_switch ? 'stays' : mcp.old_copy;
}
const works_in = (server: KeptServer, folder: string): boolean =>
  server.folder === undefined || path_is_within(server.folder, folder);

function read_kept(file: string): Kept {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (is_record(value) && Array.isArray(value.servers) && is_record(value.plugin_servers))
      return value as unknown as Kept;
  } catch {
    // The first look makes the file.
  }
  return { servers: [], plugin_servers: {} };
}

export class OldCopies {
  private readonly file: string;
  private readonly account_home: string;
  private readonly reader: Pick<ConnectionReader, 'look' | 'look_after_start'>;
  /** The programs that keep their old copies on this computer, also with a way to switch. */
  private readonly keeping_programs: () => Promise<readonly string[]>;
  private readonly runs: () => readonly RunNow[];
  private kept: Kept;
  private readonly waiting = new Map<string, RunFolder>();
  private looking: Promise<void> | null = null;
  private saving = Promise.resolve();

  constructor(options: {
    readonly file: string;
    readonly account_home: string;
    readonly reader: Pick<ConnectionReader, 'look' | 'look_after_start'>;
    readonly keeping_programs: () => Promise<readonly string[]>;
    readonly runs: () => readonly RunNow[];
  }) {
    this.file = options.file;
    this.account_home = options.account_home;
    this.reader = options.reader;
    this.keeping_programs = options.keeping_programs;
    this.runs = options.runs;
    this.kept = read_kept(options.file);
  }

  /** The names that one run must not use. `home` names the accounts that are connected. */
  off_for(backend: string, folder: string, home: HomeAccounts | undefined): OldCopyOff[] {
    const mcp = mcp_of(backend);
    if (!mcp || !home?.accounts.length) return [];
    const belongs = (server: MatchedServer) =>
      old_copy_of(server, home.machine_id, home.accounts) !== undefined;
    // One name can stand in several files. The one that is nearest to the run counts.
    const nearest = new Map<string, KeptServer>();
    for (const server of this.kept.servers) {
      if (server.program !== mcp.program_name || !works_in(server, folder)) continue;
      const other = nearest.get(server.name);
      if (!other || (server.folder?.length ?? 0) > (other.folder?.length ?? 0))
        nearest.set(server.name, server);
    }
    const off = [...nearest.values()].flatMap((server) =>
      belongs(server) ? [{ name: server.name, kind: server.kind }] : [],
    );
    for (const name of this.plugin_servers(mcp.program_name))
      if (belongs({ name, host: null, kind: 'plugin_server', key_state: 'stays' }))
        off.push({ name, kind: 'local' });
    return off.filter(({ name }) => SWITCHED.includes(way_for(mcp, name)));
  }

  /** Looks again after a start. The run does not wait, and starts at one time share the looks. */
  started(backend: string, folder: string): void {
    const mcp = mcp_of(backend);
    if (!mcp || !SWITCHED.includes(mcp.old_copy)) return;
    const run = { program: mcp.program_name, folder };
    this.waiting.set(JSON.stringify(run), run);
    this.looking ??= this.look_at_waiting().finally(() => (this.looking = null));
  }
  private async look_at_waiting(): Promise<void> {
    for (const [key, run] of this.waiting) {
      this.waiting.delete(key);
      const look = await this.reader.look_after_start(run).catch(() => null);
      if (!look) continue;
      const looked = [run.folder, ...folders_above(run.folder, this.account_home)];
      this.keep(
        look,
        ({ program, folder, in_folder }) =>
          program === run.program && (!in_folder || looked.includes(folder!)),
      );
    }
  }
  /** For the page. It also reads the folders of earlier runs that had a server. */
  async look(): Promise<ConnectionLook> {
    const folders = new Map(
      this.kept.servers.flatMap(({ program, folder, in_folder }) =>
        in_folder ? [[JSON.stringify([program, folder]), { program, folder: folder! }]] : [],
      ),
    );
    const look = await this.reader.look([...folders.values()]);
    this.keep(look, () => look.waiting === null);
    return look;
  }
  /** What a run can do about each server that the look found. */
  async describe(items: readonly FoundConnectionItem[]): Promise<FoundConnectionItem[]> {
    const keeping = await this.keeping_programs();
    const runs = this.runs().map((run) => ({ ...run, program: mcp_of(run.backend_key) }));
    return items.map((item) => {
      const mcp = mcp_named(item.program);
      if (!mcp || item.kind === 'account_tool') return item;
      const old_copy = keeping.includes(item.program) ? 'stays' : way_for(mcp, item.name);
      const places = this.kept.servers.filter(
        ({ program, name }) => program === item.program && name === item.name,
      );
      const in_a_run = runs.some(
        ({ program, folder, old_copies_off }) =>
          program === mcp &&
          !old_copies_off.some(({ name }) => name === item.name) &&
          (item.kind === 'plugin_server' || places.some((server) => works_in(server, folder))),
      );
      return { ...item, old_copy, ...(in_a_run ? { in_a_run } : {}) };
    });
  }
  /** Also those of a run before the service started again. */
  observed_tools(): ReturnType<typeof list_observed_runtime_tools> {
    const seen = list_observed_runtime_tools();
    for (const [program, names] of Object.entries(this.kept.plugin_servers))
      if (observed_plugin_servers(program) === null)
        seen.push(...names.map((name) => ({ program, name, kind: 'plugin_server' as const })));
    return seen;
  }
  async settled(): Promise<void> {
    await this.looking;
    await this.saving;
  }

  private plugin_servers(program: string): readonly string[] {
    return observed_plugin_servers(program) ?? this.kept.plugin_servers[program] ?? [];
  }
  /** A file that did not open keeps its old names, so a run still knows them. */
  private keep(look: ConnectionLook, was_read: (server: KeptServer) => boolean): void {
    const servers = new Map<string, KeptServer>();
    const add = (server: KeptServer) => {
      const { name, program, host, kind, key_state, key_hash, folder, in_folder } = server;
      servers.set(JSON.stringify([program, name, folder, in_folder]), {
        name,
        program,
        host,
        kind,
        key_state,
        key_hash,
        folder,
        in_folder,
      });
    };
    for (const server of this.kept.servers)
      if (!was_read(server) || look.unreadable_programs.includes(server.program)) add(server);
    for (const server of look.servers) add(server);
    const plugin_servers = Object.fromEntries(
      BUILT_IN_MANIFESTS.flatMap(({ manifest }) => {
        const program = manifest.mcp_config?.program_name;
        const names = program ? this.plugin_servers(program) : [];
        return names.length ? [[program, [...names]]] : [];
      }),
    );
    const before = JSON.stringify(this.kept);
    this.kept = { servers: [...servers.values()], plugin_servers };
    const text = JSON.stringify(this.kept);
    if (text === before) return;
    this.saving = this.saving
      .then(async () => {
        await writeFile(this.file + '.new', text, { mode: 0o600 });
        await rename(this.file + '.new', this.file);
      })
      .catch((error: unknown) => console.warn('Cannot keep the names of old copies', error));
  }
}
