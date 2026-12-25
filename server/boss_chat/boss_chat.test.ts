/** The shared part with a place that keeps texts in a list, and the real conversations and door. */
import { rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import {
  AgentMessageEventPayload,
  CredentialRequestEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptEventPayload,
  UserInputQuestion,
  UserInputRequestedEventPayload,
  type ConversationEventPayload,
} from '../conversation/events.ts';
import { connection_cards } from '../connections/cards/data.ts';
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
import { BossChat } from './index.ts';
import type { Place, Saved } from './place.ts';

const START = 1_783_166_400;
const NOT_REACHED = 'This message did not reach The Boss. Send it again.';
const NOT_SURE =
  'I do not know if The Boss got this message. Look in Regular Staff before you send it again.';

/** Keeps each text one time for its ID, as a real place does. `stuck` holds the next posts. */
class ListPlace implements Place {
  readonly texts = new Map<string, string>();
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
  async post(id: string, text: string) {
    if (this.stuck)
      await new Promise<void>((_, reject) => {
        this.end_post = reject;
      });
    this.texts.set(id, text);
  }
  async close() {
    this.line = null;
    this.end_post?.(new Error('closed'));
  }
  get list() {
    return [...this.texts.values()];
  }
}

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
    { database, conversations: core, clock: clock as never, changes, origin: 'https://home.test' },
    [{ id: 'list', name: 'List', make: (saved) => (place = new ListPlace(saved)) }],
  );
  chat.start(options.restored_at ?? null);
  const step = () => (time.now += 10);
  return {
    ...f,
    chat,
    changes,
    gate,
    gate_file,
    place,
    time,
    /** The User writes in the place. */
    async place_says(text: string, id = `list:${text}`) {
      step();
      await vi.waitFor(() => expect(place.line).not.toBeNull());
      const answer = await place.line!.take({ id, text, written_at: time.now });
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
  await h.texts([
    'from the first',
    'late from the first',
    NOT_REACHED,
    'from the second',
    NOT_SURE,
    'from the third',
  ]);
  // A repeat of a dropped message adds no second line.
  expect(await h.place_says('again', 'list:dropped')).toBe('taken');
  expect(h.place.list).toHaveLength(6);
  await h.chat.close();
});

test('only a card that still waits, and a stop with a problem, get a line', async () => {
  const h = home();
  h.link();
  await h.place_says('choose');
  const ask = (request_id: string, question: string) =>
    new UserInputRequestedEventPayload({
      request_id,
      questions: [
        new UserInputQuestion({
          question_id: 'q',
          header: 'Offer',
          question,
          options: [],
          multi_select: false,
          allow_other: true,
        }),
      ],
    });
  h.place.stuck = true;
  await h.boss_says('wait');
  await h.event(ask('answered', 'Which day?'));
  const sequence = await h.event(ask('open', 'Which offer do you want?'));
  h.database.write((tx) =>
    tx.run('INSERT INTO signal_publication_values VALUES(?,0,?)', [
      h.conversation(),
      JSON.stringify({
        attention: { open_questions: [{ kind: 'user_input', request_id: 'open', sequence }] },
      }),
    ]),
  );
  const card = (card_id: string, title: string, state: string) =>
    connection_cards.tables.event({
      kind: 'connection_card',
      card_id,
      card: {
        type: 'sign_in',
        service: 'github',
        service_name: title,
        account_id: null,
        account_name: null,
        reason: '',
      },
      state,
      delivery: null,
    } as never);
  await h.event(card('done', 'Fern', 'pending'));
  await h.event(card('waits', 'Moss', 'pending'));
  await h.event(card('done', 'Fern', 'declined'));
  // A key request that the User looks at writes a second row that still waits.
  for (const replacement of [null, { credential_id: 'k', name: 'Heron', revision: 1 }])
    await h.event(
      new CredentialRequestEventPayload({
        request: {
          kind: 'credential_request',
          request_id: 'key',
          name: 'Heron',
          provider: 'heron',
          use: 'reads',
          auth_kind: 'bearer',
          header_name: null,
          help: null,
          help_url: null,
          replacement,
          state: 'pending',
          credential: null,
          delivery: null,
        } as never,
      }),
    );
  await h.children.at(-1)!.finish({ ending: 'failed', error_summary: 'gone' } as never);
  await h.repair();
  await vi.waitFor(() => expect(h.place.list).toHaveLength(5));
  const link = '[Open Regular Staff](https://home.test/#/workspace/chief-of-staff)';
  expect(h.place.list[1]).toBe(`I need your answer: Which offer do you want? ${link}`);
  expect(h.place.list[2]).toMatch(/^I need your answer: .*Moss/);
  expect(h.place.list[3]).toBe(`I need your answer: The key "Heron" is not saved yet. ${link}`);
  expect(h.place.list[4]).toBe(`I stopped because of a problem. ${link}`);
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
