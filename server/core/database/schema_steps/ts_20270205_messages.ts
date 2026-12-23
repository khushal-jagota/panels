import { createHash } from 'node:crypto';
import type { SchemaStepBody } from './contracts.ts';

/** A message without an ID of its own had a delivery ID without its conversation. */
const MESSAGE_ID = `iif(substr(r.submission_id,1,length(r.conversation_id)+1)=r.conversation_id||':',
  substr(r.submission_id,length(r.conversation_id)+2),r.submission_id)`;
const EVENT_KINDS =
  "('prompt','prompt_delivery_refused','prompt_delivery_uncertain','prompt_discarded')";
// The plus takes the column type off, because SQLite searches this index only without one.
const last_event = (value: string, conversation: string, message: string) =>
  `(SELECT ${value} FROM conversation_events e WHERE json_extract(e.payload,'$.sender_message_id')=+${message}
    AND e.conversation_id=${conversation} AND e.kind IN ${EVENT_KINDS} ORDER BY e.sequence DESC LIMIT 1)`;
const EVENT_STATE = `CASE e.kind WHEN 'prompt' THEN 'delivered' WHEN 'prompt_delivery_refused' THEN 'refused'
  WHEN 'prompt_discarded' THEN 'discarded' ELSE 'uncertain' END`;
const EVENT_OUTCOME = `CASE e.kind
  WHEN 'prompt' THEN json_object('fate',iif(json_extract(e.payload,'$.mode')='steer','injected','started'))
  WHEN 'prompt_delivery_refused' THEN json_patch('{}',json_object('fate','refused',
    'refusal_reason',json_extract(e.payload,'$.refusal_reason'),'reason',json_extract(e.payload,'$.refusal_detail')))
  WHEN 'prompt_discarded' THEN json_patch('{}',json_object('fate','suppressed',
    'reason',json_extract(e.payload,'$.suppression_reason')))
  ELSE '{"fate":"uncertain"}' END`;
const EVENT_REASON =
  "COALESCE(json_extract(e.payload,'$.refusal_detail'),json_extract(e.payload,'$.suppression_reason'))";

const SAME_WORDS = `(json_extract(e.payload,'$.text')=a.words OR EXISTS (
  SELECT 1 FROM json_each(e.payload,'$.content') p WHERE json_extract(p.value,'$.text')=a.words))`;

/** The digest that home makes of an agent's request: sorted keys, and no sequence. */
function agent_digest(record: string): string {
  const { machine_id, source, envelope } = JSON.parse(record) as {
    machine_id: string;
    source: { kind: string; id: string };
    envelope: Record<string, unknown>;
  };
  const { sequence: _sequence, ...request } = envelope;
  const sorted = JSON.stringify(
    { machine_id, source: { kind: source.kind, id: source.id }, request },
    (_key, value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        : value,
  );
  return createHash('sha256').update(sorted).digest('hex');
}

/** One row for each message. Four tables held its words, its place, its state and its receipt. */
export const messages_step: SchemaStepBody = {
  revision: 'ts_20270205_messages',
  apply(tx, data) {
    // Home refuses this old format, and nothing reads its rows. A drop loses them.
    if (data!.all('SELECT 1 FROM agent_message_files LIMIT 1').length)
      throw new Error(
        'This home still holds files of old agent messages. Regular Staff cannot move them.',
      );
    data!.text_function('agent_message_digest', agent_digest);
    tx.run(`CREATE TABLE messages (
      message_order INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL,
      conversation_id TEXT,
      recipient_kind TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      sender_kind TEXT,
      sender_id TEXT,
      target TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('waiting','sending','delivered','refused','uncertain','discarded')),
      queue_order INTEGER,
      attempt_id TEXT NOT NULL,
      payload TEXT CHECK(payload IS NOT NULL OR state IN ('delivered','refused','discarded','uncertain')),
      outcome TEXT,
      settled_at INTEGER,
      request_digest TEXT,
      receipt TEXT,
      UNIQUE(conversation_id,message_id)
    )`);
    tx.run('CREATE INDEX messages_by_id ON messages(message_id)');
    tx.run('CREATE INDEX messages_by_recipient ON messages(recipient_kind,recipient_id,state)');
    tx.run('CREATE INDEX messages_in_conversation ON messages(conversation_id,state,queue_order)');
    tx.run(
      'CREATE INDEX messages_with_old_words ON messages(settled_at) WHERE payload IS NOT NULL AND settled_at IS NOT NULL',
    );
    // The queue keeps its order: its first message gets the lowest order of that queue, and so on.
    // A steer that was refused after a restart left its old entry, with dispatching=1, beside the new one.
    tx.run(`CREATE TEMP TABLE queued AS SELECT h.held_prompt_id,r.delivery_order,
        json_remove(json_set(h.payload,'$.accepted_at_unix_milliseconds',
          json_extract(h.payload,'$.snapshot_sent_at_unix_milliseconds')),
          '$.canonical','$.held_prompt_id','$.snapshot_sent_at_unix_milliseconds','$.delivery_uncertain') AS payload,
        COALESCE(json_extract(h.payload,'$.delivery_uncertain'),0) AS uncertain,
        ROW_NUMBER() OVER (PARTITION BY h.conversation_id ORDER BY h.position) AS place,
        ROW_NUMBER() OVER (PARTITION BY h.conversation_id ORDER BY r.delivery_order) AS rank,h.conversation_id
      FROM (SELECT *,ROW_NUMBER() OVER (PARTITION BY conversation_id,json_extract(payload,'$.sender_message_id')
          ORDER BY dispatching,position) AS entry FROM conversation_held_prompts) h JOIN recipient_deliveries r
        ON h.entry=1 AND r.submission_id=h.conversation_id||':'||json_extract(h.payload,'$.sender_message_id')`);
    tx.run(`INSERT INTO messages(message_order,message_id,conversation_id,recipient_kind,recipient_id,sender_kind,
        sender_id,target,state,queue_order,attempt_id,payload,outcome,settled_at)
      SELECT r.delivery_order,${MESSAGE_ID},r.conversation_id,r.recipient_kind,
        r.recipient_id,json_extract(r.payload,'$.sender.kind'),json_extract(r.payload,'$.sender.id'),r.generation,
        CASE WHEN r.state='pending' THEN 'waiting' WHEN r.state='dispatching' THEN 'sending'
          WHEN r.state='held' THEN iif(q.uncertain=0,'waiting','uncertain')
          WHEN r.state='awaiting_lifecycle' THEN 'uncertain' ELSE r.state END,
        CASE WHEN r.state IN ('held','dispatching') AND q.uncertain=0 THEN
          (SELECT o.delivery_order FROM queued o WHERE o.conversation_id=q.conversation_id AND o.rank=q.place) END,
        r.attempt_id,COALESCE(q.payload,json_remove(json_set(r.payload,'$.accepted_at_unix_milliseconds',
          COALESCE(json_extract(r.payload,'$.sent_at_unix_milliseconds'),0)),
          '$.held_prompt_id','$.snapshot_sent_at_unix_milliseconds','$.delivery_uncertain')),
        CASE WHEN r.state IN ('delivered','refused','uncertain','discarded') THEN
          json_patch(COALESCE(r.outcome,json_object('fate',CASE r.state WHEN 'delivered' THEN 'started'
            WHEN 'discarded' THEN 'suppressed' ELSE r.state END)),
            iif(r.state IN ('refused','discarded'),
              json_object('reason',COALESCE(json_extract(r.outcome,'$.reason'),
                ${last_event(EVENT_REASON, 'r.conversation_id', MESSAGE_ID)})),'{}'))
          WHEN r.state='awaiting_lifecycle' OR (r.state='held' AND q.uncertain IS NOT 0) THEN '{"fate":"uncertain"}' END,
        r.settled_at
      FROM recipient_deliveries r LEFT JOIN queued q USING(delivery_order)`);
    tx.run('DROP TABLE queued');

    // An agent's receipt. The words go only if the chat has them.
    tx.run(`UPDATE messages SET (request_digest,receipt)=(
        SELECT agent_message_digest(a.record_json),json_extract(a.record_json,'$.receipt')
        FROM agent_message_acceptances a WHERE a.submission_id=messages.message_id)
      WHERE EXISTS (SELECT 1 FROM agent_message_acceptances a WHERE a.submission_id=messages.message_id
        AND json_extract(a.record_json,'$.target_conversation_id')=messages.conversation_id)`);
    tx.run(`CREATE TEMP TABLE to_user AS SELECT json_extract(payload,'$.sender_message_id') AS id,conversation_id,payload
      FROM conversation_events WHERE kind='message_to_owner'`);
    tx.run('CREATE INDEX temp.to_user_id ON to_user(id)');
    tx.run(`CREATE TEMP TABLE receipts AS SELECT a.submission_id AS id,a.recipient_kind,a.recipient_id,a.record_json AS record,
        json_extract(a.record_json,'$.message') AS words,
        json_extract(a.record_json,'$.target_conversation_id') AS conversation_id,
        CASE WHEN json_extract(a.record_json,'$.receipt.disposition')='refused' THEN 'refused'
          WHEN a.recipient_kind='owner' THEN 'delivered' END AS known
      FROM agent_message_acceptances a WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.message_id=a.submission_id
        AND m.receipt IS NOT NULL)`);
    tx.run(`INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,target,state,
        attempt_id,payload,outcome,settled_at,request_digest,receipt)
      SELECT a.id,a.conversation_id,a.recipient_kind,a.recipient_id,json_extract(a.record,'$.source.kind'),
        json_extract(a.record,'$.source.id'),'',
        COALESCE(a.known,${last_event(EVENT_STATE, 'a.conversation_id', 'a.id')},'uncertain'),'',
        CASE WHEN iif(a.recipient_kind='owner',
            EXISTS (SELECT 1 FROM to_user e WHERE e.id=a.id AND e.conversation_id=a.conversation_id AND ${SAME_WORDS}),
            EXISTS (SELECT 1 FROM conversation_events e WHERE json_extract(e.payload,'$.sender_message_id')=+a.id
              AND e.conversation_id=a.conversation_id AND e.kind IN ${EVENT_KINDS} AND ${SAME_WORDS}))
          THEN NULL ELSE json_object('text',a.words) END,
        CASE a.known WHEN 'delivered' THEN '{"fate":"recorded"}'
          WHEN 'refused' THEN json_object('fate','refused',
            'refusal_reason',json_extract(a.record,'$.receipt.result.error.code'),
            'reason',json_extract(a.record,'$.receipt.result.error.message'))
          ELSE COALESCE(${last_event(EVENT_OUTCOME, 'a.conversation_id', 'a.id')},'{"fate":"uncertain"}') END,
        json_extract(a.record,'$.receipt.accepted_at_vps_ms'),agent_message_digest(a.record),
        json_extract(a.record,'$.receipt')
      FROM receipts a`);
    tx.run('DROP TABLE receipts');
    tx.run('DROP TABLE to_user');

    // A User's receipt without a delivery. One that home never took has no answer, so it goes, and
    // a repeat of that send is a new send.
    tx.run(`UPDATE messages SET request_digest=(SELECT o.body_digest FROM owner_send_receipts o
        WHERE o.message_id=messages.message_id AND o.conversation_id=messages.conversation_id)
      WHERE EXISTS (SELECT 1 FROM owner_send_receipts o WHERE o.message_id=messages.message_id
        AND o.conversation_id=messages.conversation_id)`);
    tx.run(`CREATE TEMP TABLE sends AS SELECT o.*,
        ${last_event(EVENT_STATE, 'o.conversation_id', 'o.message_id')} AS event_state,
        ${last_event(EVENT_OUTCOME, 'o.conversation_id', 'o.message_id')} AS event_outcome,
        json_extract(o.response,'$.fate') AS fate
      FROM owner_send_receipts o WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.message_id=o.message_id
        AND m.request_digest IS NOT NULL)`);
    tx.run(`INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,target,state,
        attempt_id,payload,outcome,settled_at,request_digest)
      SELECT o.message_id,o.conversation_id,o.owner_kind,o.owner_id,'owner','owner','',
        COALESCE(o.event_state,CASE o.fate WHEN 'started' THEN 'delivered' WHEN 'injected' THEN 'delivered'
          WHEN 'refused' THEN 'refused' WHEN 'suppressed' THEN 'discarded' ELSE 'uncertain' END),'',
        iif(o.event_state IS NULL,o.pending_payload,NULL),
        COALESCE(o.event_outcome,iif(o.fate IS NULL OR o.fate='queued','{"fate":"uncertain"}',
          json_remove(o.response,'$.conversation_id'))),
        0,o.body_digest
      FROM sends o WHERE o.event_state IS NOT NULL OR o.pending_payload IS NOT NULL OR o.fate!='queued'`);
    tx.run('DROP TABLE sends');
    tx.run("UPDATE messages SET settled_at=NULL WHERE state='uncertain'");

    tx.run(`CREATE TABLE message_commands (
      command_id TEXT NOT NULL REFERENCES executor_commands(command_id),
      message_order INTEGER NOT NULL REFERENCES messages(message_order) ON DELETE CASCADE,
      attempt_id TEXT NOT NULL,
      PRIMARY KEY(command_id,message_order)
    )`);
    tx.run(
      'CREATE INDEX message_commands_of_attempt ON message_commands(message_order,attempt_id)',
    );
    tx.run(`INSERT INTO message_commands SELECT c.command_id,r.delivery_order,c.attempt_id
      FROM recipient_delivery_commands c JOIN recipient_deliveries r USING(submission_id)`);
    for (const table of [
      'recipient_delivery_commands',
      'conversation_held_prompts',
      'recipient_deliveries',
      'owner_send_receipts',
      'agent_message_files',
      'agent_message_acceptances',
    ])
      tx.run(`DROP TABLE ${table}`);
  },
};
