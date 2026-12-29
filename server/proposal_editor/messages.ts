import { createHash } from 'node:crypto';
import { CHIEF, PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { SentPiece } from '../conversation/http.ts';
import { owner_send_outcome } from '../message_delivery/owner_sends.ts';
import { is_record } from '../core/records.ts';
import { is_old_edit } from '../core/stale_save.ts';
import type { StageDefinition, WorkerTypeDefinition } from '../worker_types/contracts.ts';
import { find_definition, stage_from_author } from '../worker_types/store.ts';
import { save_worker_type_definition } from '../worker_settings/service.ts';
import type { ProposalMessage, ProposalStage, StageProposal } from './contracts.ts';

interface Row extends ProposalStage {
  message_id: string;
  words: string;
  sent_at: number;
  answered_at: number | null;
  answer: string | null;
  before_json: string | null;
  after_json: string | null;
}

function find_stage(sql: ReadSql, place: ProposalStage) {
  const definition = find_definition(sql, place.worker_type);
  const stage = definition?.stages.find((one) => one.id === place.stage && !one.is_terminal);
  if (!definition || !stage)
    throw new PlannerError('not_found', 'This Worker type does not have this Stage now.', {
      ...place,
    });
  return { definition, stage };
}
const proposal_of = ({ structure, design }: StageDefinition): StageProposal =>
  ({ ...(structure && { structure }), ...(design && { design }) }) as StageProposal;
const version_of = ({ structure, design }: StageProposal) =>
  createHash('sha256')
    .update(JSON.stringify([structure ?? null, design ?? null]))
    .digest('hex');

/** Keep the message, and add the line that tells The Boss where it was typed and how to answer. */
export function keep_proposal_message(
  tx: TransactionSql,
  o: { message_id: string; place: ProposalStage; content: readonly SentPiece[]; now: number },
): SentPiece[] {
  const { stage } = find_stage(tx, o.place);
  const words = o.content.flatMap((piece) => (piece.piece === 'text' ? [piece.text] : []));
  tx.run(
    'INSERT OR IGNORE INTO proposal_messages(message_id,worker_type,stage,words,sent_at) VALUES(?,?,?,?,?)',
    [o.message_id, o.place.worker_type, o.place.stage, words.join('\n\n'), o.now],
  );
  const line = `Sent from the Proposal part of the Stage "${stage.label}" (${stage.id}) of the Worker type ${o.place.worker_type}. Answer with: panels structure answer ${o.message_id}`;
  const at = o.content.findIndex((piece) => piece.piece === 'text');
  if (at < 0) return [{ piece: 'text', text: line }, ...o.content];
  return o.content.map((piece, index) =>
    index === at && piece.piece === 'text' ? { ...piece, text: `${piece.text}\n\n${line}` } : piece,
  );
}

function find_message(sql: ReadSql, message_id: string): Row {
  const row = sql.get<Row>('SELECT * FROM proposal_messages WHERE message_id=?', [message_id]);
  if (!row)
    throw new PlannerError(
      'not_found',
      `There is no message ${message_id} from the Proposal part of a Worker type page. The User can have removed it.`,
    );
  return row;
}

/** The messages of one Worker type that the page still shows, oldest first. */
export function read_proposal_messages(database: Database, worker_type: string): ProposalMessage[] {
  const rows = database.read((sql) =>
    sql.all<Row>(
      'SELECT * FROM proposal_messages WHERE worker_type=? ORDER BY sent_at,message_id',
      [worker_type],
    ),
  );
  return rows.map((row) => ({
    message_id: row.message_id,
    stage: row.stage,
    words: row.words,
    sent_at: row.sent_at,
    state: row.answered_at === null ? unanswered_state(database, row.message_id) : 'answered',
    answer: row.answer,
    answered_at: row.answered_at,
    change:
      row.before_json === null
        ? null
        : { before: JSON.parse(row.before_json), after: JSON.parse(row.after_json!) },
  }));
}
function unanswered_state(database: Database, message_id: string): ProposalMessage['state'] {
  const sent = owner_send_outcome(database, { kind: 'chief', id: CHIEF.id }, message_id);
  if (sent?.outcome === 'refused' || sent?.outcome === 'discarded') return 'not_sent';
  // Nobody knows whether The Boss got it, and Regular Staff does not send it again.
  if (sent?.outcome === 'uncertain') return 'no_answer';
  if (!sent?.conversation_id || sent.outcome === 'pending') return 'waiting';
  const ended = database.read((sql) =>
    sql.get(
      `SELECT 1 FROM conversation_events e WHERE e.conversation_id=? AND e.kind='turn_ended' AND e.sequence>
        (SELECT sequence FROM conversation_events WHERE json_extract(payload,'$.sender_message_id')=?
          AND kind='prompt' AND conversation_id=? ORDER BY sequence DESC LIMIT 1) LIMIT 1`,
      [sent.conversation_id, message_id, sent.conversation_id],
    ),
  );
  return ended ? 'no_answer' : 'waiting';
}

/** What The Boss changes: the parts and the design that the stage has now, and their version. */
export function read_message_stage(sql: ReadSql, message_id: string) {
  const { worker_type, stage, words } = find_message(sql, message_id);
  const proposal = proposal_of(find_stage(sql, { worker_type, stage }).stage);
  return { message_id, worker_type, stage, words, ...proposal, version: version_of(proposal) };
}

/** Save the change and the answer together. Without a change, keep only the words. */
export function answer_proposal_message(
  database: Database,
  message_id: string,
  body: Record<string, unknown>,
  options: { now: number; database_parent: string; author: Principal },
): { message_id: string; saved: boolean } {
  const { answer, change = null } = body;
  if (typeof answer !== 'string' || !answer.trim())
    throw new PlannerError('validation', 'The answer must have words.');
  const keep = (tx: TransactionSql, before: StageProposal | null, after: StageProposal | null) => {
    const kept = tx.run(
      `UPDATE proposal_messages SET answer=?,answered_at=?,before_json=?,after_json=?
        WHERE message_id=? AND answered_at IS NULL`,
      [
        answer.trim(),
        options.now,
        before && JSON.stringify(before),
        after && JSON.stringify(after),
        message_id,
      ],
    );
    if (kept.changes === 1) return;
    find_message(tx, message_id);
    throw new PlannerError('validation', 'This message already has an answer.');
  };
  if (change === null) {
    database.write((tx) => keep(tx, null, null));
    return { message_id, saved: false };
  }
  if (!is_record(change)) throw new PlannerError('validation', 'change must be an object');
  const { version, structure, design } = change;
  const { place, definition, stage } = database.read((sql) => {
    const { worker_type, stage: id } = find_message(sql, message_id);
    const place = { worker_type, stage: id };
    return { place, ...find_stage(sql, place) };
  });
  const before = proposal_of(stage);
  const { structure: _structure, design: _design, ...rest } = stage;
  const next = stage_from_author({
    ...rest,
    ...(structure == null ? {} : { structure }),
    ...(design == null ? {} : { design }),
  });
  if (is_old_edit(version, version_of(before), version_of(proposal_of(next))))
    throw new PlannerError(
      'revision_conflict',
      `The Stage changed since you read it. Run panels structure show ${message_id} again, and make the change on the new file.`,
    );
  const submitted: WorkerTypeDefinition = {
    ...definition,
    stages: definition.stages.map((one) => (one === stage ? next : one)),
  };
  save_worker_type_definition(database, submitted, null, options, definition, (tx) =>
    keep(tx, before, proposal_of(find_stage(tx, place).stage)),
  );
  return { message_id, saved: true };
}

/** The User is done with the message. A repeat is not an error. */
export function remove_proposal_message(database: Database, message_id: string): void {
  database.write((tx) => tx.run('DELETE FROM proposal_messages WHERE message_id=?', [message_id]));
}
