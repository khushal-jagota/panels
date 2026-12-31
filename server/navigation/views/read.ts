import { subagent_in, subagent_name } from '../../agent_identity/subagents.ts';
import {
  currentStageLabel,
  currentStageMark,
  stageMarkerStatus,
} from '../../tickets/logic/status_presentation.ts';
import { canonical_principal } from '../../agent_identity/data.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { redacted_failure_text } from '../../conversation/logic/backend_events.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  Continuity,
  NavigationRecord,
  ViewContent,
  ViewCounts,
  ViewRecord,
  ViewRequest,
  ViewWindow,
  ViewWindowRequest,
  ViewWorkingTicket,
} from '../../shared/navigation.ts';
import { coverage } from '../data/registry.ts';
import { SCHEMA_VERSION } from '../contracts.ts';
import { compact, digest, ORDERING_GENERATION, rowText } from '../logic/json.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { windowKey } from '../logic/view.ts';
import { VIEW_CONFIG } from './configuration.ts';
import { reviewedStage } from '../../shared/agentReviewer.ts';
import type { Fact, Key, WindowPosition, WorkingTask, WorkingAgents } from './contracts.ts';
import { project, ticket_presentation } from './logic.ts';
import { binaryCompare } from './ordering.ts';
import { orderedRows } from './ordered.ts';
import type { OrderedRows } from './ordered.ts';
import { record } from './review.ts';
const identity = (key: Key): string => compact(key);
function sortPairs(left: Key, right: Key): number {
  return binaryCompare(left[0], right[0]) || binaryCompare(left[1], right[1]);
}
export function continuity(sql: ReadSql): Continuity {
  const source = coverage(sql);
  const meta = sql.get<{
    projection_version: number;
    epoch: string;
    revision: number;
    ordering_generation: string;
  }>('SELECT projection_version,epoch,revision,ordering_generation FROM navigation_view_meta');
  if (
    source.schema_version !== SCHEMA_VERSION ||
    !meta ||
    meta.projection_version !== 1 ||
    meta.epoch !== source.epoch ||
    String(meta.revision) !== source.revision ||
    meta.ordering_generation !== ORDERING_GENERATION ||
    sql.get('SELECT 1 FROM navigation_dirty LIMIT 1')
  )
    throw new NavigationUnavailable('scoped navigation projection is not activated');
  return source;
}
function anchor(binding: string, row: WindowPosition): string {
  const values = [row[0], row[1].toString('hex'), row[2].toString('hex'), row[3], row[4]];
  return Buffer.from(compact([binding, values]))
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}
class StaleViewAnchor extends Error {}
function decode(binding: string, value: string): WindowPosition {
  try {
    if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error();
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== 'string' ||
      !Array.isArray(parsed[1])
    )
      throw new Error();
    const row: unknown[] = parsed[1];
    if (
      row.length !== 5 ||
      !Number.isInteger(row[0]) ||
      row.slice(1).some((value) => typeof value !== 'string')
    )
      throw new Error();
    const hex = [row[1] as string, row[2] as string];
    if (hex.some((text) => !/^(?:[a-f0-9]{2})*$/.test(text))) throw new Error();
    const result: WindowPosition = [
      row[0] as number,
      Buffer.from(hex[0], 'hex'),
      Buffer.from(hex[1], 'hex'),
      row[3] as string,
      row[4] as string,
    ];
    if (anchor(parsed[0], result) !== value) throw new Error();
    if (parsed[0] !== binding) throw new StaleViewAnchor();
    return result;
  } catch (error) {
    if (error instanceof StaleViewAnchor) throw error;
    throw new Error('invalid navigation anchor');
  }
}
interface StoredActiveTicket {
  id: string;
  ticket: string;
  conversation_id: string | null;
  conversation: string | null;
}
// CROSS JOIN fixes the order: from the listed Tickets to their records, not from every Ticket.
function activeTickets(sql: ReadSql, locale: string) {
  const [first, last] = ['["rail_tickets",', '["rail_tickets"-'];
  return sql.all<StoredActiveTicket>(
    `SELECT m.id, t.value AS ticket, c.id AS conversation_id, c.value AS conversation
    FROM navigation_view_memberships m
    CROSS JOIN navigation_view_index i ON i.kind='ticket' AND i.id=m.id
    CROSS JOIN navigation_records t ON t.kind='ticket' AND t.id=m.id
    LEFT JOIN navigation_records c ON c.kind='conversation' AND c.id=i.conversation_id
    WHERE m.section_key>=? AND m.section_key<? AND m.section_key LIKE '%,"all","all"]'
      AND m.profile='current' AND m.locale=? ORDER BY m.id`,
    [first, last, locale],
  );
}
function ticketRow(id: string, raw: Fact, conversation: Fact | null, settled: boolean): ViewRecord {
  const row = project({ kind: 'ticket', id, value: raw } as NavigationRecord);
  const presentation = ticket_presentation(raw, conversation?.attention?.current ?? null, settled);
  Object.assign(row.value, presentation, {
    stage_display: {
      label: currentStageLabel(
        presentation,
        raw.is_backlogged,
        conversation?.pending_ask?.kind,
        raw.ceiling_holder,
      ),
      mark: currentStageMark(
        stageMarkerStatus(presentation.group, raw.ticket_status),
        !!raw.gating_field &&
          raw.proposal_field === raw.gating_field &&
          presentation.group !== 'blocked',
      ),
    },
  });
  return row;
}
function dependencies([kind]: Key, raw: Fact, full: boolean): Key[] {
  if (kind === 'address')
    return [
      [raw.owner_kind, raw.owner_id],
      ['conversation', raw.conversation_id],
    ];
  if (!['ticket', 'manager', 'chief'].includes(kind)) return [];
  const needed: Key[] = [];
  if (raw.conversation_id) needed.push(['conversation', raw.conversation_id]);
  if (raw.project_id && (kind !== 'manager' || full)) needed.push(['project', raw.project_id]);
  if (kind === 'ticket')
    needed.push(raw.manager_kind === 'chief' ? ['chief', 'chief'] : ['manager', raw.manager_id]);
  return needed;
}
interface ActiveRow {
  ticket: string;
  conversation: string | null;
  settled: boolean;
  raw: Fact;
  row: ViewRecord;
  conversationRow: ViewRecord | null;
}
// An entry holds only while its stored texts are the same.
let lastActiveRows = new Map<string, ActiveRow>();
const loggedBrokenTickets = new Set<string>();
interface PendingWindow {
  window: ViewWindowRequest;
  key: string;
  binding: string;
  total: number;
  backward: boolean;
  order: OrderedRows | null;
  rows: WindowPosition[];
  accepted: WindowPosition[];
}
export function readContent(sql: ReadSql, value: ViewRequest): [Continuity, ViewContent] {
  const sourceCoverage = continuity(sql);
  const records = new Map<string, ViewRecord>();
  const keys = new Map<string, Key>();
  // The budgets below bound only the pages.
  const unbudgeted = new Set<string>();
  let used = 0;
  const facts = new Map<string, Fact | null>();
  function fact(key: Key): Fact | null {
    const encoded = identity(key);
    let value = facts.get(encoded);
    if (value === undefined) facts.set(encoded, (value = record(sql, key)));
    return value;
  }
  /** Reads these records and all that they depend on, one query for each step of dependency. */
  function loadFacts(wanted: { key: Key; full: boolean }[]): void {
    while (wanted.length) {
      const missing = new Map(
        wanted
          .map(({ key }): [string, Key] => [identity(key), key])
          .filter(([id]) => !facts.has(id)),
      );
      if (missing.size)
        for (const row of sql.all<{ kind: string; id: string; value: string }>(
          `SELECT r.kind,r.id,r.value FROM json_each(?) k CROSS JOIN navigation_records r
          ON r.kind=json_extract(k.value,'$[0]') AND r.id=json_extract(k.value,'$[1]')`,
          [JSON.stringify([...missing.values()])],
        ))
          facts.set(identity([row.kind, row.id]), JSON.parse(row.value) as Fact);
      wanted = wanted.flatMap(({ key, full }) => {
        const raw = facts.get(identity(key));
        return raw ? dependencies(key, raw, full).map((next) => ({ key: next, full: true })) : [];
      });
    }
  }
  const parentSettled = (ticket: Fact): boolean =>
    ticket.manager_kind === 'manager' &&
    !!ticket.manager_id &&
    Boolean(fact(['manager', ticket.manager_id])?.settled);
  const recordBytes =
    VIEW_CONFIG.maximum_bytes - Math.min(128 * 1024, Math.floor(VIEW_CONFIG.maximum_bytes / 4));
  function closure(key: Key, settledOnly: boolean): Map<string, ViewRecord> {
    const pending: { key: Key; full: boolean }[] = [{ key, full: !settledOnly }];
    const found = new Map<string, ViewRecord>();
    while (pending.length) {
      const { key: item, full } = pending.pop()!;
      const encoded = identity(item);
      const existing = found.get(encoded) ?? records.get(encoded);
      if (existing !== undefined && (item[0] !== 'manager' || !full || 'recap' in existing.value))
        continue;
      const raw = fact(item);
      if (raw === null) throw new NavigationUnavailable('navigation view dependency is absent');
      const row =
        item[0] === 'ticket'
          ? ticketRow(
              item[1],
              raw,
              raw.conversation_id ? fact(['conversation', raw.conversation_id]) : null,
              parentSettled(raw),
            )
          : project({ kind: item[0], id: item[1], value: raw } as NavigationRecord, !full);
      found.set(encoded, row);
      keys.set(encoded, item);
      for (const needed of dependencies(item, raw, full)) pending.push({ key: needed, full: true });
    }
    return found;
  }
  function admit(key: Key, required = false, settledOnly = false): boolean {
    const additional = closure(key, settledOnly);
    let size = 0,
      newKeys = 0;
    for (const [key, row] of additional) {
      const old = records.get(key);
      size += Buffer.byteLength(rowText(row)) - (old ? Buffer.byteLength(rowText(old)) : 0);
      if (!old) newKeys++;
    }
    if (
      records.size - unbudgeted.size + newKeys > VIEW_CONFIG.maximum_records ||
      used + size > recordBytes
    ) {
      if (required)
        throw new NavigationUnavailable('selected navigation content exceeds its budget');
      return false;
    }
    for (const [key, row] of additional) records.set(key, row);
    used += size;
    return true;
  }
  const active: ViewWindow['members'] = [];
  function activeRow(key: Key, row: ViewRecord): void {
    const encoded = identity(key);
    records.set(encoded, row);
    keys.set(encoded, key);
    unbudgeted.add(encoded);
  }
  function activeEntry(stored: StoredActiveTicket): ActiveRow {
    const { id, ticket, conversation_id, conversation } = stored;
    const last = lastActiveRows.get(id);
    const raw = last?.ticket === ticket ? last.raw : (JSON.parse(ticket) as Fact);
    const settled = parentSettled(raw);
    if (last?.ticket === ticket && last.conversation === conversation && last.settled === settled)
      return last;
    const value = conversation === null ? null : (JSON.parse(conversation) as Fact);
    const row = ticketRow(id, raw, value, settled);
    const conversationRow =
      value && project({ kind: 'conversation', id: conversation_id, value } as NavigationRecord);
    rowText(row);
    if (conversationRow) rowText(conversationRow);
    return { ticket, conversation, settled, raw, row, conversationRow };
  }
  if (value.windows.some((window) => window.section === 'active_tickets')) {
    const rows = activeTickets(sql, value.locale);
    const held = new Map<string, ActiveRow>();
    for (const stored of rows) {
      const { id, conversation_id } = stored;
      const key: Key = ['ticket', id];
      try {
        const entry = activeEntry(stored);
        const needed = dependencies(key, entry.raw, true)
          .filter(([kind]) => kind !== 'conversation' || !entry.conversationRow)
          .flatMap((next) => [...closure(next, false)]);
        activeRow(key, entry.row);
        if (entry.conversationRow)
          activeRow(['conversation', conversation_id!], entry.conversationRow);
        for (const [encoded, row] of needed) activeRow(keys.get(encoded)!, row);
        held.set(id, entry);
        active.push({ kind: 'ticket', id });
        loggedBrokenTickets.delete(id);
      } catch (error) {
        // Every change reads the list again, so one broken Ticket must not fill the log.
        if (!loggedBrokenTickets.has(id))
          console.error(`navigation leaves out Ticket ${id}: ${(error as Error).message}`);
        loggedBrokenTickets.add(id);
      }
    }
    lastActiveRows = held;
  }
  admit(['chief', 'chief'], true);
  const selected = value.selected;
  const selectedExists =
    !!selected &&
    !!sql.get('SELECT 1 FROM navigation_view_index WHERE kind=? AND id=?', [
      selected.kind,
      selected.id,
    ]);
  if (selected && selectedExists) admit([selected.kind, selected.id], true);
  if (value.selected_conversation_id && (!selected || selectedExists)) {
    if (!selected) throw new Error('old conversation requires its selected owner');
    const address = sql.get<{ id: string }>(
      "SELECT id FROM navigation_view_index WHERE conversation_id=? AND owner_kind=? AND owner_id=? AND kind='address' ORDER BY id LIMIT 1",
      [value.selected_conversation_id, selected.kind, selected.id],
    );
    if (!address)
      throw new NavigationUnavailable('selected conversation is not addressed to this owner');
    admit(['address', address.id], true);
  }
  const pendingWindows: PendingWindow[] = [];
  for (let window of value.windows) {
    if (window.section === 'active_tickets') continue;
    const key = windowKey(window);
    const binding = digest([
      key,
      'current',
      value.locale,
      ORDERING_GENERATION,
      sourceCoverage.epoch,
      null,
    ]);
    let boundary: WindowPosition | null;
    try {
      boundary = window.anchor === null ? null : decode(binding, window.anchor);
    } catch (error) {
      if (!(error instanceof StaleViewAnchor)) throw error;
      window = { ...window, anchor: null, direction: 'after' };
      boundary = null;
    }
    const total =
      sql.get<{ value: number }>(
        'SELECT value FROM navigation_view_counts WHERE section_key=? AND profile=? AND locale=?',
        [key, 'current', value.locale],
      )?.value ?? 0;
    let backward = window.direction === 'before';
    const order =
      window.limit && total ? orderedRows(sql, [key, 'current', value.locale], total) : null;
    function pageRows(start: number): WindowPosition[] {
      const result: WindowPosition[] = [];
      if (!order) return result;
      order.load(backward ? start - window.limit + 1 : start, window.limit);
      for (let step = 0; step < window.limit; step++) {
        const index = backward ? start - step : start + step;
        if (index < 0 || index >= total) break;
        result.push(order.row(index));
      }
      return result;
    }
    const start =
      boundary === null
        ? backward
          ? total - 1
          : window.start === undefined || window.start < total
            ? (window.start ?? 0)
            : Math.max(0, total - window.limit)
        : order === null
          ? 0
          : backward
            ? order.seek(boundary, false) - 1
            : order.seek(boundary, true);
    let rows = pageRows(start);
    if (!rows.length && total && window.limit && boundary !== null) {
      backward = !backward;
      rows = pageRows(backward ? total - 1 : 0);
      window = { ...window, anchor: null, direction: backward ? 'before' : 'after' };
    }
    pendingWindows.push({ window, key, binding, total, backward, order, rows, accepted: [] });
  }
  function admitMember(item: PendingWindow, row: WindowPosition): boolean {
    return admit([row[3], row[4]], false, item.window.section === 'settled');
  }
  loadFacts(
    pendingWindows.flatMap(({ rows, window }) =>
      rows.map((row) => ({ key: [row[3], row[4]] as Key, full: window.section !== 'settled' })),
    ),
  );
  // Give each window one closure before any window consumes its remaining page budget.
  for (const item of pendingWindows)
    for (const row of item.rows.slice(0, 1)) if (admitMember(item, row)) item.accepted.push(row);
  for (let position = 1; position < VIEW_CONFIG.maximum_window_rows; position++)
    for (const item of pendingWindows) {
      if (
        position < item.rows.length &&
        item.accepted.length === position &&
        admitMember(item, item.rows[position])
      )
        item.accepted.push(item.rows[position]);
    }
  const pages: ViewWindow[] = pendingWindows.map((item) => {
    const { window, key, binding, backward, total, accepted, order } = item;
    if (backward) accepted.reverse();
    function continuation(row: WindowPosition, direction: '<' | '>'): string | null {
      const index = order!.index(row);
      const exists = direction === '<' ? index > 0 : index + 1 < total;
      return exists ? anchor(binding, row) : null;
    }
    return {
      forward_overlap:
        accepted.length > 1 && continuation(accepted.at(-1)!, '>')
          ? continuation(accepted[Math.max(0, Math.floor(accepted.length / 2) - 1)], '>')
          : null,
      backward_overlap:
        accepted.length > 1 && continuation(accepted[0], '<')
          ? continuation(accepted[Math.floor(accepted.length / 2)], '<')
          : null,
      window_id: digest(key),
      request: window,
      members: accepted.map((row) => ({
        kind: row[3],
        id: row[4],
      })) as ViewWindow['members'],
      total,
      first_position: accepted.length ? order!.index(accepted[0]) : 0,
      previous: accepted.length ? continuation(accepted[0], '<') : null,
      next: accepted.length ? continuation(accepted.at(-1)!, '>') : null,
    };
  });
  const globals = Object.fromEntries(
    sql
      .all<{ name: string; value: number }>(
        'SELECT name,value FROM navigation_view_globals ORDER BY name',
      )
      .map((row) => [row.name, row.value]),
  );
  if (
    compact(Object.keys(globals).sort()) !==
    compact(['running_conversations', 'out_claims', 'review', 'unread', 'settled'].sort())
  )
    throw new NavigationUnavailable('navigation aggregates are incomplete');
  const sorted = [...records].sort(([left], [right]) =>
    sortPairs(keys.get(left)!, keys.get(right)!),
  );
  const counts = globals as unknown as ViewCounts;
  const working_tickets = workingTickets(sql);
  const budgeted = sorted.reduce(
    (total, [key, row]) =>
      unbudgeted.has(key) ? total : total + Buffer.byteLength(rowText(row)) + 1,
    Buffer.byteLength(compact({ records: [], windows: pages, counts, working_tickets })),
  );
  if (budgeted > VIEW_CONFIG.maximum_bytes)
    throw new NavigationUnavailable('navigation content and metadata exceed the view budget');
  const windows = value.windows.map((request): ViewWindow =>
    request.section === 'active_tickets'
      ? {
          window_id: digest(windowKey(request)),
          request,
          members: active,
          total: active.length,
          first_position: 0,
          previous: null,
          next: null,
          forward_overlap: null,
          backward_overlap: null,
        }
      : pages.shift()!,
  );
  return [
    sourceCoverage,
    { records: sorted.map(([, row]) => row), windows, counts, working_tickets },
  ];
}

// CROSS JOIN fixes the order: from the few conversations at work to their Tickets, not from every Ticket.
function workingTickets(sql: ReadSql): ViewWorkingTicket[] {
  return sql.all<ViewWorkingTicket>(
    `SELECT i.id,i.parent_kind,i.parent_id,
      json_extract(m.section_key,'$[2]') AS "group",
      json_extract(r.value,'$.machine_id') AS machine_id,json_extract(r.value,'$.locale') AS locale
    FROM navigation_view_current_conversations c
    CROSS JOIN navigation_view_index i ON i.conversation_id=c.conversation_id AND i.kind='ticket'
    CROSS JOIN navigation_records r ON r.kind=i.kind AND r.id=i.id
    CROSS JOIN navigation_view_memberships m ON m.kind=i.kind AND m.id=i.id
      AND m.profile='current' AND m.locale=? AND m.section_key LIKE '["children",%,"all"]'
      AND json_extract(m.section_key,'$[2]')!='all'
    WHERE c.working=1 AND NOT COALESCE(json_extract(r.value,'$.terminal'),0) ORDER BY i.id`,
    [VIEW_CONFIG.locales[0]],
  );
}

function workingTasks(sql: ReadSql, conversation_id: string): WorkingTask[] {
  return sql
    .all<WorkingTask>(
      `
    SELECT b.task_description, (
      SELECT e.created_at FROM conversation_events e
      WHERE e.conversation_id=b.conversation_id AND e.kind='background_task_started'
        AND json_extract(e.payload,'$.task_id')=b.task_id
      ORDER BY e.sequence DESC LIMIT 1
    ) AS started_at
    FROM conversation_background_tasks b WHERE b.conversation_id=? ORDER BY b.rowid`,
      [conversation_id],
    )
    .map((task) => ({ ...task, task_description: redacted_failure_text(task.task_description) }));
}

export function workingAgents(sql: ReadSql): WorkingAgents {
  continuity(sql);
  const count = sql.get<{ value: number }>(
    "SELECT value FROM navigation_view_globals WHERE name='running_conversations'",
  );
  if (!count) throw new NavigationUnavailable('working count is unavailable');
  const current = sql.all<{ conversation_id: string }>(
    'SELECT conversation_id FROM navigation_view_current_conversations WHERE working=1 ORDER BY conversation_id',
  );
  const agents = current.map(({ conversation_id }) => {
    const principal = canonical_principal(sql, conversation_id);
    const owner =
      principal?.kind === 'reviewer'
        ? { kind: principal.kind, id: reviewedStage(principal.id).ticket_id }
        : principal?.kind === 'chief' ||
            principal?.kind === 'manager' ||
            principal?.kind === 'ticket' ||
            principal?.kind === 'subagent'
          ? { kind: principal.kind, id: principal.id }
          : null;
    const subagent = subagent_in(sql, conversation_id);
    const source =
      owner && owner.kind !== 'subagent'
        ? record(sql, [owner.kind === 'reviewer' ? 'ticket' : owner.kind, owner.id])
        : null;
    const title = subagent
      ? subagent_name(sql, subagent)
      : ((owner?.kind === 'chief' ? source?.label : source?.title) ?? null);
    const conversation = record(sql, ['conversation', conversation_id]);
    const activity = conversation?.attention?.current?.activity ?? null;
    const machine_id = conversation_machine_id(sql, conversation_id);
    const machine_name =
      sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [machine_id])
        ?.name ?? null;
    const missing = [];
    if (!owner) missing.push('owner');
    else if (title === null) missing.push('title');
    if (activity === null) missing.push('activity');
    if (machine_name === null) missing.push('machine');
    const background_tasks = workingTasks(sql, conversation_id);
    return {
      conversation_id,
      kind: owner?.kind ?? null,
      id: owner?.id ?? null,
      title,
      activity,
      machine_id,
      machine_name,
      reason: missing.length ? `Missing ${missing.join(', ')}` : null,
      background_task_count: background_tasks.length,
      background_tasks,
    };
  });
  return { running_conversations: count.value, agents };
}
