/**
 * The home of a Manager or of The Boss that leaves this machine. The server asks for the list, and
 * then for the files that it does not have. The home itself never changes here.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rm,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { observe_promise } from '../../../core/promise_observer.ts';
import { name_list, SHOWN_NAMES } from '../../../files/logic/name_list.ts';
import type {
  HomeEntry,
  HomeList,
  HomeMoveAnswer,
  HomeMoveQuestion,
  WorkMoveSourceResult,
} from '../../wire.generated.ts';
import { ARRIVAL_NAMES } from '../../logic/arrival_names.ts';
import { ExecutorValidationError } from '../../protocol_errors.ts';
import {
  FILE_MODIFIED_WINDOW_NS,
  MAX_ARTIFACT_UPLOADS,
  MOVE_FILES_SENT_LIMIT_SECONDS,
  TICKET_FILES_FREE_BYTES,
} from '../configuration.ts';
import { error_code, same_version, version } from '../file_metadata.ts';
import type { FileVersion } from '../file_metadata.ts';
import type { FilesService } from '../files.ts';
import type { MachineFileTransport } from './files.ts';
import { refused, with_attempts } from './attempts.ts';

const READ_ATTEMPTS = 3;
const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
/** The file is not the listed one now, so another try cannot send it. */
const changed = (error: unknown) => absent(error) || error instanceof ExecutorValidationError;
interface Digest {
  readonly version: FileVersion;
  readonly sha256: string;
  readonly byte_count: number;
}
interface Job {
  readonly id: string;
  readonly stop: AbortController;
  readonly done: Promise<HomeMoveAnswer>;
}
interface HomeDeparturesOptions {
  readonly files: Pick<FilesService, 'file_digest'>;
  readonly transfer: Pick<MachineFileTransport, 'upload_ticket_file' | 'list_missing_home_files'>;
  /** Holds the list while it goes to the server. */
  readonly list_folder: string;
  /** Remembers the last list of each home that went away whole. */
  readonly departed_folder: string;
  readonly warn: (message: string) => void;
}
function home_list_text(entries: readonly HomeEntry[]) {
  const text = Buffer.from(entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  return {
    text,
    sha256: createHash('sha256').update(text).digest('hex'),
    byte_count: text.length,
  };
}
export class HomeDepartures {
  private readonly options: HomeDeparturesOptions;
  /** The last job of each home. The server asks again while a job runs. */
  private readonly jobs = new Map<string, Job>();
  private readonly lists = new Map<string, HomeList>();
  /** The second pass reads only the files that changed. */
  private readonly digests = new Map<string, Map<string, Digest>>();

  constructor(options: HomeDeparturesOptions) {
    this.options = options;
  }
  async answer(
    owner_id: string,
    folder: string,
    question: HomeMoveQuestion,
  ): Promise<WorkMoveSourceResult> {
    const id = `${question.step}:${question.job_id}`;
    let job = this.jobs.get(owner_id);
    if (job?.id !== id) {
      const earlier = job;
      earlier?.stop.abort(new Error('A newer move of this home replaced this one'));
      const stop = new AbortController();
      const done = (earlier?.done ?? Promise.resolve())
        .catch(() => {})
        .then(() => this.run(owner_id, folder, question, stop.signal));
      job = { id, stop, done };
      this.jobs.set(owner_id, job);
    }
    const proof = { published_branch: null, published_revision: null };
    try {
      const result = await observe_promise(job.done, MOVE_FILES_SENT_LIMIT_SECONDS * 1000);
      if (result.completed) return { proof, error: null, home: result.value };
      return {
        proof: null,
        error: 'The machine still reads and sends the home. Try the move again later.',
        files_sending: true,
      };
    } catch (error) {
      return { proof: null, error: error instanceof Error ? error.message : String(error) };
    }
  }
  private departed_path(owner_id: string): string {
    return join(this.options.departed_folder, owner_id);
  }
  /** True while the folder is exactly the home that went to another machine. */
  async has_departed(owner_id: string, folder: string, signal: AbortSignal): Promise<boolean> {
    const departed = await readFile(this.departed_path(owner_id), 'utf8').catch(() => null);
    if (departed === null) return false;
    const { entries } = await this.read(owner_id, folder, false, signal);
    return home_list_text(entries).sha256 === departed;
  }
  async stop(): Promise<void> {
    for (const { stop } of this.jobs.values()) stop.abort();
  }
  async settled(): Promise<void> {
    await Promise.allSettled([...this.jobs.values()].map(({ done }) => done));
  }
  private async run(
    owner_id: string,
    folder: string,
    { step, after_stop = false }: HomeMoveQuestion,
    signal: AbortSignal,
  ): Promise<HomeMoveAnswer> {
    signal.throwIfAborted();
    if (step === 'place') return { place: await describe_place(folder) };
    if (step === 'list') return this.list(owner_id, folder, after_stop, signal);
    await this.send(owner_id, folder, after_stop, signal);
    if (after_stop) {
      this.digests.delete(owner_id);
      await mkdir(this.options.departed_folder, { recursive: true });
      await writeFile(this.departed_path(owner_id), this.lists.get(owner_id)!.sha256);
    }
    return {};
  }
  private async list(
    owner_id: string,
    folder: string,
    after_stop: boolean,
    signal: AbortSignal,
  ): Promise<HomeMoveAnswer> {
    const root = await lstat(folder).catch((error: unknown) => {
      if (absent(error)) return null;
      throw error;
    });
    if (root === null) return { folder };
    if (!root.isDirectory()) throw new Error(`The home "${folder}" is not an ordinary folder.`);
    const { entries, special } = await this.read(owner_id, folder, after_stop, signal);
    const list = await this.send_list(owner_id, entries, signal);
    this.lists.set(owner_id, list);
    return {
      list,
      folder,
      ...(special.length
        ? { special_files: special.slice(0, SHOWN_NAMES), special_files_count: special.length }
        : {}),
    };
  }
  private async read(
    owner_id: string,
    folder: string,
    after_stop: boolean,
    signal: AbortSignal,
  ): Promise<{ entries: HomeEntry[]; special: string[] }> {
    const known = this.digests.get(owner_id) ?? new Map<string, Digest>();
    const digests = new Map<string, Digest>();
    const entries: HomeEntry[] = [];
    const special: string[] = [];
    const unreadable: string[] = [];
    const changing: string[] = [];
    const read = async (relative_path: string): Promise<void> => {
      const path = join(folder, relative_path);
      const info = await lstat(path, { bigint: true });
      const metadata = {
        relative_path,
        mode: Number(info.mode) & 0o777,
        modified_us: Number(info.mtimeNs / 1000n),
      };
      if (info.isDirectory()) {
        // The new machine must be able to write in each folder.
        entries.push({ ...metadata, kind: 'folder', mode: metadata.mode | 0o700 });
        for (const name of (await readdir(path)).sort())
          if (relative_path !== '' || !ARRIVAL_NAMES.includes(name))
            await visit(relative_path ? `${relative_path}/${name}` : name);
      } else if (info.isSymbolicLink())
        entries.push({ ...metadata, kind: 'link', target: await readlink(path) });
      else if (!info.isFile()) special.push(relative_path);
      else {
        const digest = await this.digest(path, known.get(relative_path));
        if (digest === null) return void changing.push(relative_path);
        digests.set(relative_path, digest);
        const { sha256, byte_count } = digest;
        entries.push({
          ...metadata,
          kind: 'file',
          modified_us: Number(digest.version[3] / 1000n),
          sha256,
          byte_count,
        });
      }
    };
    const visit = async (relative_path: string): Promise<void> => {
      signal.throwIfAborted();
      try {
        await read(relative_path);
      } catch (error) {
        // Node cannot name a file whose name is not Unicode text, so it looks absent.
        if (absent(error) && !relative_path.includes('\ufffd')) return;
        if (
          !absent(error) &&
          error_code(error) === undefined &&
          !(error instanceof ExecutorValidationError)
        )
          throw error;
        unreadable.push(relative_path);
      }
    };
    for (const name of (await readdir(folder)).sort())
      if (!ARRIVAL_NAMES.includes(name)) await visit(name);
    this.digests.set(owner_id, digests);
    if (unreadable.length)
      throw new Error(
        `This machine cannot read these files of the home: ${name_list(unreadable)}. Correct their rights or names, or remove them. Then move again.`,
      );
    // While the agent works, the list after the stop still decides.
    if (after_stop && changing.length)
      throw new Error(
        `Something still writes to these files of the home: ${name_list(changing)}. Move again.`,
      );
    return { entries, special };
  }
  /** Null when the file changes under each try, so its bytes can be a mixture. */
  private async digest(path: string, known: Digest | undefined): Promise<Digest | null> {
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      const before = version(await lstat(path, { bigint: true }));
      // A file written this recently can change again without a new date.
      const settled = BigInt(Date.now()) * 1_000_000n - before[4] > BigInt(FILE_MODIFIED_WINDOW_NS);
      if (settled && known && same_version(before, known.version)) return known;
      const [sha256, byte_count] = await this.options.files.file_digest(path);
      if (same_version(before, version(await lstat(path, { bigint: true }))))
        return { version: before, sha256, byte_count };
    }
    return null;
  }
  private async send_list(
    owner_id: string,
    entries: readonly HomeEntry[],
    signal: AbortSignal,
  ): Promise<HomeList> {
    const { text, ...list } = home_list_text(entries);
    await mkdir(this.options.list_folder, { recursive: true });
    const path = join(this.options.list_folder, `home-list-${randomUUID()}`);
    try {
      await writeFile(path, text, { mode: 0o600 });
      await this.upload(owner_id, 'the list of the home', list, path, signal);
    } finally {
      await rm(path, { force: true });
    }
    return list;
  }
  private upload(
    owner_id: string,
    relative_path: string,
    { sha256, byte_count }: HomeList,
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    return with_attempts(
      () =>
        this.options.transfer.upload_ticket_file(
          { scope: 'home', owner_id, relative_path, sha256, byte_count },
          path,
          signal,
        ),
      signal,
      (error) => this.options.warn(`File of a moving home not sent owner=${owner_id}: ${error}`),
      (error) => refused(error) || changed(error),
    );
  }
  private async send(
    owner_id: string,
    folder: string,
    after_stop: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const list = this.lists.get(owner_id);
    if (list === undefined) throw new Error('This machine lost the list of the home. Move again.');
    const missing = (
      await this.options.transfer.list_missing_home_files(owner_id, list, signal)
    ).values();
    const send = async (): Promise<void> => {
      for (const file of missing) {
        signal.throwIfAborted();
        try {
          await this.upload(
            owner_id,
            file.relative_path,
            file,
            join(folder, file.relative_path),
            signal,
          );
        } catch (error) {
          signal.throwIfAborted();
          // The agent still works, so the file can be another one now. The last pass sends it.
          if (!after_stop && changed(error)) continue;
          throw new Error(
            `The machine could not send "${file.relative_path}". Move again. ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
        }
      }
    };
    const results = await Promise.allSettled(Array.from({ length: MAX_ARTIFACT_UPLOADS }, send));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}
/** What decides if a home can exist here. It is tried in a folder beside the homes. */
async function describe_place(folder: string): Promise<NonNullable<HomeMoveAnswer['place']>> {
  const homes = dirname(folder);
  await mkdir(homes, { recursive: true });
  const probe = await mkdtemp(join(homes, '.home-probe-'));
  try {
    const exists = (name: string) =>
      lstat(join(probe, name)).then(
        () => true,
        () => false,
      );
    await (await open(join(probe, 'a'), 'w')).close();
    await (await open(join(probe, '\u00e9'), 'w')).close();
    const disk = await statfs(homes);
    return {
      folder,
      free_bytes: disk.bavail * disk.bsize - TICKET_FILES_FREE_BYTES,
      path_limit: process.platform === 'darwin' ? 1023 : 4095,
      ignores_case: await exists('A'),
      ignores_unicode_form: await exists('e\u0301'),
    };
  } finally {
    await rm(probe, { recursive: true, force: true });
  }
}
