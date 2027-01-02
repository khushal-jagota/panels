/** Risk: An agent-created Manager or Ticket can leave no chat entry, or an entry for a refused creation. A drafted
 *  package can leave no card or a card for each draft, or an open page can miss the new draft. A Ticket
 *  for the cloud can wait for a setup that nobody asks for, or its card can stay after the setup. */
import { expect, test } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { loadConfig } from '../core/config.ts';
import { RealClock } from '../core/clock.ts';
import { manager_agent_key } from '../managers/supervisors.ts';
import { routes as managers } from '../managers/routes.ts';
import { create_manager } from '../managers/data.ts';
import { is_record } from '../core/records.ts';
import { CODING_PACKAGE } from '../packages/coding/package.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket, read_ticket_by_conversation_id } from '../tickets/data/index.ts';
import { routes as packages } from '../packages/routes.ts';
import { routes } from '../tickets/routes.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { bind_cloud_computers } from '../cloud/bound.ts';
import { insert_cloud_computer } from '../cloud/data.ts';
import { turn_cloud } from '../cloud/switch.ts';
import { bind_cloud_setup } from '../cloud_setup/bound.ts';
import { CloudSetup } from '../cloud_setup/index.ts';
import { ConnectionCards } from '../connections/cards/index.ts';
import { pendingAsk } from '../navigation/data/derivation_helpers.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { setup } from './conversation_core_fixture.ts';

test('an agent creation records the real Manager or Ticket in the chat that asked, and only there', async () => {
  let changes = 0;
  const f = setup({ database: { onChange: () => (changes += 1) } });
  const conversation_id = 'creating-chat';
  await f.core.start_conversation(
    new ConversationStartRequest({
      account_id: 'codex',
      conversation_id,
      model: 'model',
      workspace_folder: '/w',
    }),
  );
  f.database.write((tx) =>
    tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
      'manager_chief',
      conversation_id,
    ]),
  );
  const app = await createApp(
    loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1', REGULAR_STAFF_DB_PATH: f.database_path }),
    {
      database: f.database,
      conversationSystem: f.core,
      areas: [routes, packages, managers].map((area) => ({ prefix: '/api', routes: area })),
    },
  );
  const headers = { Authorization: `Bearer ${issue_launch_token(f.database, conversation_id)}` };
  const create = (payload: Record<string, unknown>, as: Record<string, string>) =>
    app.inject({ method: 'POST', url: '/api/tickets', headers: as, payload });
  const entries = () =>
    f.store
      .read_events_after(conversation_id, 0)
      .map((row) => ({ ...row.payload }) as Record<string, unknown>);
  try {
    const ticket = { title: 'Named in the chat', brief: 'Brief', worker_type: 'coding' };
    expect((await create({ ...ticket, worker_type: 'absent' }, headers)).statusCode).toBe(400);
    expect((await create(ticket, {})).statusCode).toBe(200);
    expect(entries()).toEqual([]);
    const orchard = f.database.write((tx) => {
      tx.run(
        "INSERT OR REPLACE INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','model','medium')",
      );
      return create_manager(tx, { title: 'Orchard', project_id: null, clock: new RealClock() }).id;
    });
    const supervisor = { kind: 'manager', id: orchard };
    const created = await create(
      { ...ticket, manager: supervisor, ceiling_holder: supervisor, ceiling: 'what_changes' },
      headers,
    );
    expect(created.statusCode).toBe(200);
    expect(entries()).toEqual([
      { kind: 'ticket_created', ticket_id: created.json().id, title: 'Named in the chat' },
    ]);

    // Only an accepted handoff can leave a creation event in the source Ticket's chat, and it
    // must not start a step on the new Ticket.
    const chat = 'worker-chat';
    await f.core.start_conversation(
      new ConversationStartRequest({
        account_id: 'codex',
        conversation_id: chat,
        model: 'model',
        workspace_folder: '/w',
      }),
    );
    f.database.write((tx) =>
      apply(tx, 'conversation_started', created.json().id, {
        conversation_id: chat,
        backend: 'codex',
        model: 'model',
        reasoning_effort: null,
        now: 1,
      }),
    );
    const worker = { Authorization: `Bearer ${issue_launch_token(f.database, chat)}` };
    const handoff = {
      ...ticket,
      title: 'Follow up',
      ceiling_holder: OWNER,
    };
    for (const invalid of [{ brief: '  ' }, { ceiling: 'what_changes' }])
      expect((await create({ ...handoff, ...invalid }, worker)).statusCode).toBe(400);
    const child = await create(handoff, worker);
    expect(child.statusCode).toBe(200);
    expect(f.database.read((sql) => read_ticket(sql, child.json().id))).toMatchObject({
      stage: 'needs_brief',
      ceiling: 'needs_brief',
      manager_id: supervisor.id,
      ceiling_holder: handoff.ceiling_holder,
      pending_proposal: {
        field: 'brief',
        body: ticket.brief,
        proposed_by: `ticket:${created.json().id}`,
      },
      step_attempt: null,
    });
    expect(f.database.read((sql) => read_ticket_by_conversation_id(sql, chat).id)).toBe(
      created.json().id,
    );
    const delegated = await create({ ...handoff, manager: CHIEF, ceiling_holder: CHIEF }, worker);
    expect(delegated.statusCode).toBe(200);
    expect(delegated.json()).toMatchObject({ manager: CHIEF, ceiling_holder: CHIEF });
    expect(f.store.read_events_after(chat, 0).map((row) => row.payload)).toEqual([
      { kind: 'ticket_created', ticket_id: child.json().id, title: handoff.title },
      { kind: 'ticket_created', ticket_id: delegated.json().id, title: handoff.title },
    ]);

    const ticket_id: string = created.json().id;
    const stage = f.database.read((sql) => read_ticket(sql, ticket_id).stage);
    const proposed = await app.inject({
      method: 'POST',
      url: `/api/tickets/${ticket_id}/propose`,
      headers: worker,
      payload: { body: 'The plan', expected_stage: stage },
    });
    expect(proposed.statusCode).toBe(200);
    const pending = f.database.read((sql) => read_ticket(sql, ticket_id));
    const field = pending.pending_proposal!.field;
    const label = pending.workflow.fields.find((each) => each.id === field)!.label;
    const named = { ticket_id, ticket_title: 'Named in the chat', field_label: label };
    expect(f.store.read_events_after(chat, 0).map((row) => row.payload)).toEqual([
      expect.objectContaining({ kind: 'ticket_created' }),
      expect.objectContaining({ kind: 'ticket_created' }),
      { kind: 'proposal_filed', ...named, text: 'The plan' },
    ]);
    for (const decision of ['approve', 'send_back']) {
      const old = await app.inject({
        method: 'POST',
        url: `/api/tickets/${ticket_id}/decision-operations/op-1`,
        headers,
        payload: {
          decision,
          field,
          proposal_id: Number(pending.proposal_id),
          message: 'Keep the proposal.',
          attachments: [
            { piece: 'file', data: 'YQ==', file_name: 'review.txt', media_type: 'text/plain' },
          ],
        },
      });
      expect(old.statusCode).toBe(422);
      expect(old.json()).toEqual({ detail: 'This file was sent in an old way. Attach it again.' });
      expect(f.database.read((sql) => read_ticket(sql, ticket_id).pending_proposal)).toEqual(
        pending.pending_proposal,
      );
    }
    const decide = (operation: string) =>
      app.inject({
        method: 'POST',
        url: `/api/tickets/${ticket_id}/decision-operations/${operation}`,
        headers,
        payload: {
          decision: 'send_back',
          field,
          proposal_id: Number(pending.proposal_id),
          message: 'Name the gate.',
        },
      });
    expect((await decide('op-1')).json().receipt.outcome).toBe('applied');
    expect((await decide('op-1')).json().receipt.outcome).toBe('applied');
    expect((await decide('op-2')).json().receipt.outcome).toBe('refused');
    expect(entries().slice(1)).toEqual([
      { kind: 'proposal_decided', ...named, decision: 'send_back' },
    ]);
    expect(f.store.read_events_after(chat, 0)).toHaveLength(3);

    const author = 'author-chat';
    await f.core.start_conversation(
      new ConversationStartRequest({
        account_id: 'codex',
        conversation_id: author,
        model: 'model',
        workspace_folder: '/w',
      }),
    );
    f.database.write((tx) =>
      tx.run('UPDATE agents SET conversation_id=? WHERE agent_key=?', [
        author,
        manager_agent_key(orchard),
      ]),
    );
    const { avatar: _avatar, colour: _colour, ...text } = CODING_PACKAGE;
    // A Manager must take the HTML of a card out of its own package.
    const draft = {
      ...text,
      ticket_types: text.ticket_types.map(({ line, definition }) => ({
        line,
        definition: {
          ...definition,
          stages: definition.stages.map((stage) => {
            const { design, ...rest } = stage;
            return is_record(design) && 'html' in design ? rest : stage;
          }),
        },
      })),
    };
    for (const line of ['First line', 'Second line']) {
      const before = changes;
      const saved = await app.inject({
        method: 'PUT',
        url: `/api/managers/${orchard}/package`,
        headers: { Authorization: `Bearer ${issue_launch_token(f.database, author)}` },
        payload: { ...draft, line },
      });
      expect(saved.json().draft.line).toBe(line);
      expect(changes).toBeGreaterThan(before);
    }
    expect(f.store.read_events_after(author, 0).map((row) => row.payload)).toEqual([
      { kind: 'package_drafted', manager_id: orchard, title: 'Coding' },
    ]);

    f.database.write((tx) => turn_cloud(tx, true));
    let missing = true;
    bind_cloud_computers(f.database, {
      reserve: (tx: TransactionSql) => insert_cloud_computer(tx, null, 1),
      needs_setup: () => missing,
    } as never);
    const now = () => 1;
    const { core, database } = f;
    const cards = new ConnectionCards({
      database,
      core,
      writes: new ConversationHttpWriteScope(),
      now,
    });
    const setup_of_cloud = new CloudSetup({ database, changes: new ChangeSignal(), cards });
    bind_cloud_setup(database, setup_of_cloud);
    const in_cloud = { machine_id: 'cloud', employee_backend: 'codex', employee_launch_model: 'm' };
    const by_author = { Authorization: `Bearer ${issue_launch_token(database, author)}` };
    const add = async (title: string) => {
      const made = await create({ ...ticket, title, ...in_cloud }, by_author);
      expect(made.statusCode, made.body).toBe(200);
      return made.json().id as string;
    };
    const asked = () =>
      f.store
        .read_events_after(author, 0)
        .map(({ payload }) => payload as unknown as Record<string, any>)
        .filter(({ kind }) => kind === 'connection_card')
        .map(({ card }) => [card.card.ticket_title, card.state]);
    // It would wait for a sign-in that nobody can make.
    const refused = await create(
      { ...ticket, title: 'Other', ...in_cloud, employee_backend: 'cline' },
      by_author,
    );
    expect([refused.statusCode, refused.body]).toEqual([
      400,
      expect.stringContaining('Cline cannot run in the cloud.'),
    ]);
    const first = await add('First');
    await add('Second');
    await setup_of_cloud.settle();
    expect(asked()).toEqual([['First', 'pending']]);
    // Review shows one card of a chat, and a setup must not hide a later question there.
    const shown = () => {
      const body = database.read((sql) => pendingAsk(sql, author))?.body;
      return body?.kind === 'connection_card' ? body.card.card.type : null;
    };
    expect(shown()).toBe('cloud_setup');
    database.write((tx) =>
      tx.run(
        `INSERT INTO connection_cards SELECT 'later',conversation_id,requester_kind,requester_id,account_id,
          json_set(body,'$.card_id','later','$.card',json(?)),result,created_at+1,updated_at FROM connection_cards`,
        [
          JSON.stringify({
            type: 'script',
            service: 's',
            service_name: 'S',
            account_id: 'a',
            account_name: null,
            script_id: 'i',
            script_name: 'n',
            script_sha256: 'h',
          }),
        ],
      ),
    );
    expect(shown()).toBe('script');
    database.write((tx) => tx.run("DELETE FROM connection_cards WHERE card_id='later'"));
    // The card asks for both Tickets, so it goes to the other one when its own leaves the cloud.
    database.write((tx) =>
      tx.run(
        'UPDATE tickets SET machine_id=(SELECT machine_id FROM tickets WHERE id=?) WHERE id=?',
        [delegated.json().id, first],
      ),
    );
    await setup_of_cloud.settle();
    expect(asked().at(-1)).toEqual(['Second', 'pending']);
    missing = false;
    await setup_of_cloud.settle();
    await add('Third');
    expect(asked().at(-1)).toEqual(['Second', 'connected']);
    expect(asked().some(([title]) => title === 'Third')).toBe(false);

    f.core.write_admission.close('update', 'sealed');
    const brief = f.database.read((sql) => read_ticket(sql, delegated.json().id));
    const approved = await app.inject({
      method: 'POST',
      url: `/api/tickets/${brief.id}/decision-operations/op-3`,
      headers,
      payload: {
        decision: 'approve',
        field: brief.pending_proposal!.field,
        proposal_id: Number(brief.proposal_id),
        next_holder: CHIEF,
        next_ceiling: 'needs_implementation',
      },
    });
    expect(approved.json().receipt.outcome).toBe('applied');
    expect(f.database.read((sql) => read_ticket(sql, brief.id).pending_proposal)).toBeNull();
    f.core.write_admission.reopen('update');
    expect(entries()).toHaveLength(2);
    expect(f.store.read_events_after(chat, 0)).toHaveLength(3);

    const createManager = (title: string) =>
      app.inject({
        method: 'POST',
        url: '/api/managers',
        headers,
        payload: { title, frame: '' },
      });
    expect((await createManager('')).statusCode).toBe(400);
    const manager = await createManager('Field notes');
    expect(manager.statusCode).toBe(200);
    expect(entries().slice(2)).toEqual([
      { kind: 'manager_created', manager_id: manager.json().id, title: 'Field notes' },
    ]);
  } finally {
    await app.close();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
