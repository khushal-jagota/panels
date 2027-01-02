import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DriverSavedPaths, FolderChange } from '../core/saved_paths.ts';

/** Codex finds a chat only at the path in this record. Its own files need no change. */
function change_records(codex_home: string, changes: readonly FolderChange[]): void {
  const names = existsSync(codex_home) ? readdirSync(codex_home) : [];
  for (const name of names.filter((name) => /^state_\d+\.sqlite$/.test(name))) {
    const records = new DatabaseSync(join(codex_home, name), { timeout: 10_000 });
    try {
      const columns = records.prepare("SELECT name FROM pragma_table_info('threads')").all();
      for (const column of ['rollout_path', 'cwd'].filter((want) =>
        columns.some((has) => has.name === want),
      ))
        for (const { from, to } of changes)
          records
            .prepare(
              `UPDATE threads SET ${column}=? || substr(${column}, length(?)+1)
                 WHERE ${column}=? OR substr(${column},1,length(?)+1)=? || '/'`,
            )
            .run(to, from, from, from, from);
    } finally {
      records.close();
    }
  }
}

export const codex_saved_paths: DriverSavedPaths = {
  account_files: ['.codex/config.toml'],
  in_login: { what: 'the list of the Codex chats', change: change_records },
};
