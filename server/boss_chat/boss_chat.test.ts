/** The shared part with a place that keeps texts in a list, and the real conversations and door. */
import { rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import {
  message_content_text,
  MessageText,
  text_message_content,
} from '../conversation/message_content.ts';
import { conversation_event_payload_from_canonical_json } from '../conversation/record/codec.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import {
  AgentMessageEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptEventPayload,
  type ConversationEventPayload,
} from '../conversation/events.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { send_message } from '../message_delivery/service.ts';
import {
  configure_conversation_start,
  reset_agent_conversation,
} from '../runtime/conversation_start.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { crashed_copy, fixture_path } from '../tests/ticket_fixture.ts';
import { current_conversation } from './data.ts';
import type { AppControls } from './app.ts';
import { one } from './content.ts';
import { BossChat } from './index.ts';
import { FileNotLoaded } from './place.ts';
import type {
  CardButton,
  FormValues,
  Place,
  PlaceCard,
  PlaceFile,
  PlaceMessage,
  Saved,
} from './place.ts';

const START = 1_783_166_400;
const NOT_REACHED = 'This message did not reach The Boss.';
const NOT_SURE = 'I do not know if The Boss got this message.';

/** Keeps each text one time for its ID, as a real place does. `stuck` holds the next posts. */
class ListPlace implements Place {
  readonly texts = new Map<string, string>();
  readonly files: string[] = [];
  readonly cards: (PlaceCard & { result?: string })[] = [];
  readonly saved: Saved;
  line: Parameters<Place['open']>[0] | null = null;
  stuck = false;
  private end_post: ((error: Error) => void) | null = null;
  constructor(saved: Saved) {
    this.saved = saved;
  }
  open(from: Parameters<Place['open']>[0]) {
    this.line = from;
  }
  async post(id: string, text: string, files: readonly PlaceFile[]) {
    await this.wait_while_stuck();
    this.texts.set(id, text);
    for (const file of files) this.files.push(await read_file(file));
  }
  async show(card: PlaceCard) {
    await this.wait_while_stuck();
    this.cards.push(card);
    return String(this.cards.length - 1);
  }
  async change(handle: string, result: string, buttons: readonly CardButton[]) {
    Object.assign(this.cards[Number(handle)]!, { result, buttons });
  }
  private async wait_while_stuck() {
    if (this.stuck)
      await new Promise<void>((_, reject) => {
        this.end_post = reject;
      });
  }
  async close() {
    this.line = null;
    this.end_post?.(new Error('closed'));
  }
  get list() {
    return [...this.texts.values()];
  }
  /** Finds a card by a part of its text, newest first. */
  card(part: string) {
    const found = this.cards.findLast(({ text }) => text.includes(part));
    if (!found) throw new Error(`No card with ${part}`);
    return found;
  }
  labels = (part: string) => this.card(part).buttons.map(({ label }) => label);
  press(card: PlaceCard, label: string, values: FormValues | null = null) {
    const { id } = card.buttons.find((button) => button.label === label)!;
    return this.line!.press({ card_id: card.id, button_id: id, values });
  }
}
async function read_file({ name, load }: PlaceFile): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const part of (await load()).bytes) parts.push(part);
  return `${name}: ${Buffer.concat(parts).toString()}`;
}
const file = (name: string, bytes: string): PlaceFile => ({
  name,
  load: async () => ({ byte_count: bytes.length, bytes: one(Buffer.from(bytes)) }),
});

const APP = {
  programs: async () => [
    {
      ...{ backend_key: 'claude', account_id: 'acc_2', name: 'Claude, Second' },
      ...{ models: [{ model_id: 'other', display_name: 'Other' }], efforts: ['high'] },
      default_model_id: null,
    },
  ],
  program_name: (key: string) => key,
  transcribe: async () => 'spoken words',
} as unknown as AppControls;

function home(options: { restart_of?: Database; restored_at?: number } = {}) {
  const changes = new ChangeSignal();
  const time = { now: START };
  const gate_file = { path: '' };
  const clock = { nowUnix: () => time.now, now: () => new Date(time.now * 1000) };
  const f = setup({
    restart_of: options.restart_of,
    database: { onChange: () => changes.emit() },
    record: { integer_now: () => Math.floor(time.now) },
    core: { unix_time_now: () => time.now },
    binds_session_cursor: true,
  });
  const { core, database } = f;
  configure_conversation_start(database, {
    db_path: fixture_path(database),
    workspace_root: dirname(fixture_path(database)),
  });
  gate_file.path = fixture_path(database) + '.pause';
  const gate = new WriteAdmission(gate_file.path);
  Object.defineProperty(core, 'write_admission', { value: gate });
  let place!: ListPlace;
  const chat = new BossChat(
    {
      ...{ database, core, changes, clock: clock as never },
      ...{ db_path: fixture_path(database), origin: 'https://home.test' },
      ...{ connections: {} as never, keys: {} as never, saved_keys: {} as never, app: APP },
    },
    [
      {
        ...{ id: 'list', name: 'List', command_prefix: '/' },
        make: (saved) => (place = new ListPlace(saved)),
      },
    ],
  );
  chat.start(options.restored_at ?? null);
  const step = () => (time.now += 10);
  const prompts = () =>
    database.read((sql) =>
      sql
        .all<{ payload: string }>(
          "SELECT payload FROM conversation_events WHERE kind='prompt' ORDER BY rowid",
        )
        .map(
          ({ payload }) =>
            conversation_event_payload_from_canonical_json('prompt', payload) as PromptEventPayload,
        ),
    );
  return {
    ...f,
    chat,
    changes,
    gate,
    gate_file,
    place,
    time,
    /** The User writes in the place. */
    async place_says(text: string, id = `list:${text}`, more: Partial<PlaceMessage> = {}) {
      step();
      await vi.waitFor(() => expect(place.line).not.toBeNull());
      const answer = await place.line!.take({ id, text, written_at: time.now, ...more });
      await vi.waitFor(() =>
        expect(
          database.read((sql) =>
            sql.get(
              "SELECT 1 FROM messages WHERE state IN ('waiting','sending') AND queue_order IS NULL",
            ),
          ),
        ).toBeUndefined(),
      );
      return answer;
    },
    /** The User writes in the app. */
    async app_says(text: string) {
      step();
      await send_message(
        core,
        database,
        clock as never,
        { principal: OWNER, conversationId: null },
        CHIEF,
        text,
        'steer',
        { sender_message_id: `app-${text}` },
      );
    },
    async boss_says(text: string) {
      step();
      await send_message(
        core,
        database,
        clock as never,
        { principal: CHIEF, conversationId: null },
        OWNER,
        text,
      );
      // A copy of a stopped home has no change signal of its own.
      changes.emit();
    },
    conversation: () => database.read(current_conversation)!,
    async event(payload: ConversationEventPayload) {
      const id = this.conversation();
      await core.record_events_transaction(id, () => ({ value: null, payloads: [payload] }));
      changes.emit();
      return database.read(
        (sql) =>
          sql.get<{ latest_sequence: number }>(
            'SELECT latest_sequence FROM conversations WHERE conversation_id=?',
            [id],
          )!.latest_sequence,
      );
    },
    last_prompt: () => prompts().at(-1)!,
    prompts: () => prompts().map(({ content }) => message_content_text(content)),
    reset: () => reset_agent_conversation(core, database, CHIEF_AGENT_KEY, OWNER),
    texts: (expected: string[]) => vi.waitFor(() => expect(place.list).toEqual(expected)),
    /** The place works again. A pause of the home ends the post that waited. */
    async repair() {
      gate.close('update', 'sends_closed');
      await gate.drain();
      await chat.settled();
      place.stuck = false;
      gate.reopen('update');
    },
    link() {
      place.saved.write('linked');
    },
  };
}

test('an answer follows the last message of the User before it, also when it is late or was not sent', async () => {
  const h = home();
  await h.app_says('before the link');
  await h.boss_says('old answer');
  h.link();
  expect(await h.place_says('question')).toBe('taken');
  const prompt = () =>
    h.database.read((sql) =>
      sql.get<{ label: string; sender: string; mark: number }>(
        `SELECT json_extract(payload,'$.sender_label') AS label,json_extract(payload,'$.sender.kind') AS sender,
          (SELECT owner_read_through_sequence FROM conversations c WHERE c.conversation_id=e.conversation_id) AS mark
          FROM conversation_events e WHERE kind='prompt' AND json_extract(payload,'$.sender_message_id')='list:question'`,
      ),
    );
  // The app keeps the old answer unread, because it was never in the place.
  await vi.waitFor(() =>
    expect(prompt()).toEqual({ label: 'owner, from List', sender: 'owner', mark: 0 }),
  );
  await h.boss_says('answer');
  await h.texts(['answer']);
  // The place is down while the User works in the app.
  h.place.stuck = true;
  await h.boss_says('late answer');
  await h.app_says('app question');
  await h.boss_says('app answer');
  await h.repair();
  expect(await h.place_says('second')).toBe('taken');
  await h.boss_says('second answer');
  await h.texts(['answer', 'late answer', 'second answer']);
  const ends_turn_with = async (text: string) => {
    await h.event(new AgentMessageEventPayload({ content: text_message_content(text) }));
    await h.children.at(-1)!.finish({ ending: 'completed' } as never);
  };
  await ends_turn_with('note after an answer');
  h.place.stuck = true;
  await h.place_says('third');
  await ends_turn_with('text that was not sent');
  // The User still wrote last from the place, but an agent started this turn.
  await h.core.send(h.conversation(), text_message_content('done'), {
    sender_label: 'Worker',
    sender: { kind: 'ticket', id: 't_1' },
    recipient: CHIEF,
    sender_message_id: 'from-a-worker',
    mode: 'queue',
  });
  await ends_turn_with('note about a Worker');
  await h.repair();
  await h.place_says('fourth');
  await h.boss_says('fourth answer');
  await h.texts([
    'answer',
    'late answer',
    'second answer',
    'text that was not sent',
    'fourth answer',
  ]);
  await h.chat.close();
});

test('two resets keep the order, and a message that did not surely reach The Boss is said one time', async () => {
  const h = home();
  h.link();
  await h.place_says('one');
  await h.boss_says('from the first');
  await h.texts(['from the first']);
  h.place.stuck = true;
  await h.boss_says('late from the first');
  // A queued message waits for the end of the turn. The User removes one, and the reset drops one.
  const wait = async (id: string) => {
    await h.core.send(h.conversation(), text_message_content(id), {
      sender_label: 'owner, from List',
      sender: OWNER,
      recipient: CHIEF,
      sender_message_id: id,
      mode: 'queue',
    });
  };
  await wait('list:removed');
  await wait('list:dropped');
  expect(await h.core.discard_held_prompt(h.conversation(), 'list:removed')).toBe(true);
  await h.repair();
  await h.texts(['from the first', 'late from the first']);
  h.place.stuck = true;
  await h.reset();
  await h.place_says('two');
  await h.boss_says('from the second');
  await h.reset();
  // The door is closed for a reset that did not finish.
  const generation = h.database.write((tx) => begin_recipient_lifecycle(tx, CHIEF));
  expect(await h.place_says('at a closed door')).toBe('refused');
  h.database.write((tx) => finish_recipient_lifecycle(tx, CHIEF, generation));
  expect(await h.place_says('at a closed door')).toBe('refused');
  await h.place_says('three');
  // The home learns that it did arrive before the place can say anything.
  const message = (id: string) => ({
    content: text_message_content(id),
    sender_label: 'owner, from List',
    mode: 'steer' as const,
    sender: OWNER,
    recipient: CHIEF,
    sender_message_id: id,
  });
  await h.event(new PromptDeliveryUncertainEventPayload(message('list:three')));
  await h.event(new PromptEventPayload(message('list:three')));
  await h.place_says('four');
  await h.event(new PromptDeliveryUncertainEventPayload(message('list:four')));
  await h.boss_says('from the third');
  await h.repair();
  await h.texts(['from the first', 'late from the first', 'from the second', 'from the third']);
  await vi.waitFor(() =>
    expect(h.place.cards.map(({ text }) => text)).toEqual([
      `${NOT_REACHED}\n\n\`\`\`\nlist:dropped\n\`\`\``,
      `${NOT_SURE}\n\n\`\`\`\nlist:four\n\`\`\``,
    ]),
  );
  // A repeat of a dropped message adds no second card, and the button sends it one time.
  expect(await h.place_says('again', 'list:dropped')).toBe('taken');
  const [dropped] = h.place.cards;
  const as_posted = { ...dropped! };
  expect(await h.place.press(as_posted, 'Try again')).toBe('done');
  expect(await h.place.press(as_posted, 'Try again')).toEqual({
    notice: 'This is settled already. I sent it again.',
  });
  await vi.waitFor(() =>
    expect(dropped).toMatchObject({ result: 'I sent it again.', buttons: [] }),
  );
  await vi.waitFor(() =>
    expect(h.prompts().filter((text) => text === 'list:dropped')).toHaveLength(1),
  );
  expect(h.place.cards).toHaveLength(2);
  await h.chat.close();
});

// Risk: The Boss gets less than the User sent: a file, spoken words, a change of the text, or a
// message in the wrong program.
test('files, spoken words, edits and a chosen model reach The Boss as from the app', async () => {
  const h = home();
  h.link();
  const large = new FileNotLoaded('“film.mp4” is too large.');
  const refuses = { name: 'film.mp4', load: () => Promise.reject(large) };
  expect(await h.place_says('see', 'list:large', { files: [refuses] })).toEqual({
    not_taken: large.message,
  });
  const voice = { ...file('note.ogg', 'sound'), voice: 'audio/ogg' };
  expect(await h.place_says('', 'list:files', { files: [voice, file('plan.md', '# Plan')] })).toBe(
    'taken',
  );
  expect(h.prompts()).toEqual(['spoken words']);
  const { content } = h.last_prompt();
  const kept = new ConversationMessageFiles(fixture_path(h.database));
  const bytes = await Promise.all(
    content.flatMap((piece) =>
      piece instanceof MessageText
        ? []
        : [kept.read(h.conversation(), piece.stored_file_id).then(String)],
    ),
  );
  expect(bytes).toEqual(['sound', '# Plan']);

  await h.place_says('Buy two', 'list:order');
  const edit = (text: string, number: number) =>
    h.place_says(text, `list:order:edit:${number}`, { edit_of: 'list:order' });
  // A link preview changes the message and leaves its text.
  await edit('Buy two', 1);
  await edit('Buy three', 2);
  await edit('Buy three', 3);
  await edit('Buy two', 4);
  expect(h.prompts().slice(1)).toEqual([
    'Buy two',
    'Edited message:\n\nBuy three',
    'Edited message:\n\nBuy two',
  ]);

  const command = (name: string, text = '') =>
    h.place.line!.command({
      name,
      message: { id: `list:${name}:${text}`, text, written_at: h.time.now },
    });
  expect(await command('compact')).toBeNull();
  expect(await command('stop', 'the press')).toBeNull();
  expect(await command('model')).toBe('done');
  await vi.waitFor(() => expect(h.place.labels('Model and account')).toEqual(['Claude, Second']));
  const model = h.place.card('Model and account');
  expect(await h.place.press(model, 'Claude, Second')).toMatchObject({ form: expect.anything() });
  const chosen = (id: string) => ({ chosen: [id], words: '', files: [] });
  await h.place.press(model, 'Claude, Second', { model: chosen('other'), effort: chosen('high') });
  await vi.waitFor(() =>
    expect(model.result).toBe('Your next message goes to Claude, Second, Other, high.'),
  );

  // A stop with a problem gives the reason.
  await h.children.at(-1)!.finish({ ending: 'failed', error_summary: 'No credit' } as never);
  await h.texts([
    'I stopped because of a problem.\n\nNo credit\n\n[Open Regular Staff](https://home.test/#/workspace/chief-of-staff)',
  ]);
  await h.chat.close();
});

test('a pause saves no refusal, ends a post at once, and goes on after it', async () => {
  const h = home();
  h.link();
  await h.place_says('question');
  h.place.stuck = true;
  await h.boss_says('answer');
  await vi.waitFor(() => expect(h.gate.active).toBe(true));
  const { take } = h.place.line!;
  // The installer of an update pauses the home with a file.
  writeFileSync(h.gate_file.path, 'attempt');
  h.gate.refresh();
  await h.gate.drain();
  expect(h.place.line).toBeNull();
  const message = { id: 'list:paused', text: 'paused', written_at: h.time.now };
  await expect(take(message)).rejects.toThrow('paused');
  expect(() => h.place.saved.write('later')).toThrow('paused');
  h.place.stuck = false;
  rmSync(h.gate_file.path);
  h.gate.refresh();
  await h.texts(['answer']);
  expect(await h.place.line!.take(message)).toBe('taken');
  await h.chat.close();
});

test('a home that stops in a restore or after a post says each text one time', async () => {
  const before = home();
  before.link();
  await before.place_says('question');
  before.place.stuck = true;
  await before.boss_says('answer');
  await vi.waitFor(() => expect(before.gate.active).toBe(true));
  // The home stops after the place has the text and before its row says so.
  const stopped = home({ restart_of: crashed_copy(before.database) });
  await stopped.texts(['answer']);
  const [id] = stopped.place.texts.keys();
  expect(id).toBe(`${before.conversation()}:2`);
  await stopped.chat.close();

  const restored_at = START + 60;
  const first = home({ restart_of: crashed_copy(before.database), restored_at });
  // It stops while the line about the restore waits.
  first.place.stuck = true;
  await vi.waitFor(() => expect(first.gate.active).toBe(true));
  await first.chat.close();
  expect(first.place.list).toEqual([]);
  // The mark is still there after the stop, so the same time comes again.
  const second = home({ restart_of: crashed_copy(first.database), restored_at });
  await vi.waitFor(() => expect(second.place.list).toHaveLength(1));
  expect(second.place.list[0]).toMatch(
    /^Regular Staff went back to a backup\. I took nothing that you wrote before \d\d:\d\d\./,
  );
  expect(second.place.line!.not_before).toBe(restored_at);
  await second.chat.close();
  const third = home({ restart_of: crashed_copy(second.database), restored_at });
  third.time.now = restored_at;
  await third.place_says('new question');
  await third.boss_says('new answer');
  await third.texts(['new answer']);
  expect([...third.place.texts.keys()][0]).toMatch(new RegExp(`^${restored_at}:`));
  // A new link starts at "now", without the time of the old one.
  third.place.saved.write(null);
  await third.boss_says('nobody is linked');
  third.link();
  await third.boss_says('newest');
  await third.texts(['new answer', 'newest']);
  await third.chat.close();
  await before.chat.close();
});
