import { afterEach, expect, test, vi } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { create_connections } from '../connections/compose.ts';
import { read_draft } from '../connections/drafts/index.ts';
import { createConnectionRoutes } from '../connections/routes.ts';
import { OWNER } from '../core/contracts.ts';
import { loadConfig } from '../core/config.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { draft_of, drop_unused_drafts } from '../draft_proposals/filing.ts';
import { DraftProposals } from '../draft_proposals/index.ts';
import { draft_proposal_routes } from '../draft_proposals/routes.ts';
import { add_stand_in_account, StandInGmail } from '../draft_proposals/testing/stand_in_gmail.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
import { apply } from '../tickets/core/apply.ts';
import { decision_notes, read_open_attempt } from '../tickets/data/step_attempts.ts';
import { read_stage_settings } from '../tickets/logic/proposal_parts/settings.ts';
import { copy_sent_back_files } from '../tickets/sent_back_copies.ts';
import { workspace_ticket } from '../tickets/workspace/views.ts';
import { workflow_from_preset } from '../worker_types/store.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { setup } from './conversation_core_fixture.ts';
import { create, edit, fixture_path, read, worker } from './ticket_fixture.ts';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const MAIL = {
  to: 'Priya Raman <priya@fernhill.example>',
  cc: ['sam@okafor.example'],
  subject: 'Thursday?',
  body: 'Hi Priya,\n\nThursday at 15:00?',
};

/** A Ticket whose first stage after the Brief is an email, and a Gmail that sends nothing. */
async function home(before: object[] = [], next: object[] = [], stage_now: object | null = null) {
  const f = setup();
  const { database } = f;
  const preset = workflow_from_preset(configured_worker_type_registry().require('coding'));
  const email = { id: 'email', kind: 'draft', label: 'Email', guidance: 'One email.' };
  const structures = [undefined, [...before, email], next.length ? next : undefined];
  const workflow = {
    ...preset,
    specialist_skill: null,
    stages: preset.stages.map((stage, index) => {
      if (index === 1 && stage_now) return { ...stage, ...stage_now };
      const structure = structures[index];
      return structure ? { ...stage, structure } : stage;
    }),
  };
  const ticket = create(database, {
    worker_type: null,
    workflow,
    employee_backend: 'codex',
    employee_launch_model: 'model',
  });
  const { stage } = ticket;
  const field = workflow.stages[1]!.gating_field!;
  const conversation_id = 'email-conversation';
  await f.core.start_conversation(
    new ConversationStartRequest({
      conversation_id,
      account_id: null,
      model: 'model',
      workspace_folder: '/workspace',
      role_materials: new ConversationRoleMaterials({
        role_text: 'Invented employee.',
        identity_environment_variables: [
          ['PLAN_ACTOR', 'worker'],
          ['PLAN_TICKET_ID', ticket.id],
        ],
      }),
    }),
  );
  database.write((tx) => {
    tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]);
    tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES (?,?)', [
      conversation_id,
      ticket.id,
    ]);
    add_stand_in_account(tx, {
      account_id: 'main',
      name: 'me@northlight.example',
      login: 'login',
      now: 100,
    });
  });
  vi.spyOn(f.core, 'send').mockResolvedValue(new PromptDeliveryStarted());
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  config.db_path = `${f.database_path}.home/db.sqlite`;
  let gmail!: StandInGmail;
  const operations = create_connections(
    {
      ...{ database, core: f.core, config },
      writes: new ConversationHttpWriteScope(),
      child_processes: new ChildProcesses(),
      saved_keys: saved_keys_at(database, config.db_path, 100),
      now: () => 100,
    },
    {},
    (settings) =>
      (gmail = new StandInGmail(settings, {
        logins: new Map([['login', 'me@northlight.example']]),
      })),
  );
  const proposals = new DraftProposals(database, operations, () => 100);
  const app = await createApp(config, {
    database,
    areas: [
      { prefix: '/api', routes: createConnectionRoutes(operations) },
      { prefix: '/api', routes: draft_proposal_routes({ proposals, drafts: operations.drafts }) },
    ],
  });
  cleanups.push(async () => {
    await app.close();
    await operations.close({ deadline: monotonic_seconds() + 10 });
  });
  const headers = { Authorization: `Bearer ${issue_launch_token(database, conversation_id)}` };
  const save = async (input: object = MAIL, tool = 'send_email'): Promise<string> => {
    const answer = await app.inject({
      ...{ method: 'POST', url: '/api/connections/drafts', headers },
      payload: { account: 'gmail', tool, input },
    });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json().card_id;
  };
  const file = (body: string, read_note: number | null = null, card?: object) =>
    database.write((tx) =>
      apply(tx, 'propose', ticket.id, {
        ...{ body, principal: worker(ticket.id), now: 100, read_note },
        ...(card && { card }),
      }),
    );
  const base = `/api/tickets/${ticket.id}/drafts`;
  const shown = async (card_id: string) =>
    (await app.inject({ method: 'GET', url: `${base}/${card_id}` })).json();
  const view = (of = field) => shown(database.read((sql) => draft_of(sql, ticket.id, of))!.card_id);
  const press = async (path: 'send' | 'result', card_id: string, extra: object = {}, as = {}) =>
    await app.inject({
      ...{ method: 'POST', url: `${base}/${path}`, headers: as },
      payload: {
        ...{ card_id, proposal_id: read(database, ticket.id).proposal_id },
        ...(path === 'send' ? { state: 'waits' } : {}),
        ...extra,
      },
    });
  const decide = (decision: 'approve' | 'send_back', extra: object = {}) => {
    const { proposal_id, pending_proposal } = read(database, ticket.id);
    const command = { decision, field: pending_proposal!.field, proposal_id, ...extra };
    const id = `test:${proposal_id}:${decision}`;
    return database.write((tx) => apply(tx, 'decide', ticket.id, id, command, OWNER, 100)).receipt!;
  };
  /** The mover does this right after a send back. */
  const copied = () =>
    copy_sent_back_files(
      database,
      config.db_path,
      undefined,
      ticket.id,
      () => 100,
      async (save) => save(),
    );
  const now = () => read(database, ticket.id);
  const worker_notes = () =>
    database.read((sql) =>
      JSON.stringify(decision_notes(sql, read_open_attempt(sql, ticket.id)!.attempt_id)),
    );
  const settled = (state: string, of = field) =>
    vi.waitFor(async () => expect((await view(of)).state).toBe(state));
  return {
    ...{ database, ticket, stage, field, workflow, gmail, operations, proposals, headers },
    ...{ save, file, shown, view, press, decide, copied, now, settled, worker_notes },
  };
}

// Risk: something else than the press of the User on this exact email sends it, or approves it.
// Gap: every other proposal is approved with one decision, by any Reviewer and on any device.
test('only the User sends the email of a proposal, one time, and that approves it', async () => {
  const h = await home();
  const {
    database,
    ticket,
    field,
    gmail,
    save,
    file,
    view,
    press,
    decide,
    now,
    settled,
    worker_notes,
  } = h;
  // Each other choice of Reviewer for this stage ends at the User or is refused.
  expect(now().stage_reviewers[h.stage]).toEqual(OWNER);
  expect(() =>
    edit(database, ticket, { stage_reviewers: { [h.stage]: { kind: 'chief', id: 'chief' } } }),
  ).toThrow('Only the User can review');
  expect(() => edit(database, ticket, { stage_reviewers: { [h.stage]: null } })).toThrow(
    'Only the User',
  );

  expect(() => file('Hi Priya, Thursday?')).toThrow('the ID of a saved draft');
  for (const [input, reason] of [
    [{ ...MAIL, isHtml: true }, 'plain text'],
    [{ ...MAIL, messageBody: 'Another text' }, 'one time'],
    [{ ...MAIL, to: undefined }, 'no receiver'],
    [{ ...MAIL, subject: 'Thursday?\nBcc: evil@x.example' }, 'one line'],
    // The connector reads each of these in another way than a person does.
    [{ ...MAIL, to: 'Zoë <zoe@x.example>; Ann <ann@x.example>' }, 'not clear'],
    [{ ...MAIL, cc: 'Zoë "Z <zoe@x.example>, Ann <ann@x.example>' }, 'not clear'],
    [{ ...MAIL, bcc: '"Zoë \\", evil@x.example, \\"" <zoe@x.example>' }, 'not clear'],
    [{ ...MAIL, to: '(") evil@x.example, (") <zoe@x.example>' }, 'not clear'],
    [{ ...MAIL, fromEmail: 'work@northlight.example' }, 'Leave out fromEmail'],
    [{ ...MAIL, attachments: [{ contentBase64: 'eA==' }] }, 'panels service file'],
    [{ ...MAIL, attachments: [{ file: { fileId: '0'.repeat(32) } }] }, 'does not know a file'],
  ] as const) {
    const id = await save(input);
    expect(() => file(id)).toThrow(reason);
  }
  // Risk: the card says Ready for an email that Gmail refuses each time.
  for (const [wrong, reason] of [
    [{ replyTo: 'me@x.example' }, 'no field replyTo'],
    [{ to: ['priya@fernhill.example'] }, 'to must be string'],
  ] as const)
    await expect(save({ ...MAIL, ...wrong })).rejects.toThrow(reason);
  const old = await save();
  file(`=== email\n${old}\n`);
  expect(now().pending_proposal!.body).toContain('To: Priya Raman <priya@fernhill.example>');
  expect(now().pending_proposal!.body).toContain('Cc: sam@okafor.example');
  const card_id = await save({
    ...MAIL,
    to: 'gone@fernhill.example',
    body: 'Friday?',
  });
  file(card_id);
  expect((await view()).content).toMatchObject({
    from: { address: 'me@northlight.example' },
    to: [{ name: null, address: 'gone@fernhill.example' }],
    body: 'Friday?',
    other: [],
  });

  // An old version of the proposal can stay on screen, and it still shows its own email.
  expect(await h.shown(old)).toMatchObject({ state: 'dropped', content: { body: MAIL.body } });

  // The old email, an agent, and an approval without a press send nothing.
  expect((await press('send', old)).statusCode).toBe(409);
  expect((await press('send', card_id, {}, h.headers)).body).toContain('agent_forbidden');
  expect((await press('send', card_id, { proposal_id: 1 })).statusCode).toBe(409);
  expect(decide('approve')).toMatchObject({ outcome: 'refused' });
  expect(gmail.outbox).toEqual([]);

  // A refusal of Gmail keeps the proposal, and Send again is one press.
  gmail.refuses_mail_to.add('gone@fernhill.example');
  expect((await press('send', card_id, { message: 'Call her after.' })).statusCode).toBe(200);
  await settled('failed');
  // Risk: the User has to write the note again, or another device does not know it.
  expect((await view()).note).toBe('Call her after.');
  expect(now().stage).toBe(h.stage);
  // A screen that still shows "ready" does not know that it failed.
  expect((await press('send', card_id)).statusCode).toBe(409);
  // Risk: one fault of the database after the send locks the proposal until a restart.
  const faults = { result: "connection_cards WHEN json_extract(NEW.body,'$.state')='sent'" };
  const fault = (name: string, on: string) =>
    database.write((tx) =>
      tx.run(
        `CREATE TRIGGER ${name} BEFORE UPDATE ON ${on} BEGIN SELECT RAISE(ABORT,'invented ${name}'); END`,
      ),
    );
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const repaired = async (name: string) => {
    await vi.waitFor(() => expect(JSON.stringify(log.mock.calls)).toContain(`invented ${name}`));
    database.write((tx) => tx.run(`DROP TRIGGER ${name}`));
  };
  fault('result', faults.result);
  fault('approval', 'tickets WHEN NEW.stage<>OLD.stage');
  const again = () => press('send', card_id, { state: 'failed', message: 'Call him after.' });
  const presses = await Promise.all([again(), again()]);
  expect(presses.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
  await repaired('result');
  await repaired('approval');
  await settled('sent');
  await vi.waitFor(() => expect(now().stage).not.toBe(h.stage));
  expect(gmail.outbox).toHaveLength(1);
  expect(now().field_approvals[field]).toMatchObject({ principal: OWNER });
  expect(now().field_values[field]).toContain('Friday?');
  const page = database.read((sql) => workspace_ticket(sql, ticket.id, OWNER));
  expect(page).toMatchObject({ field_approvals: { [field]: { outcome: 'sent' } } });
  expect(worker_notes()).toContain('Do not send it again');
  expect(worker_notes()).toContain('Call him after.');
  expect(() =>
    edit(database, ticket, {
      field_values: { [field]: 'Other' },
      replaced_field_values: { [field]: now().field_values[field]! },
    }),
  ).toThrow('went out');
});

// Risk: after a lost answer the card says "failed", or a stop of the home leaves a sent email that
// waits for Send again. Gap: no other proposal has an effect outside the home.
test('an email that possibly went out stays unknown until the User says what happened', async () => {
  const { database, field, gmail, proposals, save, file, press, decide, now, settled, ...h } =
    await home();
  gmail.goes_silent.add('silent@fernhill.example');
  const silent = { ...MAIL, to: 'silent@fernhill.example' };
  const first = await save(silent);
  file(first);
  await press('send', first);
  await settled('unknown');
  // Another screen slept, and still shows an earlier state. Only the User's answer opens Send again.
  for (const state of ['waits', 'failed'])
    expect((await press('send', first, { state })).statusCode).toBe(409);
  expect((await h.view()).state).toBe('unknown');
  expect(gmail.outbox).toHaveLength(1);
  // Risk: the question goes away with the Ticket.
  const remove = () =>
    database.write((tx) => apply(tx, 'delete', h.ticket.id, { principal: OWNER, now: 100 }));
  expect(remove).toThrow('Nobody knows if the email');
  const next = await save(silent);
  expect(() => file(next)).toThrow('Nobody knows');
  // "It did not go out" sends nothing. It gives the same email back, ready for a press.
  expect((await press('result', first, { went_out: false })).statusCode).toBe(200);
  const { card_id, state } = await h.view();
  expect(state).toBe('waits');
  expect((await press('send', first)).statusCode).toBe(409);
  expect(gmail.outbox).toHaveLength(1);
  gmail.goes_silent.add('silent@fernhill.example');
  await press('send', card_id);
  await settled('unknown');

  // Sent back: this email never goes out, and the Worker hears that nobody knows.
  expect(decide('send_back', { message: 'Write to Sam.' })).toMatchObject({ outcome: 'applied' });
  expect(h.worker_notes()).toContain('Nobody knows if the last one went out');
  expect((await press('send', card_id)).statusCode).toBe(409);
  expect(gmail.outbox).toHaveLength(2);

  await h.copied();
  // The home stops after Gmail answered and before the approval. The next start approves.
  const round = now().workflow.stages.find(({ id }) => id === now().stage)!.gating_field!;
  const last = await save();
  file(last, now().proposal_id);
  const { stage } = now();
  database.write((tx) =>
    tx.run(
      `UPDATE connection_cards SET body=json_set(body,'$.state','sent','$.sent_at',100,'$.note','Call Sam.')
        WHERE card_id=?`,
      [last],
    ),
  );
  expect(decide('send_back')).toMatchObject({ outcome: 'refused' });
  // A damaged Ticket must not stop the start of the home.
  const { pending_proposal } = database.read((sql) =>
    sql.get<{ pending_proposal: string }>('SELECT pending_proposal FROM tickets WHERE id=?', [
      h.ticket.id,
    ]),
  )!;
  const damage = (text: string, reason: string | null) =>
    database.write((tx) =>
      tx.run('UPDATE tickets SET pending_proposal=?,integrity_error_reason=? WHERE id=?', [
        text,
        reason,
        h.ticket.id,
      ]),
    );
  for (const reason of ['unreadable', null]) {
    damage('{', reason);
    proposals.catch_up();
  }
  damage(pending_proposal, null);
  proposals.catch_up();
  expect(h.worker_notes()).toContain('Call Sam.');
  expect(now().stage).not.toBe(stage);
  expect(now().field_approvals[round]).toMatchObject({ principal: OWNER });
  expect(gmail.outbox).toHaveLength(2);

  // A saved email that no proposal took does not wait for ever.
  database.write((tx) => drop_unused_drafts(tx, 100 + 24 * 60 * 60));
  expect(database.read((sql) => read_draft(sql, next)).state).toBe('dropped');

  // Risk: a step after the email starts, or an email goes out, that the User did not send. Gap: above,
  // the email is all of its stage, and the ID is all of its text.
  const text = (id: string) => ({ id, kind: 'text', label: id, guidance: 'Words.' });
  const refused = (...structure: object[]) => read_stage_settings({ structure }).problems.join();
  const email = { ...text('email'), kind: 'draft' };
  expect(refused(text('room'), email)).toBe('');
  expect(refused(email, text('room'))).toContain('must be the last part');
  const html = { ...text('page'), kind: 'html' };
  const rooms = (...parts: object[]) => ({ ...text('rooms'), kind: 'items', parts });
  expect(refused(html, email)).toContain('cannot stand beside');
  expect(refused(rooms(text('name'), html), email)).toContain('cannot stand beside');
  expect(refused(rooms(text('name')), email)).toBe('');
  const job = await home([text('room')], [text('answer'), text('price')]);
  const booking = await job.save(silent);
  job.gmail.goes_silent.add('silent@fernhill.example');
  job.file(`=== room\nThe Garden Room.\n=== email\n${booking}\n`);
  expect(job.now().pending_proposal!.body).toMatch(/The Garden Room\.[^]*To: silent@/);
  await job.press('send', booking);
  await job.settled('unknown');
  expect((await job.press('result', booking, { went_out: false })).statusCode).toBe(200);
  expect(job.now().stage).toBe(job.stage);
  expect(await job.view()).toMatchObject({ state: 'waits' });
  expect(job.decide('send_back', { message: 'The other room.' })).toMatchObject({
    outcome: 'applied',
  });
  await job.copied();
  const room = job.now().workflow.stages.find(({ id }) => id === job.now().stage)!;
  // The parts before it stay after a send back. The email does not.
  expect(() => job.file('=== room\nThe Print Loft.', job.now().proposal_id)).toThrow();
  const second = await job.save();
  job.file(`=== email\n${second}`, job.now().proposal_id);
  expect(job.now().pending_proposal!.body).toContain('The Garden Room.');
  await job.press('send', second);
  await job.settled('sent', room.gating_field!);
  await vi.waitFor(() => expect(job.now().stage).not.toBe(room.id));
  const after = job.now().stage;
  // A text of another stage that ends with the ID of a sent email approves nothing.
  job.file(`=== answer\nYes.\n=== price\n${second}`);
  job.proposals.catch_up();
  expect(job.now().stage).toBe(after);
  expect(job.now().pending_proposal).not.toBeNull();
  expect(job.gmail.outbox).toHaveLength(2);

  // The User looked in their mail, and it went out.
  const other = await home();
  other.gmail.goes_silent.add('silent@fernhill.example');
  const seen = await other.save(silent);
  other.file(seen);
  await other.press('send', seen, { message: 'Call Priya.' });
  await other.settled('unknown');
  const said = await other.press('result', seen, { went_out: true, message: 'Call Priya.' });
  expect(said.statusCode).toBe(200);
  expect(await other.shown(seen)).toMatchObject({ state: 'sent', sent_at: null });
  const page = other.database.read((sql) => workspace_ticket(sql, other.ticket.id, OWNER));
  expect(page).toMatchObject({ field_approvals: { [other.field]: { outcome: 'said_sent' } } });
  for (const words of ['The User says that it went out', 'Call Priya.'])
    expect(other.worker_notes()).toContain(words);

  // Risk: the card of a reply shows a message that the home must not read.
  const reply = await home();
  reply.gmail.threads.set('t1', [{ sender: 'Priya', messageText: 'Lunch?' }]);
  const { cc: _, ...answer } = MAIL;
  const answers = await reply.save({ ...answer, threadId: 't1' }, 'reply_to_thread');
  reply.file(answers);
  const earlier = () => reply.proposals.earlier(reply.ticket.id, answers);
  expect(await earlier()).toMatchObject({ text: 'Lunch?' });
  const reads = reply.gmail.calls.length;
  const change = (sql: string) => reply.database.write((tx) => tx.run(sql));
  change("UPDATE connection_accounts SET permission='custom',custom_base='changes'");
  change("INSERT INTO connection_tool_choices VALUES('main','fetch_message_by_thread_id','off')");
  expect(await earlier()).toBeNull();
  change('DELETE FROM connection_tool_choices');
  expect(await earlier()).toMatchObject({ text: 'Lunch?' });
  // Another person signed in, so the thread is one of another mailbox.
  const [login] = reply.gmail.logins.values();
  reply.gmail.logins.set('login2', { ...login!, person: 'other@person.example' });
  change(
    "UPDATE connection_accounts SET connector_id='login2',provider_account_id='other@person.example'",
  );
  expect(await earlier()).toBeNull();
  expect(reply.gmail.calls).toHaveLength(reads + 1);
});

// Risk: a Worker that designs its card brings an email to a stage without the User. Gap: the rules
// for the Reviewer look only at the parts that the author gave.
test('a Worker cannot bring an email to a stage whose author did not ask for one', async () => {
  const h = await home([], [], { design: { by: 'worker' } });
  const words = { id: 'words', kind: 'text', label: 'Words', guidance: 'Words.' };
  const email = { id: 'email', kind: 'draft', label: 'Email', guidance: 'One email.' };
  const id = await h.save();
  const bring = (...structure: object[]) =>
    h.file(`=== words\nHello.\n=== email\n${id}\n`, null, { structure });
  expect(() => bring(email)).toThrow('Only the author of the Stage');
  expect(() => bring(words, email)).toThrow('Only the author of the Stage');
  edit(h.database, h.ticket, { stage_reviewers: { [h.stage]: null } });
  expect(() => bring(email)).toThrow('Only the author of the Stage');
  expect(h.now().stage).toBe(h.stage);
  expect(h.now().pending_proposal).toBeNull();
  expect(h.gmail.outbox).toEqual([]);
});
