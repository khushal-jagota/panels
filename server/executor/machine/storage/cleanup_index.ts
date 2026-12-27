import { is_record } from '../../../core/records.ts';
import { same_reference, reference_key } from '../../child_reference.ts';
import type { ChildReference } from '../../wire.generated.ts';
import type { CleanupCommandEvidence, CleanupQuery } from '../cleanup_contracts.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';

interface Entry {
  operation: 'start' | 'stop';
  source: ChildReference;
  ticket_id: string | null;
  modern: boolean;
}

function reference(value: unknown): ChildReference {
  if (!is_record(value)) throw new Error();
  const { executor_incarnation, child_id, conversation_id } = value;
  if (
    typeof executor_incarnation !== 'string' ||
    !executor_incarnation ||
    typeof child_id !== 'string' ||
    !child_id ||
    typeof conversation_id !== 'string' ||
    !conversation_id
  )
    throw new Error();
  return { executor_incarnation, child_id, conversation_id };
}

function parse(body: Buffer | string): unknown {
  return JSON.parse(
    typeof body === 'string' ? body : new TextDecoder('utf-8', { fatal: true }).decode(body),
  );
}

function proves_stop(id: string, entry: Entry, body: Buffer | string): boolean {
  const result = parse(body);
  if (!is_record(result) || result.command_id !== id) throw new Error();
  const outcome = result.child_outcome;
  if (outcome == null) return false;
  if (
    !is_record(outcome) ||
    (outcome.disposition !== 'succeeded' &&
      outcome.disposition !== 'refused' &&
      outcome.disposition !== 'uncertain') ||
    outcome.command_id !== id ||
    !same_reference(reference(outcome.child), entry.source)
  )
    throw new Error();
  return (
    (entry.operation === 'stop' && outcome.disposition === 'succeeded') ||
    (entry.operation === 'start' && outcome.disposition === 'refused')
  );
}

/** Old commands outlive the wire format. Keep only the fields that prove cleanup. */
export class CleanupIndex {
  private readonly entries = new Map<string, Entry>();
  private readonly tickets = new Map<string, Set<string>>();
  private readonly stops = new Map<string, Set<string>>();
  private readonly owners = new Map<string, string>();
  private readonly problems: CleanupCommandEvidence['problems'] = [];

  add(id: string, body: Buffer | string | object): void {
    let ticket_id: string | null = null;
    try {
      const command = typeof body === 'string' || Buffer.isBuffer(body) ? parse(body) : body;
      if (!is_record(command)) throw new Error();
      const child = command.child_command;
      if (child == null) {
        if (command.command_id !== id) throw new Error();
        return;
      }
      if (!is_record(child)) throw new Error();
      const args = child.arguments;
      if (
        typeof child.operation === 'string' &&
        child.operation !== 'start' &&
        child.operation !== 'stop' &&
        !(is_record(args) && (args.kind === 'start' || args.kind === 'stop' || args.resolved_start))
      )
        return;
      if (!is_record(args)) throw new Error();
      if (child.operation === 'start' || args.kind === 'start' || args.resolved_start) {
        if (!is_record(args.resolved_start)) throw new Error();
        const role = args.resolved_start.role_materials;
        if (role !== null) {
          if (!is_record(role)) throw new Error();
          const identity = role.identity_environment_variables ?? [];
          if (!Array.isArray(identity)) throw new Error();
          for (const pair of identity) {
            if (!Array.isArray(pair)) throw new Error();
            if (pair[0] === 'PLAN_TICKET_ID') {
              if (typeof pair[1] !== 'string' || !pair[1]) throw new Error();
              ticket_id = pair[1];
            }
          }
          // A reviewer or a sub-agent is not the Worker, so the next Worker does not wait for its cleanup.
          if (
            identity.some(
              ([name, value]) =>
                name === 'PLAN_ACTOR' && ['reviewer', 'subagent'].includes(String(value)),
            )
          )
            ticket_id = null;
        }
      }
      if (
        command.command_id !== id ||
        child.command_id !== id ||
        (args.kind !== undefined && args.kind !== child.operation) ||
        (child.operation !== 'start' && child.operation !== 'stop')
      )
        throw new Error();
      const source = reference(child.child);
      const identity = reference_key(source);
      if (child.operation === 'start') {
        if (!ticket_id) return;
        if (
          args.supervision_protocol !== undefined &&
          !Number.isSafeInteger(args.supervision_protocol)
        )
          throw new Error();
        this.owners.set(identity, ticket_id);
        const ids = this.tickets.get(ticket_id) ?? new Set<string>();
        ids.add(id);
        this.tickets.set(ticket_id, ids);
      } else {
        const ids = this.stops.get(identity) ?? new Set<string>();
        ids.add(id);
        this.stops.set(identity, ids);
      }
      this.entries.set(id, {
        operation: child.operation,
        source,
        ticket_id,
        modern: args.supervision_protocol === 24,
      });
    } catch {
      const reason = `Cannot read cleanup command ${id}`;
      console.warn(reason);
      this.problems.push({ ticket_id, reason });
    }
  }

  private select({ ticket_id, source }: CleanupQuery): string[] {
    if (ticket_id === undefined) return [...this.entries.keys()];
    const ids = new Set(this.tickets.get(ticket_id));
    const include_stops = (child: ChildReference) => {
      for (const id of this.stops.get(reference_key(child)) ?? []) ids.add(id);
    };
    for (const id of this.tickets.get(ticket_id) ?? []) include_stops(this.entries.get(id)!.source);
    if (source) include_stops(source);
    return [...ids];
  }

  evidence(sql: ReadSql, query: CleanupQuery): CleanupCommandEvidence {
    const evidence: CleanupCommandEvidence = {
      sources: [],
      modern: [],
      stopped: [],
      problems: this.problems.filter(
        (p) => query.ticket_id === undefined || !p.ticket_id || p.ticket_id === query.ticket_id,
      ),
    };
    const rows = sql.all<{ command_id: string; result_json: Buffer | string | null }>(
      'SELECT command_id,result_json FROM commands WHERE command_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
      [JSON.stringify(this.select(query))],
    );
    for (const { command_id: id, result_json } of rows) {
      const entry = this.entries.get(id)!;
      const { ticket_id, source, modern } = entry;
      if (ticket_id) {
        evidence.sources.push({ ticket_id, source });
        if (modern) evidence.modern.push(source);
      }
      if (result_json === null) continue;
      try {
        if (proves_stop(id, entry, result_json)) evidence.stopped.push(source);
      } catch {
        const reason = `Cannot read cleanup result for command ${id}`;
        console.warn(reason);
        evidence.problems.push({
          ticket_id: ticket_id ?? this.owners.get(reference_key(source)) ?? query.ticket_id ?? null,
          reason,
        });
      }
    }
    return evidence;
  }
}
