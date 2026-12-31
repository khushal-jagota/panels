import type { ReadPicture } from './media.ts';
import { is_picture, read_media } from './media.ts';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join, relative, basename, extname } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import type { AgentModel, AgentsLogin, SearchAccess, SearchService } from '../contracts.ts';
import type { MemoryFolder } from '../folder.ts';
import {
  MemoryCommandFailed,
  run_command,
  type CommandResult,
  type Environment,
} from '../command.ts';
import { start_program, type RecordedProcesses } from './processes.ts';

const stored_picture = /^[0-9a-f]{64}\.(?:jpe?g|png|gif|webp|hei[cf]|avif)$/;
export interface GBrainAccess {
  readonly program: string;
  readonly folder: MemoryFolder;
  readonly children: OwnedChildProcesses;
  /** Ends a command when the server stops. */
  readonly signal: AbortSignal;
  readonly database_url: string;
  /** The environment of the home, from which only the names below reach GBrain. */
  readonly home_environment: Readonly<Record<string, string | undefined>>;
  readonly answers: { readonly address: string; readonly key: string };
  readonly search: SearchAccess | null;
}
/** GBrain reads the address of Voyage only from its settings, and the others only from here. */
export const SEARCH_MODELS: Readonly<
  Record<SearchService, { readonly model: string; readonly names: readonly string[] }>
> = {
  voyage: { model: 'voyage:voyage-4', names: ['VOYAGE_API_KEY'] },
  openai: { model: 'openai:text-embedding-3-large', names: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'] },
  google: {
    model: 'google:gemini-embedding-001',
    names: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GOOGLE_GENERATIVE_AI_BASE_URL'],
  },
  openrouter: {
    model: 'openrouter:openai/text-embedding-3-small',
    names: ['OPENROUTER_API_KEY', 'OPENROUTER_BASE_URL'],
  },
};

/** All questions use the same private address and the same limit. */
export function model_name(model: AgentModel): string {
  return `litellm:${model.name}`;
}
type RunOptions = Parameters<typeof run_command>[3] & { readonly extra?: Environment };
interface GBrainSource {
  readonly archived: boolean;
  readonly id: string;
  /** The folder of its pages. Null when they are only in the database. */
  readonly local_path: string | null;
}
interface Transfer {
  readonly owner_epoch: string;
  readonly manifest: { readonly digest: string };
}
/** An agent can need some time to start. */
const ANSWER_LIMIT_SECONDS = 120;
/** A login of an agent needs the home folder and the name of the account. */
const PASSED_NAMES = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG'] as const;

/** The only place that starts GBrain, so that each of its processes gets the same environment. */
export class GBrain {
  readonly #access: GBrainAccess;
  readonly #environment: Environment;
  constructor(access: GBrainAccess) {
    this.#access = access;
    const { folder, home_environment: home, search } = access;
    const environment: Record<string, string> = {
      TMPDIR: folder.temporary,
      GBRAIN_HOME: folder.brain,
      GBRAIN_AUDIT_DIR: folder.audit,
      GBRAIN_SELF_UPGRADE_MODE: 'off',
      GBRAIN_DATABASE_URL: access.database_url,
      LITELLM_BASE_URL: access.answers.address,
      LITELLM_API_KEY: access.answers.key,
    };
    for (const name of PASSED_NAMES) if (home[name]) environment[name] = home[name];
    if (search) {
      const [key, address] = SEARCH_MODELS[search.service].names;
      environment[key!] = search.key;
      if (address) environment[address] = search.address;
      if (search.service === 'voyage') {
        environment.GBRAIN_EMBEDDING_MULTIMODAL = 'true';
        environment.GBRAIN_EMBEDDING_MULTIMODAL_MODEL = 'voyage:voyage-multimodal-3';
      }
    }
    this.#environment = environment;
  }
  read_media(path: string, read_picture: ReadPicture, from: number) {
    return read_media(this.#access, path, read_picture, from);
  }
  async store_file(path: string, slug: string): Promise<void> {
    const picture = is_picture(extname(path));
    const audio = /\.(webm|m4a|ogg|wav)$/.test(path);
    const output = await this.must([
      'files',
      ...(audio
        ? ['upload-raw', path, '--type', 'audio', '--no-pointer']
        : picture
          ? ['upload-raw', path, '--no-pointer']
          : ['upload', path]),
      '--page',
      slug,
      '--source',
      'default',
    ]);
    if (audio && JSON.parse(output).storagePath !== slug + '/' + basename(path))
      throw new Error('The saved recording has another address.');
  }
  run(args: readonly string[], options?: RunOptions): Promise<CommandResult> {
    const { children, program, signal } = this.#access;
    const { extra, ...limits } = options ?? {};
    const environment = { ...this.#environment, ...extra };
    return run_command(children, [program, ...args], environment, { signal, ...limits });
  }
  /** GBrain names a single imported picture after its file. Keep its subject one link away. */
  async index_picture(file: string, slug: string, signal: AbortSignal = this.#access.signal) {
    if (this.#access.search?.service !== 'voyage' || !stored_picture.test(basename(file))) return;
    const result = await this.must(['import', file, '--source', 'default', '--json'], { signal });
    const report = JSON.parse(result);
    if (report.errors || report.malformed_skipped)
      throw new Error('GBrain could not index the picture');
    await this.must(['link', slug, basename(file), '--context', 'Original picture'], { signal });
  }
  /** The import copied the picture into the pages, and only this command takes its page away. */
  async remove_picture(name: string) {
    if (!stored_picture.test(name)) return;
    const { signal, folder } = this.#access;
    const args = ['delete', name, '--purge', '--force', '--source-id', 'default'];
    const result = await this.run(args, { signal });
    if (result.code !== 0 && !(result.out + result.err).includes('page_not_found'))
      throw new MemoryCommandFailed('gbrain delete', result);
    await rm(join(folder.pages, name), { force: true });
  }
  /** Only send a stored original that still belongs to a filed page. */
  async index_saved_pictures(signal: AbortSignal, read: (slug: string) => Promise<string>) {
    if (this.#access.search?.service !== 'voyage') return;
    const root = this.#access.folder.files;
    let last = '',
      content = '',
      failed: unknown;
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      signal.throwIfAborted();
      if (!entry.isFile() || entry.parentPath === root || !stored_picture.test(entry.name))
        continue;
      const slug = relative(root, entry.parentPath);
      if (last !== slug) {
        content = await read(slug);
        last = slug;
      }
      if (!content.includes('/files/memory/' + slug + '/' + entry.name)) continue;
      // Voyage refuses a photo that is too large. The others must still go.
      await this.index_picture(join(entry.parentPath, entry.name), slug, signal).catch(
        (error) => (failed ??= error),
      );
    }
    signal.throwIfAborted();
    if (failed) throw failed;
  }
  /** Shape needs a harness target. Keep its configuration inside this memory, away from real sessions. */
  async personal_pages(): Promise<void> {
    const driver = BUILT_IN_MANIFESTS.find(
      ({ manifest }) => manifest.memory?.personal_setup_target,
    );
    const target = driver?.manifest.memory?.personal_setup_target;
    const folder = driver?.manifest.home;
    if (!target || !folder) throw new Error('Missing personal setup target');
    const home = join(this.#access.folder.temporary, 'personal-setup');
    await mkdir(home, { recursive: true, mode: 0o700 });
    const result = await this.must(
      [
        'setup',
        target,
        '--shape',
        'personal',
        '--gbrain-bin',
        this.#access.program,
        '--no-hooks',
        '--no-instructions',
        '--yes',
        '--json',
      ],
      {
        extra: {
          HOME: home,
          [folder.environment_name]: join(home, folder.isolated_directory_name),
          GBRAIN_SWEEP: '0',
        },
      },
    );
    const { brain_layout } = JSON.parse(result) as {
      brain_layout: { pages: { slug: string; action: string }[] };
    };
    for (const slug of ['me/facts', 'me/voice', 'me/how-i-decide']) {
      if (
        !brain_layout.pages.some(
          (p) => p.slug === slug && (p.action === 'write' || p.action === 'keep'),
        )
      )
        throw new Error('GBrain could not prepare ' + slug);
    }
  }
  /** GBrain asks the model one short question, on the same way as in its own work. */
  async gets_answer(model: AgentModel): Promise<boolean> {
    const asked = ['providers', 'test', '--touchpoint', 'chat', '--model', model_name(model)];
    const result = await this.run(asked, { limit_seconds: ANSWER_LIMIT_SECONDS });
    if (result.code !== 0)
      console.error(String(new MemoryCommandFailed(`gbrain providers test ${model.name}`, result)));
    return result.code === 0;
  }
  async must(args: readonly string[], options?: RunOptions): Promise<string> {
    const result = await this.run(args, options);
    if (result.code !== 0) throw new MemoryCommandFailed(`gbrain ${args[0]}`, result);
    return result.out;
  }
  /**
   * Turns search by meaning off, or on with the service that the database had. Only that one can
   * be named here. It must run without a search key, because GBrain takes each provider with a key
   * for its questions too.
   */
  async allow_search_data(allowed: boolean): Promise<void> {
    const init = ['init', '--force', '--non-interactive', '--json'];
    if (!allowed) return void (await this.must([...init, '--no-embedding']));
    const status = await this.must(['migrate', 'embeddings', '--status', '--json']);
    const { db_plane, column_dims } = JSON.parse(status) as {
      db_plane: { model: string | null };
      column_dims: number;
    };
    const model = db_plane.model ?? SEARCH_MODELS.voyage.model;
    const had = ['--embedding-model', model, '--embedding-dimensions', String(column_dims)];
    await this.must([...init, ...had, '--skip-embed-check']);
  }
  /**
   * docs/guides/embedding-migration.md. The first form makes the database ready for the service,
   * and nothing else can write then. The second one sends each page that the service does not have.
   */
  async move_search_data(
    service: SearchService,
    form: 'prepare' | 'send_pages',
    options?: Parameters<typeof run_command>[3],
  ): Promise<void> {
    const to = ['migrate', 'embeddings', '--to', SEARCH_MODELS[service].model, '--retarget'];
    const command = [...to, '--reranker', 'keep', '--json'];
    const { plan } = JSON.parse(await this.must([...command, '--dry-run'], options)) as {
      plan: { worst_case_authorization: { usd: number; prior_debited_usd: number } };
    };
    // GBrain wants a limit. The page names the cost before the person saves the key.
    const { usd, prior_debited_usd } = plan.worst_case_authorization;
    const limit = ['--yes', '--max-cost-usd', (2 * (usd + prior_debited_usd) + 0.01).toFixed(2)];
    await this.must([...command, ...limit, ...(form === 'prepare' ? ['--no-embed'] : [])], options);
  }
  /** "Register OAuth clients" in docs/mcp/DEPLOY.md: one User, shared reads and writes to the default source. */
  async new_agents_login(owner: string): Promise<AgentsLogin> {
    const registered = await this.must([
      ...['auth', 'register-client', 'panels-agents', '--grant-types', 'client_credentials'],
      ...['--scopes', 'read,write', '--source', 'default', '--read-shared', 'on'],
      '--member',
      owner,
    ]);
    const [client_id, client_secret] = ['Client ID', 'Client Secret'].map(
      (name) => new RegExp(`${name}: *(gbrain_\\S+)`).exec(registered)?.[1],
    );
    if (!client_id || !client_secret) throw new Error('GBrain gave no login for the agents');
    // All agents share the login, and `request_tools` of one of them could take commands from all.
    await this.must(['auth', 'rescope-client', client_id, '--surface', 'full']);
    return { client_id, client_secret, folder_limits_removed: true };
  }
  async sources(): Promise<readonly GBrainSource[]> {
    const { sources } = JSON.parse(await this.must(['sources', 'list', '--json'])) as {
      sources: GBrainSource[];
    };
    return sources;
  }
  /**
   * The steps of GBrain for a database whose page folder was in another place: "Deliberate topology
   * changes" in docs/architecture/topologies.md. Nothing else of the memory can run now.
   */
  async take_over_pages(): Promise<void> {
    const { root, brain, pages } = this.#access.folder;
    const writer = async (intent: string, args: readonly string[]) => {
      const status = await this.must(['sources', 'writer', 'status', 'default', '--json']);
      const { admin_state } = JSON.parse(status) as { admin_state: string };
      const reviewed = ['--admin-intent', `writer_${intent}`, '--expected-state', admin_state];
      const command = ['sources', 'writer', ...intent.split('_'), ...args, ...reviewed, '--json'];
      return this.must(command);
    };
    await this.must(['auth', 'local-writer', 'register', 'cli', '--json']);
    await writer('deactivate', []);
    const known = await this.sources();
    const old_root = dirname(known.find(({ id }) => id === 'default')!.local_path!);
    for (const { id, local_path } of known) {
      if (local_path === null) continue;
      const path = join(root, relative(old_root, local_path));
      // GBrain keeps files of a mailbox or a repository beside its database, and works without them.
      if (path.startsWith(brain)) {
        await this.must(['sources', 'set-path', id, '--clear']);
        continue;
      }
      await mkdir(path, { recursive: true, mode: 0o700 });
      await this.must(['sources', 'set-path', id, path]);
      await writer('claim', [id, '--path', path]);
    }
    await writer('activate', ['--confirm-quiesced']);
    // The record of the first setup still names the old folder, and a transfer to itself corrects it.
    const prepared = await writer('transfer_prepare', ['default', '--self-transfer']);
    const { owner_epoch, manifest } = JSON.parse(prepared) as Transfer;
    const accepted = ['--expected-epoch', owner_epoch, '--manifest', manifest.digest];
    await writer('transfer_accept', ['default', '--path', pages, ...accepted, '--self-transfer']);
    await writer('activate', ['--confirm-quiesced', '--shared-skills']);
  }
  #start(
    args: readonly string[],
    log: string,
    recorded: RecordedProcesses,
    extra: Environment = {},
  ): ChildProcess {
    const { children, program, folder } = this.#access;
    const child = start_program(
      children,
      [program, ...args],
      { ...this.#environment, ...extra },
      join(folder.logs, log),
    );
    recorded.add(child, program);
    return child;
  }
  start_server(port: number, owner_token: string, recorded: RecordedProcesses): ChildProcess {
    return this.#start(
      [
        'serve',
        '--http',
        '--port',
        String(port),
        '--surface',
        'full',
        '--suppress-bootstrap-token',
        '--fail-fast',
      ],
      'server.log',
      recorded,
      { GBRAIN_ADMIN_BOOTSTRAP_TOKEN: owner_token },
    );
  }
  start_job_worker(recorded: RecordedProcesses): ChildProcess {
    return this.#start(['jobs', 'supervisor', '--json'], 'job-worker.log', recorded);
  }
}
