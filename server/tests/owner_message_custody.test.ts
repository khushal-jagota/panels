/** Risk: A native operation holds both locks while an agent replies to the owner. */
import { mkdir, readFile, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { fixture_path } from './ticket_fixture.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { KeptMessagePages } from '../conversation/message_pages/kept.ts';
import { setup } from './conversation_core_fixture.ts';
import { send_message, sender_conversation_link_key } from '../message_delivery/service.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { text_message_content } from '../conversation/message_content.ts';
import type { NativeMessageOperation } from '../conversation/contracts.ts';
import type { StoredConversationEvent } from '../conversation/record/contracts.ts';
import type { Clock } from '../core/clock.ts';
import { capture_conversation_attention } from '../notifications/attention.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { current_attention } from '../conversation/publication/attention.ts';
import { read_page, read_row } from '../conversation/views/data/storage.ts';
import { Deferred } from '../core/deferred.ts';
import { AgentWrites } from '../executor/home_agent_writes.ts';
import { InboxStore } from '../executor/data/inbox.ts';
import { ORIGINAL_MAC_MACHINE_ID, type ExecutorIdentity } from '../execution_identity.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
import type { FileStaging } from '../executor/home_files.ts';
import type { QueuedEnvelope } from '../executor/wire.generated.ts';
import { message_from } from '../message_delivery/data/messages.ts';
import {
  AgentMessageEventPayload,
  CommandReplyEventPayload,
  MessageToOwnerEventPayload,
} from '../conversation/events.ts';
import { save_page_answers } from '../conversation/message_pages/data.ts';
import { read_unread_messages } from '../conversation/reads.ts';

const clock = { nowUnix: () => 100 } as Clock;
const sender = { kind: 'chief', id: 'chief' } as const;
const recipient = { kind: 'owner', id: 'owner' } as const;

test('owner custody records and publishes once while native and conversation-link work waits', async () => {
  const published: StoredConversationEvent[] = [];
  const f = setup({ core: { publish_event: (event) => published.push(event) } });
  await f.start();
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [CHIEF_AGENT_KEY, 'core']),
  );
  const state = f.core.conversation_state('core')!;
  const release = new Deferred<void>();
  const entered = new Deferred<void>();
  const native = conversation_link_lock(sender_conversation_link_key(f.database, sender)).run(() =>
    state.lock.run(async () => {
      entered.resolve();
      await release.promise;
    }),
  );
  await entered.promise;
  let commits = 0;
  const recording_receipt: NativeMessageOperation = {
    sender_id: 'source',
    submission_id: 'reply',
    in_commit(tx, conversation_id) {
      expect(
        tx.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM conversation_events WHERE conversation_id=? AND kind='message_to_owner'",
          [conversation_id],
        )?.count,
      ).toBe(1);
      commits += 1;
    },
  };
  const send = (text = 'Ready for review') =>
    send_message(
      f.core,
      f.database,
      clock,
      { principal: sender, conversationId: 'core' },
      recipient,
      text,
      'queue',
      { sender_message_id: 'reply', recording_receipt },
    );
  try {
    const first = send();
    await expect(first).resolves.toMatchObject({ conversation_id: 'core', recipient });
    expect(commits).toBe(1);
    expect(published.map((event) => event.kind)).toEqual(['message_to_owner']);
    expect(f.store.read_conversation('core')!.latest_sequence).toBe(1);
    expect(state.record.latest_sequence).toBe(1);
    await send();
    expect(commits).toBe(2);
    expect(published).toHaveLength(1);
    await expect(send('Different content')).rejects.toThrow('different message');
    expect(f.store.read_events_after('core', 0)).toHaveLength(1);
    expect(state.save_failure).toBeNull();

    const older = f.store.append_events('core', [
      new MessageToOwnerEventPayload({
        content: text_message_content('Older native save'),
        sender_label: 'Chief',
        sender,
        recipient,
        sender_message_id: 'older',
      }),
    ]);
    await f.core.record_message_to_owner('core', text_message_content('Second'), {
      sender_label: 'Chief',
      sender,
      recipient,
      sender_message_id: 'second',
      recording_receipt: { sender_id: 'source', submission_id: 'second' },
    });
    expect(published.map((event) => event.sequence)).toEqual([1, 2, 3]);
    f.core.note_written(state, older);
    expect(published.map((event) => event.sequence)).toEqual([1, 2, 3]);
    expect(state.record.latest_sequence).toBe(3);
    // Review draws these. The work of the agent and the messages that the User read stay out.
    f.store.append_events('core', [new CommandReplyEventPayload({ reply_text: 'Work' })]);
    f.store.advance_owner_read_through_sequence('core', 1);
    expect(
      f.database.read((sql) => read_unread_messages(sql, { conversation_id: 'core' })),
    ).toEqual({
      owner_read_through_sequence: 1,
      messages: [
        { sequence: 2, text: 'Older native save' },
        { sequence: 3, text: 'Second' },
      ],
    });
    // A newer message that the User finished first stays finished, and the older one still waits.
    const unread = () => {
      const { owner_read_through_sequence: mark, messages } = f.database.read((sql) =>
        read_unread_messages(sql, { conversation_id: 'core' }),
      )!;
      return [mark, ...messages.map(({ sequence }) => sequence)];
    };
    f.store.advance_owner_read_through_sequence('core', 0, [3, 4, 900]);
    expect(unread()).toEqual([1, 2]);
    f.store.advance_owner_read_through_sequence('core', 2);
    expect(unread()).toEqual([3]);
    // Review on the iPhone locks a page that was answered on another device.
    const [asked] = f.store.append_events('core', [
      new MessageToOwnerEventPayload({
        content: text_message_content(
          '<form data-answers><button name="Size">Small</button></form>',
        ),
        sender_label: 'Chief',
        sender,
        recipient,
        sender_message_id: 'page',
      }),
    ]);
    const { sequence } = asked;
    f.database.write((tx) =>
      save_page_answers(
        tx,
        'core',
        { sequence, place: 0, fields: [['Size', ['Small']]] },
        'answer',
      ),
    );
    const on_phone = f.database.read((sql) =>
      read_unread_messages(
        sql,
        { conversation_id: 'core' },
        {
          kind: 'ios',
          device_id: 'phone',
          version: '43',
          build: 43,
          closed_pages: 1,
          page_links: 1,
        },
      ),
    );
    expect(on_phone!.messages.at(-1)).toEqual({
      sequence,
      answered_pages: [0],
      text: `[Page.html](/api/conversation/conversations/core/files/page_${sequence}_0)`,
    });
    // A page of another machine stays as it was first shown, and gets its missing files.
    f.database.write((tx) =>
      tx.run('UPDATE conversations SET machine_id=?', [ORIGINAL_MAC_MACHINE_ID]),
    );
    const [linked] = f.store.append_events('core', [
      new AgentMessageEventPayload({
        content: text_message_content(
          '![Shown](/files/chief/shown.html)\n\n![Unseen](/files/chief/unseen.html)\n\n![Film](/files/chief/film.html)',
        ),
      }),
    ]);
    const path = fixture_path(f.database);
    const files = new ConversationMessageFiles(path);
    const folder = join(dirname(path), 'files', 'chief');
    await mkdir(folder, { recursive: true });
    const write = (name: string, text: string) => writeFile(join(folder, name), text);
    const copy = (place: number) =>
      readFile(files.path_of('core', `page_${linked!.sequence}_${place}`), 'utf8');
    const image = (text: string) => `<img src="data:image/png;base64,${btoa(text)}">`;
    const pictures = '<img src="here.png"><img src="late.png">';
    for (const name of ['shown.html', 'unseen.html']) await write(name, `First${pictures}`);
    await write('here.png', 'first');
    await write('film.html', '<video src="film.mp4"></video><img src="drawing.png">');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pages = new KeptMessagePages(f.database, path, files);
    try {
      pages.keep_new(linked!);
      await vi.advanceTimersByTimeAsync(4_000);
      await vi.waitFor(async () => {
        for (const place of [0, 1])
          expect(await copy(place)).toBe(`First${image('first')}<img src="late.png">`);
      });
      await pages.keep_if_missing('core', { sequence: linked!.sequence, place: 0 });
      for (const name of ['shown.html', 'unseen.html']) await write(name, `Second${pictures}`);
      await write('here.png', 'second');
      await write('late.png', 'late');
      await vi.advanceTimersByTimeAsync(26_000);
      await vi.waitFor(async () => {
        expect(await copy(1)).toBe(`Second${image('second')}${image('late')}`);
        expect(await copy(0)).toBe(`First${image('first')}${image('late')}`);
      });
      // A video that arrives too large must not keep out a drawing that arrives after it.
      await write('film.mp4', '');
      await truncate(join(folder, 'film.mp4'), 65 * 1024 * 1024);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
      await write('drawing.png', 'drawing');
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(async () =>
        expect(await copy(2)).toBe(`<video src="film.mp4"></video>${image('drawing')}`),
      );
    } finally {
      await pages.close();
      vi.useRealTimers();
    }
  } finally {
    release.resolve();
    await native;
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});

test('owner event, acceptance, and sender advance commit or roll back together', async () => {
  let fail_commit = false;
  const published: StoredConversationEvent[] = [];
  let producer: SignalPublicationCoordinator | undefined;
  const f = setup({
    database: {
      commitSteps: [
        (tx) => producer?.finalize_signal(tx),
        () => {
          if (fail_commit) throw Object.assign(new Error('Disk full'), { code: 'SQLITE_FULL' });
        },
      ],
    },
    core: { publish_event: (event) => published.push(event) },
  });
  producer = new SignalPublicationCoordinator({
    database: f.database,
    require_runtime_ownership: () => {},
    published: (tx, id, attention) => capture_conversation_attention(tx, id, 100, attention),
  });
  producer.bind_runtime((id) => f.core.runtime_turn(id));
  producer.initialize();
  await f.start();
  const identity: ExecutorIdentity = {
    executor_incarnation: '11111111-1111-4111-8111-111111111111',
    application_revision: 'test',
    protocol_version: PROTOCOL_VERSION,
    spool_format_version: 5,
    connection_generation: 0,
  };
  const child = {
    executor_incarnation: identity.executor_incarnation,
    child_id: 'chief-child',
    conversation_id: 'core',
  };
  f.database.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES (?,?)', [CHIEF_AGENT_KEY, 'core']);
    tx.run(
      'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,0,?)',
      [identity.executor_incarnation, ORIGINAL_MAC_MACHINE_ID],
    );
    tx.run('INSERT OR REPLACE INTO machine_presence(machine_id,executor_incarnation) VALUES(?,?)', [
      ORIGINAL_MAC_MACHINE_ID,
      identity.executor_incarnation,
    ]);
    tx.run(
      'INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,?,?,?,?,0)',
      [child.executor_incarnation, child.child_id, child.conversation_id, sender.kind, sender.id],
    );
  });
  const inbox = new InboxStore(f.database, { machine_id: ORIGINAL_MAC_MACHINE_ID } as FileStaging);
  const writes = new AgentWrites(inbox, clock, {
    authority: () => sender,
    validate_stop() {},
    async accept_stop_receipt() {},
  });
  writes.conversations = f.core;
  const envelope: QueuedEnvelope = {
    conversation_id: 'core',
    kind: 'cli_write',
    sender_id: 'sender',
    sequence: 1,
    submission_id: 'atomic-reply',
    file_dependencies: [],
    payload: {
      child,
      operation: 'message.send',
      arguments: { body: { target: recipient, message: 'Complete', urgent: true } },
      turn: null,
    },
  };
  const send = () => writes.accept(envelope, identity);
  const acceptance = () =>
    f.database.read((sql) => message_from(sql, envelope.submission_id, sender));
  try {
    fail_commit = true;
    await expect(send()).rejects.toThrow('Disk full');
    expect(acceptance()).toBeUndefined();
    expect(f.store.read_events_after('core', 0)).toEqual([]);
    expect(
      f.database.read((sql) => sql.get('SELECT * FROM machine_inbox_positions')),
    ).toBeUndefined();
    expect(published).toEqual([]);
    expect(
      f.database.read(
        (sql) => current_attention(sql, ['core']).get('core')!.signal.message_for_owner,
      ),
    ).toBe(false);
    expect(
      f.database.read((sql) =>
        sql.all(
          "SELECT * FROM notification_attention_edges WHERE notification_type='awaiting_reply'",
        ),
      ),
    ).toEqual([]);
    expect(f.database.read((sql) => read_page(sql, 'core', 'full').items[0])).toBeUndefined();
    expect(f.core.conversation_state('core')!.save_failure).toBeNull();
    fail_commit = false;
    const receipt = await send();
    expect(receipt.disposition).toBe('accepted');
    expect(JSON.parse(acceptance()!.receipt!)).toEqual(receipt);
    expect(await send()).toEqual(receipt);
    expect(f.store.read_events_after('core', 0)).toHaveLength(1);
    expect(f.store.read_events_after('core', 0)[0].payload).toMatchObject({ urgent: true });
    expect(published).toHaveLength(1);
    expect(
      f.database.read(
        (sql) => current_attention(sql, ['core']).get('core')!.signal.message_for_owner,
      ),
    ).toBe(true);
    expect(
      f.database.read((sql) =>
        sql.all(
          "SELECT * FROM notification_attention_edges WHERE notification_type='awaiting_reply'",
        ),
      ),
    ).toHaveLength(1);
    expect(f.database.read((sql) => read_row(sql, 'core', 1)[0])).toMatchObject({
      source_sequence: 1,
      row_kind: 'agent_message',
      body: {
        kind: 'inline',
        value: { to_owner: true, content: [{ piece: 'text', text: 'Complete' }] },
      },
    });
  } finally {
    fail_commit = false;
    await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
  }
});
