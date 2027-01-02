import { read_records } from '../../../core/record_stream.ts';
/** A session stays in its native folder until the first switch. Only the machine knows the path. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readdir, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { session_lookup, open_private_file } from './session_lookup.ts';
import {
  SessionContinuityFailed,
  type CopyToolOutput,
  type PreparedSession,
  type SavedSessionFormat,
} from '../../../conversation/backends/contracts.ts';
import type { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import {
  ACCOUNT_ID,
  KEPT_FOLDERS,
  LOGIN_FOLDERS,
  SAVED_SESSIONS,
  missing,
  own_folder,
  type LoginFolders,
} from './index.ts';

async function entries(folder: string) {
  try {
    return await readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
}

async function native_session(home: string, format: SavedSessionFormat) {
  const found: string[] = [];
  async function visit(path: string, depth: number) {
    const directory = format.directories[depth];
    for (const entry of await entries(path)) {
      if (directory) {
        if (entry.isDirectory() && directory.test(entry.name))
          await visit(join(path, entry.name), depth + 1);
      } else if (format.matches(entry.name)) {
        found.push(join(path, entry.name));
      }
    }
  }
  const root = join(home, format.folder);
  const info = await lstat(root).catch((error) => {
    if (missing(error)) return null;
    throw error;
  });
  if (info?.isDirectory()) await visit(root, 0);
  return found;
}

/** Copy one line at a time. A long-running chat can be larger than a JavaScript string. */
async function publish_copy(
  source: string,
  destination: string,
  transcript?: {
    cursor: string;
    format: SavedSessionFormat;
    first_copy: boolean;
    copy_output: CopyToolOutput;
  },
) {
  const input = await open_private_file(source);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    const before = await input.stat();
    const expected = createHash('sha256');
    async function* portable_lines() {
      if (!transcript) {
        for await (const chunk of input.createReadStream({ autoClose: false })) {
          expected.update(chunk);
          yield chunk;
        }
        return;
      }
      const { cursor, format, first_copy, copy_output } = transcript;
      let id: unknown;
      for await (const line of read_records(input.createReadStream({ autoClose: false }))) {
        if (!line.trim()) continue;
        id ??= format.session_id(JSON.parse(line));
        const portable = format.portable_history(line, first_copy);
        if (portable !== null) {
          const updated = format.relocate_output
            ? await format.relocate_output(portable, copy_output)
            : portable;
          const bytes = Buffer.from(updated + '\n');
          expected.update(bytes);
          yield bytes;
        }
      }
      if (id !== cursor) throw new Error('The saved session has a different identity.');
    }
    const output = await open(temporary, 'wx+', 0o600);
    try {
      await output.writeFile(portable_lines());
      await output.sync();
      const actual = createHash('sha256');
      for await (const chunk of output.createReadStream({ start: 0, autoClose: false }))
        actual.update(chunk);
      const after = await input.stat();
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        !actual.digest().equals(expected.digest())
      )
        throw new Error('The saved session changed while it was copied.');
    } finally {
      await output.close();
    }
    await rename(temporary, destination);
  } finally {
    await input.close();
    await rm(temporary, { force: true });
  }
}

async function source_folders(
  executor_root: string,
  folders: LoginFolders,
  program: string,
  previous: string,
) {
  const sources: string[] = [];
  if (previous === program) {
    const home = folders.open(program).home;
    if (home) sources.push(home);
  } else {
    if (!ACCOUNT_ID.test(previous)) throw new Error('Invalid source account.');
    const live = own_folder(executor_root, [LOGIN_FOLDERS, program, previous], { make: false });
    if (live) sources.push(live);
    // Removal already keeps the native transcript directories, including numbered copies.
    const kept = own_folder(executor_root, [KEPT_FOLDERS, program], { make: false });
    if (kept) {
      for (const entry of await entries(kept)) {
        if (
          entry.isDirectory() &&
          (entry.name === previous || entry.name.startsWith(previous + '.'))
        )
          sources.push(join(kept, entry.name));
      }
    }
  }
  return sources;
}
async function original_session(homes: string[], format: SavedSessionFormat) {
  const sources: string[] = [];
  for (const home of homes) sources.push(...(await native_session(home, format)));
  if (sources.length !== 1) throw new Error('Expected exactly one saved session.');
  return sources[0]!;
}

/** An output path from the transcript never chooses the file to read outside this session. */
function copy_outputs(
  homes: string[],
  native: string,
  account: string,
  folder: string,
  cursor: string,
  format: SavedSessionFormat,
): CopyToolOutput {
  const prefix = join(native, format.folder) + '/';
  return async (path) => {
    if (!path.startsWith(prefix)) return path;
    const [project, id, type, name, ...more] = path.slice(prefix.length).split('/');
    if (
      !project ||
      project === '.' ||
      project === '..' ||
      id !== cursor ||
      type !== 'tool-results' ||
      !name ||
      !/^[a-zA-Z0-9_-]+\.(txt|json)$/.test(name) ||
      more.length
    )
      return path;
    const matches: string[] = [];
    for (const home of homes) {
      const dir = own_folder(home, [format.folder, project, id, type], { make: false });
      if (dir && (await entries(dir)).some((entry) => entry.name === name))
        matches.push(join(dir, name));
    }
    if (matches.length !== 1) throw new Error('Missing or ambiguous tool output.');
    const saved = join(own_folder(folder, ['outputs', account], { make: true })!, name);
    await publish_copy(matches[0]!, saved);
    return saved;
  };
}

async function current_session(folder: string, format: SavedSessionFormat) {
  if (!(await entries(folder)).some(({ name }) => name === 'account.json')) return;
  const file = await open_private_file(join(folder, 'account.json'));
  try {
    const { slot, account_id } = JSON.parse(await file.readFile('utf8'));
    if ((slot !== 'a' && slot !== 'b') || !ACCOUNT_ID.test(account_id))
      throw new Error('Invalid saved session.');
    const directory = own_folder(folder, [slot], { make: false });
    const transcripts = directory
      ? (await entries(directory)).filter(({ name }) => format.matches(name))
      : [];
    if (!directory || transcripts.length !== 1)
      throw new Error('Missing or ambiguous saved session.');
    return { account_id, slot, path: join(directory, transcripts[0]!.name) };
  } finally {
    await file.close();
  }
}

export async function prepare_session(
  executor_root: string,
  folders: LoginFolders,
  start: Pick<ResolvedConversationStart, 'backend_key' | 'account_id' | 'previous_account_id'>,
  cursor: string,
  format: SavedSessionFormat,
): Promise<PreparedSession | undefined> {
  const { backend_key: program, previous_account_id: previous } = start;
  const account_id = start.account_id ?? program;
  try {
    if (!ACCOUNT_ID.test(cursor)) throw new Error('Invalid session identifier.');
    const parts = [SAVED_SESSIONS, program, 'shared', format.folder, cursor];
    const existing = own_folder(executor_root, parts, { make: false });
    const discovery = session_lookup(executor_root, folders, program, account_id, cursor, format);
    if (existing) await discovery?.recover(existing);
    const current = existing ? await current_session(existing, format) : undefined;
    const slot = current?.slot === 'a' ? 'b' : 'a';
    if (current?.account_id === account_id) {
      const session = await open_private_file(current.path);
      await session.close();
      // An interrupted start can leave an inactive copy that a usage scan counts twice.
      const inactive = own_folder(existing!, [slot], { make: false });
      if (inactive) await rm(join(inactive, basename(current.path)), { force: true });
      return { path: current.path, lookup: discovery?.expose(existing!, current.path) };
    }
    if (!current && (!previous || previous === account_id)) return undefined;
    const prior = current?.account_id ?? previous!;
    const homes = await source_folders(executor_root, folders, program, prior);
    const source = current?.path ?? (await original_session(homes, format));
    const folder = existing ?? own_folder(executor_root, parts, { make: true })!;
    // The marker names the last successful start until the agent accepts the other copy.
    const path = join(own_folder(folder, [slot], { make: true })!, basename(source));
    const native =
      prior === program
        ? folders.open(program).home!
        : join(executor_root, LOGIN_FOLDERS, program, prior);
    const copy_output = copy_outputs(homes, native, prior, folder, cursor, format);
    await publish_copy(source, path, { cursor, format, first_copy: !current, copy_output });
    let committed = false;
    return {
      path,
      lookup: discovery?.expose(folder, path),
      async discard() {
        if (!committed) await rm(path, { force: true });
      },
      async commit() {
        atomic_write_json(join(folder, 'account.json'), { account_id, slot });
        committed = true;
        if (current) await rm(current.path, { force: true });
      },
    };
  } catch (cause) {
    throw new SessionContinuityFailed(
      'This machine could not verify the saved chat for this account. No message was sent.',
      { cause },
    );
  }
}
