/** What the records of the home hold about one month. The facts count from this. */
import type { ReadSql } from '../core/database/contracts.ts';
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
import type { CanQuote, Line, Pick as PickedFact } from './logic/picks.ts';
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
  /** The first net alone, before the judge spoke. It stays the same after the judge. */
  can_read(line: string): boolean;
  /** A rule that quotes. The first count also asks for the texts that the rule takes next, `most` in all. */
  quote_with(rule: (can_quote: CanQuote) => PickedFact | null, most: number): PickedFact | null;
  /** The title inside “ ”, or “one job” for a title that cannot stand on a page. */
  title_of(title: string): string;
  /** What the person wrote about a job, in order. */
  heard_about(title: string, ticket_id?: string): string[];
}

/** The judge gets this many words of names. A word that it did not get counts as private. */
const NAME_WORDS = 60;

/** The words of an event `e`. */
const text_of = (event: string) =>
  `coalesce(json_extract(${event}.payload,'$.text'),(SELECT group_concat(json_extract(part.value,'$.text'),' ')
    FROM json_each(${event}.payload,'$.content') part))`;
/** One message can stand twice in the record, so its sender ID counts. */
function own_messages(sql: ReadSql, { from, to }: Pick<MonthEdges, 'from' | 'to'>): OwnMessage[] {
  const rows = sql.all<{
    at: number;
    sent: string | null;
    text: string | null;
    to: string | null;
    conversation_id: string;
  }>(
    `SELECT e.created_at AS at,json_extract(e.payload,'$.sender_message_id') AS sent,
      ${text_of('e')} AS text,json_extract(e.payload,'$.recipient.id') AS "to",e.conversation_id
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
  const net_of = (hidden_names: readonly PrivateName[]) => {
    const patterns = hidden_names.map((one) => name_pattern(one));
    return (line: string) => can_show(line) && !patterns.some((one) => line.search(one) !== -1);
  };
  const can_quote = net_of(hidden);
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
  const quote_with: MonthRecord['quote_with'] = (rule, most) => {
    if (harmless) return rule((text) => harmless.has(text) && can_quote(text));
    let found: PickedFact | null = null;
    const known = new Set<string>();
    for (let i = 0; i < most; i++) {
      const passed = new Set<string>();
      const next = rule((text) => {
        const can = !known.has(text) && can_quote(text);
        if (can) passed.add(text);
        return can;
      });
      found ??= next;
      const shown = [...passed].filter((text) => next?.says.includes(`“${text}”`));
      if (shown.length === 0) break;
      for (const text of shown) known.add(text);
    }
    for (const text of known) asked.add(text);
    return found;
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
    can_read: net_of(private_names(names, new Set(parts))),
    quote_with,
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

/** The conversations with work in the month. Every other read of the events starts from these.
 * Without the name of the index, SQLite reads the prompts of all time. */
const ACTIVE = `conversation_id IN (SELECT conversation_id
  FROM conversation_events INDEXED BY work_turn_dates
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

/**
 * The chats in which the person wrote, in order of time. An agent speaks to the person with a message
 * to them. In a turn without one, its last words are the answer. The words between its steps are not.
 */
export function read_talk(sql: ReadSql, { from, to }: MonthEdges): Line[] {
  const rows = sql.all<{
    chat: string;
    sequence: number;
    kind: string;
    at: number;
    is_own: number;
    sent: string | null;
    text: string | null;
  }>(
    `SELECT e.conversation_id AS chat,e.sequence,e.kind,e.created_at AS at,
      coalesce(d.sender_kind='owner',0) AS is_own,json_extract(e.payload,'$.sender_message_id') AS sent,
      CASE WHEN d.sender_kind='owner' OR e.kind='message_to_owner' THEN ${text_of('e')} END AS text
     FROM conversation_events e
     LEFT JOIN conversation_search_documents d
       ON d.conversation_id=e.conversation_id AND d.sequence=e.sequence AND e.kind='prompt'
     WHERE e.conversation_id IN (SELECT conversation_id FROM conversation_search_documents
         WHERE kind='prompt' AND sender_kind='owner' AND created_at>=? AND created_at<?)
       AND e.kind IN ('prompt','agent_message','message_to_owner','turn_ended')
       AND e.created_at>=? AND e.created_at<?
     ORDER BY e.conversation_id,e.sequence`,
    [from, to, from, to],
  );
  type Said = Line & { readonly sent: string | null };
  const talk: Said[] = [];
  let chat = '';
  let is_asked = false;
  let has_message = false;
  let last_words: { sequence: number; at: number } | null = null;
  const say = (at: number, by: Line['by'], text: string | null, sent: string | null = null) => {
    if (text?.trim()) talk.push({ t: at * 1000, chat, by, text, sent });
  };
  for (const row of rows) {
    if (row.chat !== chat)
      [chat, is_asked, has_message, last_words] = [row.chat, false, false, null];
    if (row.is_own) {
      is_asked = true;
      say(row.at, 'person', row.text, row.sent);
    } else if (row.kind === 'message_to_owner') {
      has_message = true;
      say(row.at, 'agent', row.text);
    } else if (row.kind === 'agent_message') last_words = row;
    else if (row.kind === 'turn_ended') {
      if (is_asked && !has_message && last_words) {
        const { text } = sql.get<{ text: string | null }>(
          `SELECT ${text_of('e')} AS text FROM conversation_events e WHERE conversation_id=? AND sequence=?`,
          [chat, last_words.sequence],
        )!;
        say(last_words.at, 'agent', text);
      }
      [is_asked, has_message, last_words] = [false, false, null];
    }
  }
  // One message can stand twice in the record, so its sender ID counts.
  const seen = new Set<string>();
  return talk
    .sort((a, b) => a.t - b.t)
    .filter(({ sent }) => sent === null || (!seen.has(sent) && seen.add(sent)))
    .map(({ t, chat, by, text }) => ({ t, chat, by, text }));
}
/** What the person wrote in this month and in the eleven before it, each line with its project. */
export function read_year(sql: ReadSql, month: string, zone: string): Line[] {
  let first = month;
  for (let i = 0; i < 11; i++) first = month_before(first);
  const { from } = month_edges(first, zone);
  const { to } = month_edges(month, zone);
  const project_of = new Map(
    sql
      .all<{ id: string; name: string }>(
        'SELECT t.id,p.name FROM tickets t JOIN projects p ON p.id=t.project_id',
      )
      .map(({ id, name }) => [id, name]),
  );
  return own_messages(sql, { from, to }).map(({ at, text, to: chat }) => {
    const project = project_of.get(chat);
    return { t: at * 1000, text, chat, by: 'person', ...(project && { project }) };
  });
}
