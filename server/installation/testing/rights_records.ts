/** Test branch only. The records that macOS writes when a person allows something, on a throwaway Mac at GitHub. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import BetterSqlite3 from 'better-sqlite3';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const RECORDS = join(homedir(), 'Library/Application Support/com.apple.TCC/TCC.db');
const quiet = (file: string, ...args: string[]) => {
  const r = spawnSync(file, args, { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, text: (r.stdout + r.stderr).trim() };
};
const sql = (text: string) => quiet('/usr/bin/sudo', '/usr/bin/sqlite3', RECORDS, text);
export const contact_records = () =>
  sql(
    "select client,auth_value from access where service='kTCCServiceAddressBook' and (client like 'com.panels%' or client like 'com.regularstaff%') order by 1",
  ).text.split('\n');
export const signature = (bundle: string) =>
  quiet('/usr/bin/codesign', '-d', '--verbose=2', '-r-', bundle)
    .text.split('\n')
    .filter((line) =>
      /^(Identifier|Authority|TeamIdentifier|Signature|# designated|designated)/.test(line),
    );
/** The ID of the program, and the signing rule of the program. */
export async function allow_contacts(bundle: string) {
  const id = quiet(
    '/usr/bin/plutil',
    '-extract',
    'CFBundleIdentifier',
    'raw',
    join(bundle, 'Contents/Info.plist'),
  ).text;
  // The public helper has our signature and the build of this test has none, so the rule is the ID
  // alone. The real rule was part of the run with our certificate.
  const rule = `identifier "${id}"`;
  const file = join(tmpdir(), `rule-${process.pid}.bin`);
  assert.equal(spawnSync('/usr/bin/csreq', ['-r-', '-b', file], { input: rule }).status, 0);
  const hex = execFileSync('/usr/bin/xxd', ['-p', file], { encoding: 'utf8' }).replaceAll('\n', '');
  const r = sql(
    `insert or replace into access(service,client,client_type,auth_value,auth_reason,auth_version,csreq,policy_id,indirect_object_identifier_type,indirect_object_identifier,indirect_object_code_identity,flags,last_modified) values('kTCCServiceAddressBook','${id}',0,2,3,1,X'${hex}',NULL,NULL,'UNUSED',NULL,0,strftime('%s','now'))`,
  );
  assert.equal(r.code, 0, r.text);
  quiet('/usr/bin/sudo', '/usr/bin/killall', 'tccd');
  await delay(2000);
  return { id, rule };
}
/** An invented Messages database. The people do not exist. */
export function invented_messages() {
  const folder = join(homedir(), 'Library/Messages');
  const path = join(folder, 'chat.db');
  if (existsSync(path)) return 'the Mac has one';
  mkdirSync(folder, { recursive: true });
  const db = new BetterSqlite3(path);
  db.exec(`CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT NOT NULL, service TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE NOT NULL, style INTEGER, chat_identifier TEXT, service_name TEXT, display_name TEXT);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE NOT NULL, text TEXT, handle_id INTEGER, date INTEGER, is_from_me INTEGER DEFAULT 0);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);`);
  db.close();
  return 'made';
}
