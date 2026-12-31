/** What a person has in an installed home beside its first conversation: a file beside each service
 * with an old setting name, a schedule, and a conversation that goes on. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createDatabase } from '../../../core/database/index.ts';
import { unit_directory } from '../../../installation/service_definition.ts';

const systemctl = async (...args: string[]) =>
  (await promisify(execFile)('/usr/bin/systemctl', ['--user', ...args])).stdout;
const beside = (unit: string) => join(unit_directory(homedir()), unit + '.d', 'person.conf');
const written = '# My own line.\n[Service]\nEnvironment="PLAN_MY_OWN_NOTE=100%% mine" OTHER=1\n';

const schedule_name = 'Read the news';
async function schedules(url: string) {
  const response = await fetch(url + '/api/schedules', { signal: AbortSignal.timeout(10_000) });
  assert.ok(response.ok, await response.clone().text());
  const found = JSON.stringify(await response.json());
  const at = found.indexOf(`"name":"${schedule_name}"`);
  return { listed: at !== -1, due: found.includes('4102477200') };
}

export async function add_as_a_person(url: string, database: string, units: string[]) {
  if (process.platform === 'linux') {
    for (const unit of units) {
      await mkdir(join(beside(unit), '..'), { recursive: true });
      await writeFile(beside(unit), written, { flag: 'wx' });
    }
    await systemctl('daemon-reload');
  }
  const db = createDatabase(database);
  try {
    db.write((tx) =>
      tx.run(
        `INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,next_at,note,ticket)
         VALUES(?,'chief','chief',?,?,4102477200,'Read it.',NULL)`,
        [
          randomUUID(),
          schedule_name,
          JSON.stringify({ zone: 'UTC', times: ['09:00'], repeat: { once: '2100-01-01' } }),
        ],
      ),
    );
  } finally {
    db.close();
  }
  assert.deepEqual(await schedules(url), { listed: true, due: true });
}

/** `former` are the units that an update gave a new name. */
export async function check_what_a_person_added(
  url: string,
  units: string[],
  updated: boolean,
  former: string[] = [],
) {
  assert.deepEqual(await schedules(url), { listed: true, due: true });
  if (process.platform !== 'linux') return;
  for (const unit of units) await check_file_beside(unit, updated);
  for (const unit of former) assert.equal(existsSync(beside(unit)), false, unit);
}
/** The update of a home, and the update of a joined machine, each change their own file. */
export async function check_file_beside(unit: string, updated: boolean) {
  const now = await readFile(beside(unit), 'utf8');
  if (!updated) return assert.equal(now, written, unit);
  // The person's own lines stay, and the setting stands there under its new name too.
  for (const line of written.trimEnd().split('\n')) assert.ok(now.includes(line), unit);
  const environment = await systemctl('show', unit, '--property=Environment', '--value');
  for (const name of ['PLAN_MY_OWN_NOTE', 'REGULAR_STAFF_MY_OWN_NOTE'])
    assert.ok(environment.includes(name + '=100% mine'), `${unit} lost ${name}`);
}

/** Sends one more message into a conversation from before the update. */
export async function conversation_goes_on(url: string, conversation_id: string, reply: string) {
  const address = `${url}/api/conversation/conversations/${conversation_id}`;
  const read = async (path: string) => {
    const response = await fetch(address + path, { signal: AbortSignal.timeout(10_000) });
    assert.ok(response.ok, await response.clone().text());
    return await response.json();
  };
  const events = async (): Promise<{ sequence: number; kind: string; payload: any }[]> =>
    (await read('/history?limit=100')).events;
  const last = (await events()).at(-1)!.sequence;
  const sent = await fetch(address + '/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: [{ piece: 'text', text: 'Go on after the update.' }],
      sender_label: 'Owner',
      sender_message_id: 'after-update',
    }),
    signal: AbortSignal.timeout(60_000),
  });
  assert.ok(sent.ok, await sent.clone().text());
  for (const until = performance.now() + 60_000; ; await delay(500)) {
    const later = (await events()).filter(({ sequence }) => sequence > last);
    const end = later.find(({ kind }) => kind === 'turn_ended');
    if (end) {
      assert.equal(end.payload.ending, 'completed');
      assert.ok(JSON.stringify(later).includes(reply), 'The old conversation gave no reply');
      return;
    }
    assert.ok(performance.now() < until, 'The old conversation did not go on after the update');
  }
}
