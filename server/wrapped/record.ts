/** What the records of the home hold about one month. The facts count from this. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Cast } from './contracts.ts';
import { can_show } from './logic/private.ts';
import { month_before, month_edges, type MonthEdges } from './logic/months.ts';
import { one_line, starts_word, telling_words } from './logic/wording.ts';

export interface OwnMessage {
  readonly at: number;
  readonly text: string;
  /** A Ticket, a Manager or The Boss. */
  readonly to: string;
}
export interface Job {
  readonly id: string;
  readonly title: string;
  readonly manager_id: string | null;
  readonly created_at: number;
  readonly done_at: number;
}
/** From a message to the moment when the agent stops. */
export interface Run {
  readonly from: number;
  readonly to: number;
  readonly conversation_id: string;
}
export interface MonthRecord {
  readonly month: string;
  readonly edges: MonthEdges;
  readonly before: { readonly name: string; readonly messages: number; readonly jobs: number };
  readonly boss: Cast;
  /** The Managers that worked in this month, by ID. */
  readonly managers: ReadonlyMap<string, Cast>;
  readonly own: readonly OwnMessage[];
  readonly jobs: readonly Job[];
  /** The day of the month, where the person is. */
  day_of(seconds: number): number;
  /** Such as “Wednesday 9 December”. */
  day_name(day: number): string;
  /** What the person wrote about a job, in order. */
  heard_about(title: string, ticket_id?: string): string[];
}

/** One message can stand twice in the record, so its sender ID counts. */
function own_messages(sql: ReadSql, { from, to }: MonthEdges): OwnMessage[] {
  const rows = sql.all<{
    at: number;
    sent: string | null;
    text: string | null;
    to: string | null;
    conversation_id: string;
  }>(
    `SELECT e.created_at AS at,json_extract(e.payload,'$.sender_message_id') AS sent,
      coalesce(json_extract(e.payload,'$.text'),(SELECT group_concat(json_extract(part.value,'$.text'),' ')
        FROM json_each(e.payload,'$.content') part)) AS text,
      json_extract(e.payload,'$.recipient.id') AS "to",e.conversation_id
     FROM conversation_search_documents d JOIN conversation_events e USING(conversation_id,sequence)
     WHERE d.kind='prompt' AND d.sender_kind='owner' AND d.created_at>=? AND d.created_at<?
     ORDER BY e.created_at,e.sequence`,
    [from, to],
  );
  const found = new Map<string, OwnMessage>();
  for (const row of rows) {
    const key = row.sent ?? `${row.conversation_id}/${row.at}/${row.text}`;
    if (!found.has(key)) found.set(key, { at: row.at, text: row.text ?? '', to: row.to ?? '' });
  }
  return [...found.values()];
}
const finished_jobs = (sql: ReadSql, { from, to }: MonthEdges) =>
  sql.all<Job>(
    `SELECT id,title,manager_id,created_at,done_at FROM tickets
     WHERE stage='done' AND done_at>=? AND done_at<? ORDER BY done_at,id`,
    [from, to],
  );

export function read_record(sql: ReadSql, month: string, zone: string): MonthRecord {
  const edges = month_edges(month, zone);
  const { from, to, name } = edges;
  const [year, index] = month.split('-').map(Number) as [number, number];
  const managers = new Map<string, Cast>();
  for (const { id, ...cast } of sql.all<Cast & { id: string }>(
    `SELECT id,title AS name,coalesce(avatar_character,avatar_default_character) AS character,
      coalesce(avatar_eyes,avatar_default_eyes) AS eyes,coalesce(colour,colour_default) AS colour
     FROM managers WHERE created_at<? AND (archived_at IS NULL OR archived_at>=?) OR id='chief'
     ORDER BY created_at,id`,
    [to, from],
  ))
    managers.set(id, { ...cast });
  const boss = { ...managers.get('chief')!, name: 'The Boss' };
  managers.delete('chief');

  const own = own_messages(sql, edges);
  const last = month_edges(month_before(month), zone);
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', timeZone: zone });
  const day_of = (seconds: number) => Number(day.format(seconds * 1000));
  return {
    month,
    edges,
    before: {
      name: last.name,
      messages: own_messages(sql, last).length,
      jobs: finished_jobs(sql, last).length,
    },
    boss,
    managers,
    own,
    jobs: finished_jobs(sql, edges),
    day_of,
    day_name(day_index) {
      const date = new Date(Date.UTC(year, index - 1, day_index));
      const week_day = date.toLocaleString('en-GB', { weekday: 'long', timeZone: 'UTC' });
      return `${week_day} ${day_index} ${name}`;
    },
    heard_about(title, ticket_id) {
      const subjects = telling_words(title).map(starts_word);
      const lines = own.filter(
        ({ text, to: recipient }) =>
          text.length <= 90 &&
          text.trim().split(/\s+/).length > 1 &&
          can_show(text) &&
          (recipient === ticket_id || subjects.some((subject) => subject.test(text))),
      );
      return lines
        .filter(({ text }, i) => lines.findIndex((other) => other.text === text) === i)
        .slice(0, 10)
        .map(({ at, text }) => `${day_of(at)} ${name}: “${one_line(text)}”`);
    },
  };
}

/** The conversations with work in the month. Every other read of the events starts from these. */
const ACTIVE = `conversation_id IN (SELECT conversation_id FROM conversation_events
  WHERE kind IN ('prompt','agent_turn_started') AND created_at>=? AND created_at<?)`;
/** A turn can start before the month, so its conversation counts too. */
const EARLIER = 3 * 86_400;

export function read_runs(sql: ReadSql, { from, to }: MonthEdges): Run[] {
  const runs: Run[] = [];
  let open: number | null = null;
  let conversation = '';
  for (const event of sql.all<{ conversation_id: string; kind: string; at: number }>(
    `SELECT conversation_id,kind,created_at AS at FROM conversation_events
     WHERE ${ACTIVE} AND kind IN ('prompt','agent_turn_started','turn_ended')
       AND created_at>=? AND created_at<? ORDER BY conversation_id,sequence`,
    [from, to, from, to],
  )) {
    if (event.conversation_id !== conversation) open = null;
    conversation = event.conversation_id;
    if (event.kind !== 'turn_ended') open ??= event.at;
    else {
      if (open !== null) runs.push({ from: open, to: event.at, conversation_id: conversation });
      open = null;
    }
  }
  return runs;
}
export const read_tokens = (sql: ReadSql, { from, to }: MonthEdges) =>
  sql.get<{ all: number; again: number }>(
    `SELECT coalesce(sum(json_extract(payload,'$.input_tokens')),0) AS "all",
      coalesce(sum(json_extract(payload,'$.cached_input_tokens')),0) AS again
     FROM conversation_events
     WHERE ${ACTIVE} AND kind='token_usage' AND created_at>=? AND created_at<?`,
    [from - EARLIER, to, from, to],
  )!;
/** The jobs that were sent back in the month and then approved in it, the most often first. */
export const read_sent_back = (sql: ReadSql, { from, to }: MonthEdges) =>
  sql.all<{ id: string; title: string; times: number }>(
    `SELECT json_extract(payload,'$.ticket_id') AS id,json_extract(payload,'$.ticket_title') AS title,
      sum(json_extract(payload,'$.decision')='send_back') AS times,
      max(CASE WHEN json_extract(payload,'$.decision')='send_back' THEN sequence END) AS refused,
      max(CASE WHEN json_extract(payload,'$.decision')='approve' THEN sequence END) AS approved
     FROM conversation_events
     WHERE ${ACTIVE} AND kind='proposal_decided' AND created_at>=? AND created_at<?
     GROUP BY 1 HAVING times>=3 AND approved>refused ORDER BY times DESC,title LIMIT 5`,
    [from - EARLIER, to, from, to],
  );
export const read_said_to_owner = (sql: ReadSql, { from, to }: MonthEdges) =>
  sql
    .all<{ text: string | null }>(
      `SELECT coalesce(json_extract(e.payload,'$.text'),(SELECT group_concat(json_extract(part.value,'$.text'),' ')
         FROM json_each(e.payload,'$.content') part)) AS text
       FROM conversation_search_documents d JOIN conversation_events e USING(conversation_id,sequence)
       WHERE d.kind='message_to_owner' AND d.created_at>=? AND d.created_at<?`,
      [from, to],
    )
    .map(({ text }) => text ?? '');
