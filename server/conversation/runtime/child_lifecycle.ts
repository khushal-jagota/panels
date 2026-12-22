import type { CancellationAttempt } from '../cancellations.ts';
/** Child retirement and Worker cleanup checks. */
import { ConversationState } from './state.ts';
import type { BackendChild, ChildReference } from '../backends/contracts.ts';
import * as remote from './remote.ts';
import type { CleanupResult } from '../../worker_supervision/contracts.ts';
import type { WireValue } from '../../executor/contracts.ts';
import { decode_json } from '../../executor/protocol.ts';
import { PROTOCOL_VERSION } from '../../execution_configuration.ts';
import { LEASE_CONTINUITY_SECONDS } from '../../executor/configuration.ts';
import { other_machines_with_cleanup_record } from '../../executor/home_presence_store.ts';
import { cleanup_result } from '../../worker_supervision/inspection.ts';
import { isDeepStrictEqual } from 'node:util';
import { same_reference } from '../../executor/child_reference.ts';
import type { ConversationSystem } from '../contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql, ReadSql } from '../../core/database/contracts.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

/** Stop a child in the background. The machine's receipt confirms the stop. */
export function discard_child(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
  cancellation?: CancellationAttempt,
): void {
  void remote.schedule_child_retirement(host, state, child, true, cancellation);
}

export function retire_child_for_rebind(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
): Promise<boolean> {
  return remote.schedule_child_retirement(host, state, child, false);
}

/** Cleanup is complete only when no machine still holds a record for this Ticket. */
export async function recheck_worker_cleanup(
  host: SqliteProcessConversationSystem,
  ticket_id: string,
): Promise<CleanupResult> {
  const result = await recheck_present_machine_cleanup(host, ticket_id);
  if (!result.complete) return result;
  const others = host.options.store.start_admission_database.read((sql) => {
    const ticket = sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [
      ticket_id,
    ]);
    return ticket ? other_machines_with_cleanup_record(sql, ticket_id, ticket.machine_id) : [];
  });
  return others.length === 0
    ? result
    : cleanup_result(
        false,
        `An old process may still run on ${others.join(' and ')}, where this Ticket ran before`,
      );
}

/**
 * The machine where the Ticket runs now. A restart asks only this, because another machine that
 * never returns must not stop the Ticket.
 */
async function recheck_present_machine_cleanup(
  host: SqliteProcessConversationSystem,
  ticket_id: string,
): Promise<CleanupResult> {
  host.require_runtime_ownership();
  const read = () =>
    host.options.store.start_admission_database.read((sql) => {
      const row = sql.get<{ machine_id: string; conversation_id: string | null }>(
        'SELECT machine_id,conversation_id FROM tickets WHERE id=?',
        [ticket_id],
      );
      if (row === undefined) return null;
      const presence = sql.get<{
        lease_json: string | null;
        last_lease_at_ms: number | null;
        executor_incarnation: string;
      }>(
        'SELECT lease_json,last_lease_at_ms,executor_incarnation FROM machine_presence WHERE machine_id=?',
        [row.machine_id],
      );
      let lease: WireValue<'LeaseRequest'> | null = null;
      let fresh = false;
      if (presence?.lease_json !== null && presence?.lease_json !== undefined) {
        try {
          lease = decode_json(presence.lease_json, 'LeaseRequest');
          fresh =
            lease.cleanup_uncertainties !== undefined &&
            lease.identity.protocol_version === PROTOCOL_VERSION &&
            lease.identity.executor_incarnation === presence.executor_incarnation &&
            presence.last_lease_at_ms !== null &&
            Math.floor(host.unix_time_now() * 1000) - presence.last_lease_at_ms <=
              LEASE_CONTINUITY_SECONDS * 1000;
        } catch (error) {
          // Invalid lease evidence cannot prove cleanup.
          console.warn('executor lease evidence is invalid; it cannot prove cleanup', error);
        }
      }
      const uncertain = new Set(
        (lease?.cleanup_uncertainties ?? [])
          .filter((item) => item.ticket_id === ticket_id)
          .map((item) => item.conversation_id),
      );
      const historical = sql
        .all<{ executor_incarnation: string; child_id: string; conversation_id: string }>(
          "SELECT executor_incarnation,child_id,conversation_id FROM executor_child_assignments WHERE principal_kind='ticket' AND principal_id=?",
          [ticket_id],
        )
        .filter((item) => uncertain.has(item.conversation_id) || uncertain.has(''));
      return { ...row, historical, fresh: fresh && uncertain.size === 0 };
    });
  const ticket = read();
  if (ticket === null) return cleanup_result(false, 'The Ticket is unavailable');
  const state =
    ticket.conversation_id === null ? null : host.conversation_state(ticket.conversation_id);
  /**
   * The run whose end still needs a proof of the machine. The home closes a run only with one, or
   * after a new machine process reported no leftover. That new process knows no more about it.
   */
  const open_source = () => {
    if (state === null) return null;
    const run = host.retained_run(state);
    return run === null
      ? state.retained_child_reference
      : run.retirement_confirmed
        ? null
        : run.reference;
  };
  const source = open_source();
  const source_key = (item: ChildReference) =>
    JSON.stringify([item.executor_incarnation, item.child_id, item.conversation_id]);
  const sources = new Map(ticket.historical.map((item) => [source_key(item), item]));
  if (source !== null) sources.set(source_key(source), source);
  if (sources.size === 0) {
    const current = read();
    if (
      !current ||
      current.machine_id !== ticket.machine_id ||
      current.conversation_id !== ticket.conversation_id ||
      current.historical.length ||
      open_source() !== null
    )
      return cleanup_result(false, 'The Worker source changed during cleanup inspection');
    return cleanup_result(
      ticket.fresh && current.fresh,
      ticket.fresh && current.fresh
        ? 'No retained Worker source needs cleanup'
        : 'Fresh executor cleanup evidence is unavailable',
    );
  }
  if (host.worker_cleanup_recheck === null)
    return cleanup_result(false, 'The executor cleanup checker is unavailable');
  for (const recorded of sources.values()) {
    const result = await host.worker_cleanup_recheck(recorded, ticket_id);
    if (!result.complete) return result;
  }
  const current = read();
  const historical = new Set(ticket.historical.map(source_key));
  if (
    !current ||
    current.machine_id !== ticket.machine_id ||
    current.conversation_id !== ticket.conversation_id ||
    !isDeepStrictEqual(open_source(), source) ||
    current.historical.some((item) => !historical.has(source_key(item)))
  )
    return cleanup_result(false, 'The Worker source changed during cleanup inspection');
  if (!current.fresh)
    return cleanup_result(false, 'Fresh executor cleanup evidence is unavailable');
  return cleanup_result(true, 'Recorded Worker cleanup is complete');
}

type RetainedRun = ReturnType<SqliteProcessConversationSystem['retained_run']>;
function same_retained_run(left: RetainedRun, right: RetainedRun): boolean {
  if (left == null || right == null) return (left ?? null) === (right ?? null);
  return (
    same_reference(left.reference, right.reference) &&
    left.retirement_confirmed === right.retirement_confirmed
  );
}

/** A stop that must prove that the Ticket's Worker ended, and what happens under that proof. */
export interface ProvenStop {
  readonly ticket_id: string;
  readonly finish: Parameters<ConversationSystem['kill_for_restart']>[2];
}

export async function confirm_killed_source(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  restart?: ProvenStop,
): Promise<void> {
  const id = state.record.conversation_id;
  let check_cleanup: ((sql: TransactionSql) => void) | null = null;
  const inspected_remote = host.retained_run(state);
  let remote_inspected = false;
  if (restart) {
    const capture = (sql: ReadSql, require_fresh: boolean) => {
      const ticket = sql.get<{ machine_id: string; conversation_id: string | null }>(
        'SELECT machine_id,conversation_id FROM tickets WHERE id=?',
        [restart.ticket_id],
      );
      if (!ticket || ticket.conversation_id !== id)
        throw new PlannerError('retry_later', 'The Worker source changed');
      const presence = sql.get<{
        executor_incarnation: string;
        lease_json: string | null;
        last_lease_at_ms: number | null;
      }>(
        'SELECT executor_incarnation,lease_json,last_lease_at_ms FROM machine_presence WHERE machine_id=?',
        [ticket.machine_id],
      );
      if (require_fresh) {
        let fresh = false;
        try {
          const lease =
            presence?.lease_json == null ? null : decode_json(presence.lease_json, 'LeaseRequest');
          fresh =
            lease !== null &&
            lease.cleanup_uncertainties !== undefined &&
            lease.identity.protocol_version === PROTOCOL_VERSION &&
            lease.identity.executor_incarnation === presence?.executor_incarnation &&
            presence.last_lease_at_ms !== null &&
            Math.floor(host.unix_time_now() * 1000) - presence.last_lease_at_ms <=
              LEASE_CONTINUITY_SECONDS * 1000 &&
            !(lease.cleanup_uncertainties ?? []).some(
              (item) => item.ticket_id === restart.ticket_id,
            );
        } catch (error) {
          // Invalid evidence cannot prove remote cleanup.
          console.warn('executor lease evidence is invalid; it cannot prove remote cleanup', error);
        }
        if (!fresh)
          throw new PlannerError('retry_later', 'Fresh executor cleanup evidence is unavailable');
      }
      return {
        machine_id: ticket.machine_id,
        incarnation: presence?.executor_incarnation ?? null,
        assignments: sql.all(
          "SELECT executor_incarnation,child_id,conversation_id,closed_at_ms FROM executor_child_assignments WHERE principal_kind='ticket' AND principal_id=? ORDER BY executor_incarnation,child_id",
          [restart.ticket_id],
        ),
        run:
          sql.get(
            'SELECT executor_incarnation,child_id,stop_state FROM machine_runs WHERE conversation_id=?',
            [id],
          ) ?? null,
      };
    };
    const before = host.options.store.start_admission_database.read((sql) => capture(sql, false));
    const result = await recheck_present_machine_cleanup(host, restart.ticket_id);
    if (!result.complete) throw new PlannerError('retry_later', result.reason);
    remote_inspected = true;
    const inspected = host.options.store.start_admission_database.read((sql) => capture(sql, true));
    if (!isDeepStrictEqual(before, inspected))
      throw new PlannerError('retry_later', 'The Worker source changed during cleanup inspection');
    check_cleanup = (sql) => {
      if (!isDeepStrictEqual(capture(sql, true), inspected))
        throw new PlannerError(
          'retry_later',
          'The Worker source changed during cleanup inspection',
        );
    };
  }
  await state.lock.run(async () => {
    const retained = host.retained_run(state);
    const remote_receipt = retained?.retirement_confirmed === true;
    if (
      state.child !== null ||
      state.retained_child_reference !== null ||
      state.child_is_quarantined ||
      (state.retirement_task !== null && state.retiring_child !== null) ||
      (retained !== null && retained !== undefined && !remote_receipt) ||
      (remote_inspected && !same_retained_run(retained, inspected_remote)) ||
      (restart !== undefined && state.held_prompts.length > 0)
    )
      throw new PlannerError(
        'retry_later',
        'The old Worker is not proven ended. Recheck Worker cleanup.',
      );
    if (restart) {
      try {
        await restart.finish(check_cleanup);
      } catch (error) {
        const linked = host.options.store.start_admission_database.read(
          (sql) =>
            sql.get('SELECT 1 FROM tickets WHERE id=? AND conversation_id=?', [
              restart.ticket_id,
              id,
            ]) !== undefined,
        );
        if (!linked) state.restart_retired = true;
        throw error;
      }
      state.restart_retired = true;
    }
  });
}
