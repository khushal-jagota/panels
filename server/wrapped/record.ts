/** What the records of the home hold about one month. The facts count from this. */
import type { ReadSql } from '../core/database/contracts.ts';
import { built_in_driver_of, KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import { read_manager_avatar } from '../managers/avatars.ts';
import type { Cast } from './contracts.ts';
import { can_show, can_show_title } from './logic/private.ts';
import {
  name_pattern,
  private_names,
  words_to_judge,
  type HomeName,
  type PrivateName,
} from './logic/names.ts';
import { month_before, month_edges, type MonthEdges } from './logic/months.ts';
import { one_line, starts_word, spread, telling_words } from './logic/wording.ts';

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
/** From a message to the moment when the agent stops or waits for the person. */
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
  /** The names of the Managers and the Projects, also of the ones that are gone. */
  readonly names: readonly HomeName[];
  /** The names, and each word of a name that the judge did not call harmless. */
  readonly private_names: readonly PrivateName[];
  /** The first net for a line of the person. A line with a name of the home stays out too. */
  can_quote(line: string): boolean;
  /** The first of these that can stand on a page. The first count asks for them, and the judge names
   * the harmless ones. Then the second count shows only those. */
  show(texts: Iterable<string>, most: number): string[];
  /** The title inside “ ”, or “one job” for a title that cannot stand on a page. */
  title_of(title: string): string;
  /** What the person wrote about a job, in order. */
  heard_about(title: string, ticket_id?: string): string[];
}

/** The judge gets this many words of names. A word that it did not get counts as private. */
const NAME_WORDS = 60;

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

export function read_record(
  sql: ReadSql,
  month: string,
  zone: string,
  /** Null before the judge named the harmless texts. */
  harmless: ReadonlySet<string> | null,
  asked: Set<string>,
): MonthRecord {
  const edges = month_edges(month, zone);
  const { from, to, name } = edges;
  const [year, index] = month.split('-').map(Number) as [number, number];
  const managers = new Map<string, Cast>();
  for (const { id, title } of sql.all<{ id: string; title: string }>(
    `SELECT id,title FROM managers
     WHERE created_at<? AND (archived_at IS NULL OR archived_at>=?) OR id='chief'
     ORDER BY created_at,id`,
    [to, from],
  )) {
    const { avatar, colour } = read_manager_avatar(sql, id);
    managers.set(id, { name: title, ...avatar, colour });
  }
  const boss = { ...managers.get('chief')!, name: 'The Boss' };
  managers.delete('chief');

  const names = [
    ...sql
      .all<{ title: string }>("SELECT title FROM managers WHERE id!='chief'")
      .map(({ title }) => ({ text: title, shared: 'one Manager' })),
    ...sql
      .all<{ name: string }>('SELECT name FROM projects')
      .map((project) => ({ text: project.name, shared: 'one project' })),
  ];
  const parts = words_to_judge(names);
  // Before the judge spoke, no word of a name counts as private, so that it can judge the lines too.
  const hidden = private_names(names, harmless ?? new Set(parts));
  if (!harmless) for (const part of spread(parts, NAME_WORDS)) asked.add(part);
  const all_names = hidden.map((one) => name_pattern(one));
  const can_quote = (line: string) =>
    can_show(line) && !all_names.some((one) => line.search(one) !== -1);
  const own = own_messages(sql, edges);
  const last = month_edges(month_before(month), zone);
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', timeZone: zone });
  const day_of = (seconds: number) => Number(day.format(seconds * 1000));
  const show = (texts: Iterable<string>, most: number) => {
    const shown = new Set<string>();
    for (const text of texts) {
      if (shown.size === most) break;
      if (harmless ? harmless.has(text) : can_show_title(text)) shown.add(text);
    }
    for (const text of shown) asked.add(text);
    return [...shown];
  };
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
    names,
    private_names: hidden,
    can_quote,
    show,
    title_of: (title) => (show([title], 1).length > 0 ? `“${title}”` : 'one job'),
    day_name(day_index) {
      const date = new Date(Date.UTC(year, index - 1, day_index));
      const week_day = date.toLocaleString('en-GB', { weekday: 'long', timeZone: 'UTC' });
      return `${week_day} ${day_index} ${name}`;
    },
    heard_about(title, ticket_id) {
      const subjects = telling_words(title).map(starts_word);
      const lines = new Map<string, number>();
      for (const { at, text, to: recipient } of own) {
        const line = one_line(text);
        const is_about = recipient === ticket_id || subjects.some((subject) => subject.test(text));
        if (
          is_about &&
          line.length <= 90 &&
          line.includes(' ') &&
          can_quote(line) &&
          !lines.has(line)
        )
          lines.set(line, at);
      }
      return show(lines.keys(), 10).map((line) => `${day_of(lines.get(line)!)} ${name}: “${line}”`);
    },
  };
}

/** The conversations with work in the month. Every other read of the events starts from these. */
const ACTIVE = `conversation_id IN (SELECT conversation_id FROM conversation_events
  WHERE kind IN ('prompt','agent_turn_started') AND created_at>=? AND created_at<?)`;
/** A turn can start before the month, so its conversation counts too. */
const EARLIER = 3 * 86_400;

/** An answer that comes sooner than this is not a stop. */
const SHORT_WAIT = 60;
/** The times in which an agent worked. A wait for an answer of the person ends one. */
export function read_runs(sql: ReadSql, { from, to }: MonthEdges): Run[] {
  const runs: Run[] = [];
  const open_asks = new Set<string>();
  let conversation_id = '';
  let works = false;
  let since = 0;
  for (const event of sql.all<{ conversation_id: string; kind: string; at: number; ask: string }>(
    `SELECT conversation_id,kind,created_at AS at,
      coalesce(json_extract(payload,'$.ask_id'),json_extract(payload,'$.request_id')) AS ask
     FROM conversation_events
     WHERE ${ACTIVE} AND created_at>=? AND created_at<?
       AND kind IN ('prompt','agent_turn_started','turn_ended','permission_asked',
        'permission_answered','user_input_requested','user_input_answered','user_input_failed')
     ORDER BY conversation_id,sequence`,
    [from, to, from, to],
  )) {
    const { at, ask, kind } = event;
    if (event.conversation_id !== conversation_id) {
      conversation_id = event.conversation_id;
      works = false;
      open_asks.clear();
    }
    const ends = () => runs.push({ from: since, to: at, conversation_id });
    if (kind === 'prompt' || kind === 'agent_turn_started') {
      if (!works) [works, since] = [true, at];
    } else if (kind === 'turn_ended') {
      if (works && open_asks.size === 0) ends();
      works = false;
      open_asks.clear();
    } else if (!works) continue;
    else if (kind === 'permission_asked' || kind === 'user_input_requested') {
      if (open_asks.size === 0) ends();
      open_asks.add(ask);
    } else if (open_asks.delete(ask) && open_asks.size === 0) {
      const before = runs.at(-1)!;
      since = at - before.to <= SHORT_WAIT ? runs.pop()!.from : at;
    }
  }
  return runs;
}
const COUNTS_ARE_TOTALS: ReadonlySet<string> = new Set(
  KNOWN_BACKEND_INSTANCE_IDS.filter(
    (id) => built_in_driver_of(id)?.manifest.token_counts_are_totals,
  ),
);
interface TokenCount {
  readonly conversation_id: string;
  readonly agent: string;
  readonly at: number;
  readonly input: number;
  readonly cached: number;
  readonly context: number | null;
}
/** What the agents read in the month, and how much of it they had read before. */
export function read_tokens(sql: ReadSql, { from, to }: MonthEdges) {
  let all = 0;
  let again = 0;
  let last: TokenCount | null = null;
  // The last total from before the month is what a session brings into it.
  for (const row of sql.all<TokenCount>(
    `SELECT e.conversation_id,c.backend_key AS agent,e.created_at AS at,
      json_extract(e.payload,'$.input_tokens') AS input,
      coalesce(json_extract(e.payload,'$.cached_input_tokens'),0) AS cached,
      json_extract(e.payload,'$.context_input_tokens') AS context
     FROM conversation_events e JOIN conversations c USING(conversation_id)
     WHERE e.${ACTIVE} AND e.kind='token_usage' AND e.created_at<?
       AND json_extract(e.payload,'$.input_tokens') IS NOT NULL
     ORDER BY e.conversation_id,e.sequence`,
    [from - EARLIER, to, to],
  )) {
    const before = last?.conversation_id === row.conversation_id ? last : null;
    last = row;
    if (row.at < from) continue;
    if (COUNTS_ARE_TOTALS.has(row.agent)) {
      // A new session in the same conversation starts from zero.
      const goes_on = before !== null && before.input <= row.input;
      all += row.input - (goes_on ? before.input : 0);
      again += row.cached - (goes_on ? before.cached : 0);
    } else {
      // Some agents leave the cached part out of the input.
      all += row.context ?? (row.cached > row.input ? row.input + row.cached : row.input);
      again += row.cached;
    }
  }
  return { all, again };
}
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
