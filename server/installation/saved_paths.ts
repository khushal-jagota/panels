/**
 * Paths of our folders that other programs saved. After a folder moved, each one gets the new path:
 * first the link at the old name still leads there, and a later version takes the link away.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { replace_existing_text } from '../environments/updates/attempts.ts';

export interface NameChange {
  readonly from: string;
  readonly to: string;
}

/** Only the whole folder name: `/a/Panels` is not in `/a/PanelsHome` or in `/b/a/Panels`. */
export function with_exact_paths(text: string, changes: readonly NameChange[]): string {
  return changes.reduce(
    (result, { from, to }) =>
      result.replace(
        new RegExp(
          `(?<![\\w.~/-])${from.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\w-]|\\.\\w)`,
          'g',
        ),
        () => to,
      ),
    text,
  );
}

/** Codex finds a chat only at the path in this record. Its own files need no change. */
export function change_codex_records(codex_home: string, changes: readonly NameChange[]): number {
  let changed = 0;
  const names = existsSync(codex_home) ? readdirSync(codex_home) : [];
  for (const name of names.filter((name) => /^state_\d+\.sqlite$/.test(name))) {
    const records = new DatabaseSync(join(codex_home, name), { timeout: 10_000 });
    try {
      const columns = records.prepare("SELECT name FROM pragma_table_info('threads')").all();
      for (const column of ['rollout_path', 'cwd'].filter((want) =>
        columns.some((has) => has.name === want),
      ))
        for (const { from, to } of changes)
          changed += Number(
            records
              .prepare(
                `UPDATE threads SET ${column}=? || substr(${column}, length(?)+1)
                 WHERE ${column}=? OR substr(${column},1,length(?)+1)=? || '/'`,
              )
              .run(to, from, from, from, from).changes,
          );
    } finally {
      records.close();
    }
  }
  return changed;
}

/** What Claude Code and Codex know of a folder, for example that the person trusts it. */
const FILES_OF_PROGRAMS = ['.claude.json', '.codex/config.toml'];
/** Keeps the first copy of each file in `copies`, for the person and for the way back. */
export function change_program_files(
  account_home: string,
  changes: readonly NameChange[],
  copies: string,
): string[] {
  return FILES_OF_PROGRAMS.filter((name) => {
    const path = join(account_home, name);
    if (!existsSync(path)) return false;
    const text = readFileSync(path, 'utf8');
    const changed = with_exact_paths(text, changes);
    if (changed === text) return false;
    mkdirSync(copies, { recursive: true, mode: 0o700 });
    const copy = join(copies, basename(name));
    if (!existsSync(copy)) copyFileSync(path, copy);
    // The file can be a link into a folder where the person keeps such files.
    replace_existing_text(realpathSync(path), changed);
    return true;
  });
}
