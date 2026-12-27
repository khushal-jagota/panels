/**
 * Each conversation has a Hermes home of its own, so it has a background process of its own. The
 * home shares the login, the settings and the programs of the account through links.
 */
import { constants, existsSync, lstatSync, mkdirSync, statSync, symlinkSync } from 'node:fs';
import { copyFile, mkdir, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

/** Hermes writes through these links, also when the account has no such file yet. */
const FILES = [
  '.anthropic_oauth.json',
  '.env',
  '.op.env',
  'SOUL.md',
  'auth.json',
  // Hermes before 1.0 takes the lock beside the link, and two renewals at once can lose a login.
  'auth.lock',
  'config.yaml',
];
const FOLDERS = [
  'bin',
  'hooks',
  'mcp-tokens',
  'memories',
  'plugin-data',
  'plugins',
  'scripts',
  'shared',
  'skill-bundles',
  'skills',
  'skins',
];
/** Hermes binds the key in a settings file to the home that the session began in. */
const POLICY_KEYS = 'gateway.local_policy.v1:*';
const REFERENCE = 'profile-config-v1:';
const COPY_TRIES = 20;

export function share_account(account: string, chat: string): void {
  const link = (name: string) => {
    if (lstatSync(join(chat, name), { throwIfNoEntry: false }) === undefined)
      symlinkSync(join(account, name), join(chat, name));
  };
  for (const name of FOLDERS) mkdirSync(join(account, name), { recursive: true, mode: 0o700 });
  for (const name of [...FILES, ...FOLDERS]) link(name);
}

/** It opens nothing at `path`, because even a read by SQLite can change files there. */
export async function copy_session_store(path: string, target: string): Promise<boolean> {
  const wal = path + '-wal';
  const revision = () =>
    [path, wal].map((file) => {
      const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
      return stat && { inode: stat.ino, changed: stat.ctimeNs, size: stat.size };
    });
  const before = revision();
  await copyFile(path, target, constants.COPYFILE_FICLONE);
  await rm(target + '-wal', { force: true });
  if (before[1]?.size) await copyFile(wal, target + '-wal', constants.COPYFILE_FICLONE);
  return isDeepStrictEqual(before, revision());
}

function name_new_home(store: string, before: string, now: string): void {
  const db = new DatabaseSync(store);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'state_meta'").get()) return;
    const change = db.prepare('UPDATE state_meta SET value = ? WHERE key = ?');
    const rows = db.prepare('SELECT key, value FROM state_meta WHERE key GLOB ?').all(POLICY_KEYS);
    for (const { key, value } of rows as { key: string; value: string }[]) {
      const saved = JSON.parse(value);
      const reference = saved.policy?.config_secret_ref;
      if (typeof reference !== 'string' || !reference.startsWith(REFERENCE)) continue;
      const source = JSON.parse(reference.slice(REFERENCE.length));
      if (source.home !== before || source.profile !== before) continue;
      saved.policy.config_secret_ref =
        REFERENCE + JSON.stringify({ ...source, home: now, profile: now });
      change.run(JSON.stringify(saved), key);
    }
  } finally {
    db.close();
  }
}

/** A conversation that began in the home of the account. The account keeps its session too. */
export async function bring_sessions(account: string, chat: string): Promise<void> {
  const target = join(chat, 'state.db');
  const source = join(account, 'state.db');
  if (existsSync(target) || !existsSync(source)) return;
  // A copy that did not finish must not look like the session store of this home.
  const scratch = join(chat, 'copy-of-sessions');
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { mode: 0o700 });
  try {
    const copy = join(scratch, 'state.db');
    let tries = 1;
    while (!(await copy_session_store(source, copy))) {
      if (++tries > COPY_TRIES) return;
      await pause(250);
    }
    name_new_home(copy, await realpath(account), await realpath(chat));
    await rename(copy, target);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
