// Makes the private copy that the import of past work reads. It only reads the backup.
// Use: node make_copy.ts <database of a backup> <files folder of the home> <new private folder> [left out]
// The last file names the messages that must teach nothing: a conversation and a sequence on each line.
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  conversation_event_payload_from_canonical_json,
  conversation_event_payload_to_canonical_json,
} from '../../../conversation/record/codec.ts';
import { ConversationEventKind, PromptEventPayload } from '../../../conversation/events.ts';
import { message_content_text } from '../../../conversation/message_content.ts';
import { createDatabaseFromSeed } from '../../../core/database/index.ts';
import type { ApplicationSchemaSeed, TransactionSql } from '../../../core/database/contracts.ts';
import type { TicketFieldApprovals, TicketFieldValues } from '../../../tickets/contracts.ts';
import { linked_files } from '../../../tickets/logic/proposal_parts/linked_files.ts';
import { add_round, rounds_of } from '../../../tickets/logic/rules/rounds.ts';
import { workflow_from_row } from '../../../worker_types/store.ts';
import {
  decided_text,
  FILED_PROPOSALS,
  filings_in,
  type FiledProposals,
  is_only_a_command,
  old_sender,
  refusals_in_step,
  type Filing,
  type Sender,
} from './old_records.ts';
import { without_secrets } from './secrets.ts';

const [backup, files, folder, left_out_file] = process.argv
  .slice(2)
  .map((path) => resolve(path)) as [string, string, string, string?];
const left_out = new Set(
  left_out_file ? readFileSync(left_out_file, 'utf8').split('\n').filter(Boolean) : [],
);
if (existsSync(folder)) throw new Error('The private folder must not exist.');
mkdirSync(folder, { recursive: true, mode: 0o700 });
// Nothing else writes in a backup, and this way SQLite makes no file beside it.
const address = pathToFileURL(backup);
address.searchParams.set('immutable', '1');
const old = new DatabaseSync(address, { readOnly: true });
type Row = Record<string, string | number | null>;
const all = <T = Row>(sql: string, ...values: (string | number)[]) =>
  old.prepare(sql).all(...values) as T[];

const counts: Record<string, number> = {};
const count = (name: string, more = 1) => (counts[name] = (counts[name] ?? 0) + more);
function clean(text: string): string {
  const { text: without, found } = without_secrets(text);
  if (found) count('keys taken out', found);
  return without;
}
const clean_json = (json: string) =>
  JSON.stringify(JSON.parse(json), (_, value: unknown) =>
    typeof value === 'string' ? clean(value) : value,
  );

const LINE_KINDS = [
  'agent_message',
  'message_to_owner',
  'message_to_agent',
  'user_input_requested',
  'user_input_answered',
  'model_changed',
  'ticket_created',
];
const LONG_WAIT_SECONDS = 600;
interface EventRow {
  sequence: number;
  kind: string;
  payload: string;
  created_at: number;
}
const events_of = (conversation_id: string, kinds: readonly string[]) =>
  all<EventRow>(
    `SELECT sequence,kind,payload,created_at FROM conversation_events
     WHERE conversation_id=? AND kind IN (${kinds.map((kind) => `'${kind}'`).join(',')}) ORDER BY sequence`,
    conversation_id,
  );
interface Step extends EventRow {
  conversation_id: string;
  title: string;
  detail: string | null;
  finish: EventRow | undefined;
  failed: boolean;
}
function steps_of(conversation_id: string): Step[] {
  const rows = events_of(conversation_id, ['tool_call_started', 'tool_call_finished']);
  const read = rows.map((row) => ({ row, payload: JSON.parse(row.payload) as Row }));
  const finished = new Map(
    read.flatMap(({ row, payload }) =>
      row.kind === 'tool_call_finished' ? [[payload.tool_call_id, { row, payload }] as const] : [],
    ),
  );
  return read.flatMap(({ row, payload }) => {
    if (row.kind !== 'tool_call_started') return [];
    const finish = finished.get(payload.tool_call_id!);
    return [
      {
        ...row,
        conversation_id,
        title: String(payload.title ?? ''),
        detail: payload.detail as string | null,
        finish: finish?.row,
        failed: finish?.payload.tool_call_status === 'failed',
      },
    ];
  });
}

/** Writes one conversation with its senders, and gives back the old refusals that its steps name. */
interface OldRefusal {
  readonly at: number;
  readonly by: Sender;
  readonly field: string;
  readonly message: string;
}
function copy_conversation(tx: TransactionSql, conversation_id: string): OldRefusal[] {
  const [row] = all('SELECT * FROM conversations WHERE conversation_id=?', conversation_id);
  tx.run(
    `INSERT INTO conversations(conversation_id,backend_key,model,reasoning_effort,workspace_folder,access,created_at,machine_id)
     VALUES(?,?,?,?,'/',?,?,?)`,
    [
      conversation_id,
      row!.backend_key!,
      row!.model!,
      row!.reasoning_effort!,
      row!.access!,
      row!.created_at!,
      row!.machine_id!,
    ],
  );
  const add = ({ sequence, kind, created_at }: EventRow, payload: string) =>
    tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
      conversation_id,
      sequence,
      kind,
      payload,
      created_at,
    ]);
  const refusals: OldRefusal[] = [];
  for (const event of events_of(conversation_id, ['prompt', ...LINE_KINDS])) {
    if (left_out.has(`${conversation_id} ${event.sequence}`)) {
      count('messages left out');
      continue;
    }
    if (event.kind !== 'prompt') {
      add(event, clean_json(event.payload));
      continue;
    }
    const payload = conversation_event_payload_from_canonical_json(
      ConversationEventKind.prompt,
      clean_json(event.payload),
    ) as PromptEventPayload;
    const text = message_content_text(payload.content);
    const sender = payload.sender ? null : old_sender(payload.sender_label, text, event.created_at);
    if (!payload.sender && !sender) {
      for (const { by, stage, message } of refusals_in_step(text))
        refusals.push({ at: event.created_at, by, field: stage.replace(/^needs_/, ''), message });
      continue;
    }
    if (is_only_a_command(text)) continue;
    if (sender?.kind === 'owner') count('messages with a label only');
    add(
      event,
      conversation_event_payload_to_canonical_json(
        sender ? new PromptEventPayload({ ...payload, sender }) : payload,
      ),
    );
  }
  return refusals;
}

interface Decision {
  readonly operation_id: string;
  readonly at: number;
  readonly by: Sender;
  readonly field: string;
  readonly decision: string;
  readonly message: string;
}
/** The first review that has a record. Older ones are in the steps of the Workers. */
const [first_review] = all<{ at: number }>('SELECT min(created_at) AS at FROM api_operations');
const same_columns = (table: string, tx: TransactionSql) => {
  const names = (rows: readonly { name: string }[]) => rows.map(({ name }) => name);
  const present = new Set(
    names(all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)),
  );
  return names(tx.all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)).filter(
    (name) => present.has(name),
  );
};
function insert(tx: TransactionSql, table: string, columns: readonly string[], row: Row): void {
  tx.run(
    `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`,
    columns.map((name) => row[name] ?? null),
  );
}

const TEXTS = ['.html', '.md', '.txt', '.svg'];
const PICTURES = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
function copy_files(ticket_id: string, text: string): void {
  for (const path of linked_files(ticket_id, text)) {
    const from = join(files, 'tickets', ticket_id, path);
    const to = join(folder, 'files/tickets', ticket_id, path);
    const kind = extname(path).toLowerCase();
    if (existsSync(to) || !path.startsWith('artifacts/') || !existsSync(from)) continue;
    if (!TEXTS.includes(kind) && !PICTURES.includes(kind)) continue;
    mkdirSync(dirname(to), { recursive: true });
    if (TEXTS.includes(kind)) writeFileSync(to, clean(readFileSync(from, 'utf8')));
    else cpSync(from, to, { dereference: true });
    count('files of proposals');
  }
}

/** The copy has no steps, so the lists for a reader find here what a Ticket filed. */
const filed: FiledProposals = {};
/** One finished Ticket. Each refused proposal gets a round of its own, as new work has it. */
function copy_ticket(tx: TransactionSql, id: string, columns: readonly string[]): void {
  const [row] = all('SELECT * FROM tickets WHERE id=?', id);
  const conversations = all<{ conversation_id: string }>(
    'SELECT conversation_id FROM ticket_conversations WHERE ticket_id=?',
    id,
  ).map((one) => one.conversation_id);
  const refusals = conversations.flatMap((conversation) => copy_conversation(tx, conversation));
  const steps = conversations.flatMap(steps_of);
  const filings: Filing[] = filings_in(
    steps
      .sort((a, b) => a.created_at - b.created_at)
      .map((step) => ({ ...step, at: step.created_at })),
  );
  filed[id] = filings.map(({ at, text }) => ({ at, text: text && clean(text) }));

  const seen = new Set<string>();
  const decisions: Decision[] = refusals
    .filter(({ at, field, message }) => {
      const key = `${field}\n${message}`;
      if (at >= first_review!.at || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((refusal, index) => ({
      ...refusal,
      operation_id: `old_${id}_${index}`,
      decision: 'send_back',
    }));
  for (const operation of all(
    "SELECT * FROM api_operations WHERE ticket_id=? AND json_extract(receipt_json,'$.outcome')='applied' ORDER BY created_at,rowid",
    id,
  )) {
    const command = JSON.parse(String(operation.command_json)) as Row;
    if (typeof command.field === 'string')
      decisions.push({
        operation_id: String(operation.operation_id),
        at: Number(operation.created_at),
        by: { kind: operation.actor_kind, id: operation.actor_id } as Sender,
        field: command.field,
        decision: String(command.decision),
        message: clean(typeof command.message === 'string' ? command.message : ''),
      });
  }

  let workflow = workflow_from_row({ workflow_json: String(row!.workflow_json) });
  const values = JSON.parse(clean_json(String(row!.field_values))) as TicketFieldValues;
  const approvals = JSON.parse(String(row!.field_approvals)) as TicketFieldApprovals;
  const round_of = new Map<string, string>();
  const renamed = new Map<string, string>();
  for (const [field, group] of Map.groupBy(decisions, (one) => one.field)) {
    const stage = workflow.stages.find((one) => one.gating_field === field);
    if (!stage) continue;
    const sent_back = group.filter(({ decision }) => decision === 'send_back');
    let last = stage.id;
    for (const _ of sent_back) ({ workflow, stage: last } = add_round(workflow, last));
    const rounds = rounds_of(workflow, stage).map(({ gating_field }) => gating_field!);
    const [final, approval] = [values[field], approvals[field]];
    delete values[field];
    delete approvals[field];
    if (final !== undefined) values[rounds.at(-1)!] = final;
    if (approval) approvals[rounds.at(-1)!] = approval;
    renamed.set(field, rounds.at(-1)!);
    for (const one of group) round_of.set(one.operation_id, rounds.at(-1)!);
    for (const [index, one] of sent_back.entries()) {
      const round = rounds[index]!;
      round_of.set(one.operation_id, round);
      const before = decisions.filter(({ at }) => at < one.at).at(-1)?.at ?? 0;
      const text = decided_text(filings, { field, after: before, at: one.at });
      const users = one.by.kind === 'owner';
      if (users) count(text ? 'refused by the User, text found' : 'refused by the User, not kept');
      if (!text) continue;
      values[round] = clean(text);
      approvals[round] = {
        method: 'sent_back',
        principal: one.by,
        display_label: users ? 'User' : one.by.kind,
        sent_back: { operation_id: one.operation_id },
      };
    }
    // The same way of reading the steps, where the true text is known.
    const approved = group.at(-1);
    if (approved?.decision === 'approve' && final) {
      const before = decisions.filter(({ at }) => at < approved.at).at(-1)?.at ?? 0;
      const text = decided_text(filings, { field, after: before, at: approved.at });
      const plain = (one: string) => one.replace(/\s+/g, ' ').trim();
      if (text)
        count(plain(clean(text)) === plain(final) ? 'check: same as kept' : 'check: other text');
    }
  }
  insert(tx, 'tickets', columns, {
    ...row!,
    title: clean(String(row!.title)),
    recap: '',
    guidance: '',
    pending_proposal: null,
    // Nobody saved the version that an old Ticket had, and 0 says so.
    workflow_json: JSON.stringify({
      ...workflow,
      stages: workflow.stages.map((stage) => ({ version: 0, ...stage })),
    }),
    field_values: JSON.stringify(values),
    field_approvals: JSON.stringify(approvals),
  });
  for (const conversation of conversations)
    tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES(?,?)', [
      conversation,
      id,
    ]);
  for (const { operation_id, at, by, field, decision, message } of decisions)
    tx.run('INSERT INTO api_operations VALUES(?,?,?,?,?,?,?)', [
      id,
      operation_id,
      by.kind,
      by.id,
      JSON.stringify({ decision, field: round_of.get(operation_id) ?? field, message }),
      '{"outcome":"applied"}',
      at,
    ]);
  for (const table of ['ticket_filed_texts', 'ticket_filed_html'])
    for (const filed of all(`SELECT * FROM ${table} WHERE ticket_id=?`, id)) {
      const texts = Object.fromEntries(
        Object.entries(filed).map(([name, value]) => [
          name,
          ['filed_text', 'html'].includes(name) && typeof value === 'string' ? clean(value) : value,
        ]),
      );
      const field = renamed.get(String(filed.field)) ?? filed.field!;
      insert(tx, table, same_columns(table, tx), { ...texts, field });
    }
  for (const text of Object.values(values)) copy_files(id, text);
  // Only what the list of slow and failed steps reads.
  for (const {
    conversation_id,
    sequence,
    kind,
    created_at,
    payload,
    title,
    finish,
    failed,
  } of steps) {
    if (!finish || (!failed && finish.created_at - created_at <= LONG_WAIT_SECONDS)) continue;
    const { tool_call_id, tool_kind } = JSON.parse(payload) as Row;
    const started = { tool_call_id, tool_kind, title: clean(title.slice(0, 400)), detail: null };
    const end = JSON.parse(finish.payload) as Row;
    const detail = typeof end.detail === 'string' ? clean(end.detail.slice(0, 1000)) : null;
    const rows = [
      [sequence, kind, started, created_at],
      [finish.sequence, finish.kind, { ...end, detail }, finish.created_at],
    ] as const;
    for (const [at, name, value, time] of rows)
      tx.run(
        // Two steps can have the same number, and then they share their end.
        'INSERT OR IGNORE INTO conversation_events VALUES(?,?,?,?,?)',
        [conversation_id, at, name, JSON.stringify(value), time],
      );
  }
  for (const attempt of all(
    'SELECT ticket_id,stage,state,opened_at,updated_at FROM ticket_step_attempts WHERE ticket_id=?',
    id,
  ))
    insert(tx, 'ticket_step_attempts', Object.keys(attempt), { ...attempt, state: 'closed' });
}

const seed = JSON.parse(
  readFileSync(new URL('../../../core/database/application_schema.json', import.meta.url), 'utf8'),
) as ApplicationSchemaSeed;
const began = Date.now();
const database = createDatabaseFromSeed(join(folder, 'planner.db'), seed, (tx) => {
  // Signals and search have no reader here, and each row would pay for them.
  const triggers = tx.all<{ name: string; sql: string }>(
    "SELECT name,sql FROM sqlite_schema WHERE type='trigger'",
  );
  for (const { name } of triggers) tx.run(`DROP TRIGGER "${name}"`);
  for (const row of all('SELECT * FROM machines'))
    insert(tx, 'machines', ['machine_id', 'name', 'icon', 'color', 'is_home'], row);
  for (const row of all('SELECT * FROM projects'))
    insert(tx, 'projects', ['id', 'name', 'created_at', 'updated_at'], row);
  // A deleted Manager has no row, so its days and its conversations stay out.
  for (const row of all('SELECT * FROM managers'))
    insert(tx, 'managers', same_columns('managers', tx), {
      ...row,
      title: clean(String(row.title)),
      goal: '',
      recap: '',
      page: null,
      // The model of today did not do the work of an old day.
      manager_model: 'unknown',
    });
  for (const row of all('SELECT * FROM worker_types'))
    insert(tx, 'worker_types', same_columns('worker_types', tx), {
      ...row,
      definition_json: clean_json(String(row.definition_json)),
    });

  // A Worker type without its skill does not load.
  for (const row of all('SELECT * FROM managed_skills'))
    insert(
      tx,
      'managed_skills',
      same_columns('managed_skills', tx),
      Object.fromEntries(
        Object.entries(row).map(([name, value]) => [
          name,
          typeof value === 'string' ? clean(value) : value,
        ]),
      ),
    );

  const copied = new Set<string>();
  const talks = all<{ manager_id: string; conversation_id: string }>(
    `SELECT owner_id AS manager_id,conversation_id FROM conversation_history_catalog
       WHERE owner_kind='manager' AND owner_id IN (SELECT id FROM managers)
     UNION SELECT substr(agent_key,9),conversation_id FROM agents WHERE conversation_id IS NOT NULL
       AND substr(agent_key,1,8)='manager_' AND substr(agent_key,9) IN (SELECT id FROM managers)
     UNION SELECT 'chief',conversation_id FROM conversations
       WHERE instr(identity_environment_variables,'["PLAN_ACTOR","chief"]') OR instr(identity_environment_variables,'["PLAN_ACTOR", "chief"]')`,
  );
  for (const { manager_id, conversation_id } of talks) {
    if (!copied.has(conversation_id)) copy_conversation(tx, conversation_id);
    copied.add(conversation_id);
    tx.run('INSERT INTO conversation_history_catalog VALUES(?,?,?,?)', [
      'manager',
      manager_id,
      conversation_id,
      0,
    ]);
  }
  count('conversations of Managers and The Boss', copied.size);
  const columns = same_columns('tickets', tx);
  const has_words = `SELECT t.ticket_id FROM ticket_conversations t JOIN conversation_events e USING(conversation_id)
      WHERE e.kind='prompt' AND (json_extract(e.payload,'$.sender.kind')='owner'
        OR json_extract(e.payload,'$.sender_label')='owner' OR instr(e.payload,'Revision feedback from owner '))
    UNION SELECT ticket_id FROM api_operations WHERE actor_kind='owner'`;
  const tickets = all<{ id: string }>(
    `SELECT id FROM tickets WHERE done_at IS NOT NULL AND id IN (${has_words}) ORDER BY done_at`,
  );
  for (const { id } of tickets) copy_ticket(tx, id, columns);
  count('Tickets', tickets.length);
  for (const { blocking_ticket_id, blocked_ticket_id } of all('SELECT * FROM ticket_blocks'))
    tx.run(
      `INSERT INTO ticket_blocks SELECT ?1,?2 WHERE EXISTS(SELECT 1 FROM tickets WHERE id=?1) AND EXISTS(SELECT 1 FROM tickets WHERE id=?2)`
        .replaceAll('?1', '?')
        .replaceAll('?2', '?'),
      [blocking_ticket_id!, blocked_ticket_id!, blocking_ticket_id!, blocked_ticket_id!],
    );
  for (const { sql } of triggers) tx.run(sql);
});
database.close();
old.close();
writeFileSync(join(folder, FILED_PROPOSALS), JSON.stringify(filed));
writeFileSync(join(folder, 'copy.json'), JSON.stringify({ backup, counts }, null, 1));
console.log(counts, `${Math.round((Date.now() - began) / 1000)} s`);
