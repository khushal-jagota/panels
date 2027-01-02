/** An agent that works while the home moves to its new folder, and what a page shows in that time. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { DEFAULT_BACKEND_INSTANCE_ID } from '../../../drivers/built_in.ts';

interface Work {
  readonly name: string;
  readonly conversation_id: string;
  /** How many times the agent got a message for this work. */
  starts(): Promise<number>;
}
type Place = { readonly base: string; readonly url: string };

async function call(url: string, body?: unknown) {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  assert.ok(response.ok, `${new URL(url).pathname}: ${response.status}: ${text}`);
  return JSON.parse(text);
}
async function received({ base }: Place, name: string): Promise<number> {
  const messages = (await readFile(join(base, 'codex-transcript.jsonl'), 'utf8'))
    .split('\n')
    .filter((line) => line.includes('"turn/start"'))
    .map((line) => JSON.parse(line).params);
  const first = messages.find(({ input }) => JSON.stringify(input).includes(`[CASE:work-${name}]`));
  return first ? messages.filter(({ threadId }) => threadId === first.threadId).length : 0;
}
async function begun(place: Place, name: string, conversation_id: string): Promise<Work> {
  const work = { name, conversation_id, starts: () => received(place, name) };
  const until = performance.now() + 60_000;
  while ((await work.starts()) === 0) {
    assert.ok(performance.now() < until, `The agent did not begin ${name}`);
    await delay(200);
  }
  return work;
}
const message = (name: string) => ({
  content: [{ piece: 'text', text: `[CASE:work-${name}] Work until the file is there.` }],
  sender_label: 'Owner',
  sender_message_id: 'work-' + name,
});
/** Regular Staff resumes the work of a Manager after its computer stopped. */
export async function manager_works(place: Place, name: string): Promise<Work> {
  const { id } = await call(place.url + '/api/managers', {
    title: 'Work ' + name,
    employee_backend: DEFAULT_BACKEND_INSTANCE_ID,
    employee_launch_model: 'TEST',
  });
  const sent = await call(`${place.url}/api/managers/${id}/conversation/send`, message(name));
  return begun(place, name, sent.conversation_id);
}
export async function joined_computer_works(
  place: Place,
  name: string,
  machine_id: string,
  workspace_folder: string,
): Promise<Work> {
  const conversation_id = 'work-' + randomUUID();
  const conversations = place.url + '/api/conversation/conversations';
  await call(conversations, {
    conversation_id,
    backend_key: DEFAULT_BACKEND_INSTANCE_ID,
    account_id: DEFAULT_BACKEND_INSTANCE_ID,
    model: 'TEST',
    workspace_folder,
    machine_id,
  });
  await call(`${conversations}/${conversation_id}/send`, message(name));
  return begun(place, name, conversation_id);
}
export const let_work_end = ({ base }: Place, { name }: Work) =>
  writeFile(join(base, `codex-transcript.jsonl.end-${name}`), '');

/** `starts`: one message, and one more if Regular Staff had to resume the work. */
export async function check_work_ended(place: Place, work: Work, starts: number): Promise<void> {
  const conversation = `${place.url}/api/conversation/conversations/${work.conversation_id}`;
  const until = performance.now() + 180_000;
  for (;;) {
    const ends = async () =>
      (await call(conversation + '/history?limit=100')).events.filter(
        ({ kind }: { kind: string }) => kind === 'turn_ended',
      );
    const seen = await Promise.all([call(conversation), ends()]).catch(() => null);
    const completed = seen?.[1].filter(
      ({ payload }: { payload: { ending: string } }) => payload.ending === 'completed',
    ).length;
    if (seen && !seen[0].is_running && completed) {
      assert.equal(completed, 1, `${work.name} ended more than one time`);
      assert.equal(await work.starts(), starts, `The agent began ${work.name} too often`);
      return;
    }
    assert.ok(performance.now() < until, `${work.name} did not end: ${JSON.stringify(seen)}`);
    await delay(1_000);
  }
}

export interface PageState {
  readonly at: string;
  readonly cover: string | null;
  readonly card: string | null;
  readonly words: string;
}
/** Each change of the update cover and of the card in the sidebar, also after the page loads again. */
export async function watch_update(page: Page): Promise<PageState[]> {
  const states: PageState[] = [];
  await page.exposeFunction('update_state_changed', (state: PageState) => states.push(state));
  const watch = () => {
    let last = '';
    const read = () => {
      const cover = document.querySelector('[data-update-cover][open]');
      const card = document.querySelector('[data-shell-status] .status-card');
      const state = {
        cover: cover?.getAttribute('data-update-phase') ?? null,
        card: card?.getAttribute('data-status-state') ?? null,
        words: ((cover ?? card) as HTMLElement | null)?.innerText.slice(0, 200) ?? '',
      };
      if (JSON.stringify(state) === last) return;
      last = JSON.stringify(state);
      void (globalThis as unknown as Record<string, (state: unknown) => unknown>)
        .update_state_changed!({ at: new Date().toISOString(), ...state });
    };
    setInterval(read, 100);
  };
  await page.addInitScript(watch);
  await page.evaluate(watch);
  return states;
}

export const home_move_list = (folder: string) => join(folder + '.move', 'move.json');
export async function home_move_ends(
  folder: string,
  minutes: number,
  during?: () => Promise<void>,
) {
  const until = performance.now() + minutes * 60_000;
  const list = home_move_list(folder);
  for (;;) {
    const record = existsSync(list) ? JSON.parse(await readFile(list, 'utf8')) : null;
    if (record?.result) {
      const text = await readFile(join(folder + '.move', 'report.txt'), 'utf8');
      return { result: String(record.result), text };
    }
    assert.ok(performance.now() < until, 'The home did not end its move');
    await during?.();
    await delay(1_000);
  }
}
