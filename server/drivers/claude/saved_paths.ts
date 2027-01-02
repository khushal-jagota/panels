import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DriverSavedPaths, FolderChange } from '../core/saved_paths.ts';

/**
 * Claude Code keeps the memory of an agent, and its chats, in a folder named after the path where the
 * agent works. It finds an old chat also under another name, but not the memory.
 */
function change_projects(login: string, changes: readonly FolderChange[]): void {
  const projects = join(login, 'projects');
  if (!existsSync(projects)) return;
  const named = (path: string) => path.replace(/[^a-zA-Z0-9]/g, '-');
  for (const { from, to } of changes) {
    // `/a/panels-demo` and a folder beside it, `/a/panels-demo-next`, start with the same name.
    const others = (existsSync(dirname(from)) ? readdirSync(dirname(from)) : [])
      .map((name) => join(dirname(from), name))
      .filter((path) => path !== from && path !== to && named(path).startsWith(named(from) + '-'))
      .map(named);
    const is_at = (name: string, folder: string) =>
      name === folder || name.startsWith(folder + '-');
    for (const name of readdirSync(projects)) {
      if (!is_at(name, named(from)) || others.some((other) => is_at(name, other))) continue;
      const old = join(projects, name);
      const now = join(projects, named(to) + name.slice(named(from).length));
      if (!lstatSync(old).isDirectory()) continue;
      if (!existsSync(now)) {
        renameSync(old, now);
        continue;
      }
      // An agent worked at both places. What is there already stays.
      for (const entry of readdirSync(old))
        if (!existsSync(join(now, entry))) renameSync(join(old, entry), join(now, entry));
      if (!readdirSync(old).length) rmdirSync(old);
    }
  }
}

export const claude_saved_paths: DriverSavedPaths = {
  account_files: ['.claude.json'],
  in_login: { what: 'the memory of the Claude agents', change: change_projects },
  keychain_entries(login) {
    const end = createHash('sha256').update(login.normalize('NFC')).digest('hex').slice(0, 8);
    return [`Claude Code-credentials-${end}`, `Claude Code-${end}`];
  },
};
