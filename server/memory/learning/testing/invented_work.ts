/** Finished Tickets and talks with invented words, for the test and for a trial with real models. */
import { randomUUID } from 'node:crypto';
import { OWNER } from '../../../core/contracts.ts';
import type { Database, TransactionSql } from '../../../core/database/contracts.ts';
import { conversation_event_payload_to_canonical_json } from '../../../conversation/record/codec.ts';
import { PromptDeliveryMode } from '../../../conversation/contracts.ts';
import {
  AgentMessageEventPayload,
  MessageToAgentEventPayload,
  MessageToOwnerEventPayload,
  PromptEventPayload,
  ProposalFiledEventPayload,
  ToolCallFinishedEventPayload,
  ToolCallStartedEventPayload,
  UserInputAnswer,
  UserInputAnsweredEventPayload,
  UserInputQuestion,
  UserInputRequestedEventPayload,
  type ConversationEventPayload,
} from '../../../conversation/events.ts';
import { MessageText, MessageImage } from '../../../conversation/message_content.ts';
import type { Principal } from '../../../shared/identity.ts';
import { apply } from '../../../tickets/core/apply.ts';

export type InventedLine =
  | {
      readonly by: 'user' | 'manager' | 'boss' | 'agent';
      readonly text: string;
      readonly image?: string;
    }
  /** The agent sends it with the command for messages. */
  | { readonly to: Principal; readonly text: string; readonly image?: string }
  /** The label of the proposal. Without a text, only the Ticket can have it. */
  | { readonly filed: string; readonly text?: string | null }
  /** An answer to a question of the Worker. Old records do not say who gave it. */
  | { readonly answer: string; readonly by: Principal | null; readonly question: string }
  /** A step of the Worker that failed after some seconds. */
  | { readonly failed: string; readonly detail: string; readonly seconds?: number };
export interface InventedTicket {
  readonly title: string;
  readonly worker_type: string;
  readonly model: string;
  readonly done_at: number;
  readonly brief: string;
  readonly talk?: readonly InventedLine[];
  /** The proposal of each stage, by the id of its field. */
  readonly proposals?: Readonly<Record<string, string>>;
  readonly reviews?: readonly {
    readonly field: string;
    readonly decision: 'approve' | 'send_back';
    readonly by?: Principal;
    readonly message: string;
  }[];
  /** Makes the workflow of this one Ticket, and takes the Worker type away. */
  readonly own_workflow?: {
    readonly label: string;
    readonly stages: Readonly<Record<string, string>>;
  };
}
export const INVENTED_MANAGER: Principal = { kind: 'manager', id: 'm_garden' };
const SENDERS = {
  user: OWNER,
  manager: INVENTED_MANAGER,
  boss: { kind: 'chief', id: 'chief' },
} as const;

function add_talk(
  tx: TransactionSql,
  model: string,
  identity: readonly (readonly [string, string])[],
  recipient: Principal,
  lines: readonly InventedLine[],
  from: number,
): string {
  const conversation_id = `c_invented_${randomUUID()}`;
  tx.run(
    `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at,identity_environment_variables)
     VALUES(?,'claude',?,'/','full',?,?)`,
    [conversation_id, model, from, JSON.stringify(identity)],
  );
  let sequence = 0;
  const add = (payload: ConversationEventPayload, at: number) =>
    tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
      conversation_id,
      ++sequence,
      payload.kind,
      conversation_event_payload_to_canonical_json(payload),
      at,
    ]);
  let at = from;
  for (const line of lines) {
    at += 30;
    if ('failed' in line) {
      const tool_call_id = `step_${sequence}`;
      add(
        new ToolCallStartedEventPayload({
          tool_call_id,
          title: line.failed,
          tool_kind: 'execute',
          detail: null,
        }),
        at,
      );
      at += line.seconds ?? 5;
      add(
        new ToolCallFinishedEventPayload({
          tool_call_id,
          tool_call_status: 'failed',
          detail: line.detail,
        }),
        at,
      );
      continue;
    }
    if ('answer' in line) {
      const [request_id, question_id] = [`ask_${sequence}`, 'one'];
      const { question, by } = line;
      add(
        new UserInputRequestedEventPayload({
          request_id,
          questions: [
            new UserInputQuestion({
              question_id,
              header: 'One',
              question,
              options: [],
              multi_select: false,
              allow_other: true,
            }),
          ],
        }),
        at,
      );
      const answers = [new UserInputAnswer({ question_id, answers: [line.answer] })];
      add(new UserInputAnsweredEventPayload({ request_id, answers, answered_by: by }), at);
      continue;
    }
    if ('filed' in line) {
      const { filed: field_label, text } = line;
      const names = { ticket_id: recipient.id, ticket_title: 'Invented', field_label };
      add(new ProposalFiledEventPayload({ ...names, text }), at);
      continue;
    }
    const content = [
      new MessageText({ text: line.text }),
      ...('image' in line && line.image
        ? [new MessageImage({ stored_file_id: line.image, media_type: 'image/png' })]
        : []),
    ];
    if ('to' in line) {
      const sent = { content, sender_label: 'agent', sender: recipient, recipient: line.to };
      add(
        line.to.kind === 'owner'
          ? new MessageToOwnerEventPayload(sent)
          : new MessageToAgentEventPayload(sent),
        at,
      );
      continue;
    }
    add(
      line.by === 'agent'
        ? new AgentMessageEventPayload({ content })
        : new PromptEventPayload({
            content,
            sender_label: line.by,
            mode: PromptDeliveryMode.queue,
            sender: SENDERS[line.by],
            recipient,
          }),
      at,
    );
  }
  tx.run('UPDATE conversations SET latest_sequence=? WHERE conversation_id=?', [
    sequence,
    conversation_id,
  ]);
  return conversation_id;
}
function add_worker_talk(
  tx: TransactionSql,
  id: string,
  model: string,
  lines: readonly InventedLine[],
  from: number,
): string {
  const conversation = add_talk(tx, model, [], { kind: 'ticket', id }, lines, from);
  tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES(?,?)', [
    conversation,
    id,
  ]);
  return conversation;
}
/** One more conversation of the Worker of a Ticket that is there already. */
export const add_invented_talk = (
  database: Database,
  id: string,
  lines: readonly InventedLine[],
  from: number,
) => database.write((tx) => add_worker_talk(tx, id, 'model-a', lines, from));
export function add_invented_ticket(database: Database, ticket: InventedTicket): string {
  const { done_at } = ticket;
  const from = done_at - 3600;
  return database.write((tx) => {
    tx.run(
      `INSERT OR IGNORE INTO managers(id,title,manager_backend,manager_model,created_at,updated_at)
       VALUES(?,'Garden app','claude','claude-opus-5-6',?,?)`,
      [INVENTED_MANAGER.id, from, from],
    );
    const { id, workflow } = apply(tx, 'create', {
      title: ticket.title,
      worker_type: ticket.worker_type,
      brief: ticket.brief,
      principal: OWNER,
      now: from,
      title_max_chars: 200,
    });
    const conversation = add_worker_talk(tx, id, ticket.model, ticket.talk ?? [], from);
    const { own_workflow } = ticket;
    const saved = JSON.parse(
      tx.get<{ workflow_json: string }>('SELECT workflow_json FROM tickets WHERE id=?', [id])!
        .workflow_json,
    ) as { label: string; stages: Record<string, unknown>[] };
    if (own_workflow) {
      saved.label = own_workflow.label;
      saved.stages = saved.stages.map(({ version: _version, learned: _learned, ...stage }) => {
        const label = own_workflow.stages[stage.id as string];
        return label ? { ...stage, label, instructions: `Do the step ${label}.` } : stage;
      });
    }
    tx.run(
      `UPDATE tickets SET stage='done',ceiling='done',pending_proposal=NULL,stage_reviewers='{}',done_at=?,conversation_id=?,employee_launch_model=?,manager_id=?,
         field_values=?,workflow_json=?,worker_type=? WHERE id=?`,
      [
        done_at,
        conversation,
        ticket.model,
        INVENTED_MANAGER.id,
        JSON.stringify({ brief: ticket.brief, ...ticket.proposals }),
        JSON.stringify(saved),
        own_workflow ? null : ticket.worker_type,
        id,
      ],
    );
    ticket.reviews?.forEach(({ field, decision, message, by = OWNER }, index) => {
      const stage = workflow.stages.find(({ gating_field }) => gating_field === field);
      if (!stage) throw new Error(`No stage has the field ${field}`);
      tx.run('INSERT INTO api_operations VALUES(?,?,?,?,?,?,?)', [
        id,
        `invented_${randomUUID()}`,
        by.kind,
        by.id,
        JSON.stringify({ decision, field, message, proposal_id: index }),
        '{"outcome":"applied"}',
        done_at - 1200 + index * 60,
      ]);
    });
    return id;
  });
}
/** A talk of the User with the invented Manager. */
export function add_invented_day(database: Database, lines: readonly InventedLine[], from: number) {
  database.write((tx) => {
    const id = add_talk(
      tx,
      'claude-opus-5-6',
      [['PLAN_ACTOR', 'manager']],
      INVENTED_MANAGER,
      lines,
      from,
    );
    tx.run('INSERT OR REPLACE INTO agents(agent_key,conversation_id) VALUES(?,?)', [
      `manager_${INVENTED_MANAGER.id}`,
      id,
    ]);
  });
}
/** The User writes in the conversation of a Ticket at this time. */
export function add_later_words(database: Database, id: string, text: string, at: number) {
  database.write((tx) => {
    const { conversation_id, latest_sequence } = tx.get<{
      conversation_id: string;
      latest_sequence: number;
    }>(
      'SELECT conversation_id,latest_sequence FROM conversations JOIN ticket_conversations USING(conversation_id) WHERE ticket_id=?',
      [id],
    )!;
    const payload = new PromptEventPayload({
      content: [new MessageText({ text })],
      sender_label: 'user',
      mode: PromptDeliveryMode.queue,
      sender: OWNER,
      recipient: { kind: 'ticket', id },
    });
    tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
      conversation_id,
      latest_sequence + 1,
      payload.kind,
      conversation_event_payload_to_canonical_json(payload),
      at,
    ]);
    tx.run('UPDATE conversations SET latest_sequence=latest_sequence+1 WHERE conversation_id=?', [
      conversation_id,
    ]);
  });
}
