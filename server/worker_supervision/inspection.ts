import { stringify_python_json } from '../core/http/numeric_json.ts';
/** Journal inspection and bounded cleanup share the same locked source evidence. */
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import type { LocalChildIdentity } from '../conversation/local_child_contracts.ts';
import type {
  CleanupResult,
  CleanupUncertainty,
  InspectionContext,
  ProcessObservation,
  ReconciliationRecord,
  ReconciliationResult,
  WorkerProcessRecord,
} from './contracts.ts';
import {
  FINISHED_RECORD_SECONDS,
  INSPECTION_SECONDS,
  KILL_PROOF_SECONDS,
  STOP_SECONDS,
  TERM_SECONDS,
} from './config.ts';
import {
  alive,
  leaderless_session,
  retirement_process_scope,
  validate_pending_shape,
} from './logic/ownership.ts';
import { capture_observation } from './observation.ts';
import { WorkerSupervisionRuntime } from './runtime.ts';
import * as records from './records.ts';
import { cleanup_transport } from '../platform_runtime/darwin/launchd/transport.ts';

export const failure_message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
export const CLEANUP_SCOPE =
  'Linux cleanup requires empty delegated cgroup custody for all inherited descendants. Legacy or unsupported Linux custody retains a cleanup fence. Processes launched through external brokers are outside descendant custody. Mac Worker liveness depends only on the exact launchd job. After job absence, same-user processes with the exact REGULAR_STAFF_WORKER_JOB marker receive a best-effort sweep. Processes without that marker can survive and never fence restart. Legacy Mac records use exact process birth checks.';
export function cleanup_result(complete: boolean, reason: string): CleanupResult {
  return { complete, reason, scope: CLEANUP_SCOPE };
}
/** The kill is accepted. Whoever stopped the agent is done, and later cleanup proves the end. */
function killed_result(): CleanupResult {
  return {
    ...cleanup_result(true, 'The system accepted the kill, and cleanup continues'),
    remains: true,
  };
}
export interface InspectionOptions {
  readonly runtime: WorkerSupervisionRuntime;
  readonly identity?: LocalChildIdentity;
  readonly deadline?: number;
  readonly context?: InspectionContext;
  readonly revoke_pending?: boolean;
}
/**
 * The processes that a session without its leader can still claim. The cgroup names them exactly.
 * Without one, only the first stop by the launcher itself trusts the session. It watched the session
 * until now. At any later time, Linux can have used the session number again.
 */
async function claimable_orphans(
  record: WorkerProcessRecord,
  observation: ProcessObservation,
  runtime: WorkerSupervisionRuntime,
): Promise<ReadonlySet<number> | null> {
  if (record.cgroup_joined && record.cgroup && runtime.cgroups)
    try {
      return new Set(await runtime.cgroups.members(record.cgroup));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return new Set();
    }
  const watched = record.owner != null && alive(record.owner, observation.stable);
  return watched && record.state !== 'not_proven' ? null : new Set();
}
export async function observe_unlocked(
  path: string,
  options: InspectionOptions & {
    deadline: number;
    observation?: ProcessObservation;
    fresh?: boolean;
  },
): Promise<WorkerProcessRecord> {
  const { runtime, deadline } = options;
  const record = await records.read(path);
  const previous = stringify_python_json(record, { sort_keys: true, ensure_ascii: true });
  validate_pending_shape(record);
  const context = options.context ?? (await runtime.context(deadline));
  if (context.host.host !== record.host)
    throw new Error('Worker process record belongs to another machine');
  if (context.host.boot !== record.boot) {
    if (record.launchd_socket_directory) await cleanup_transport(record.launchd_socket_directory);
    Object.assign(record, {
      state: 'complete',
      boot_ended: true,
      reason: 'The recorded boot ended',
    });
  } else if (record.launchd) {
    // Job custody never falls through to PID or session discovery.
    if (!runtime.jobs) throw new Error('Worker launchd inspector is unavailable');
    const token = basename(path, '.json');
    const { domain } = runtime.jobs.identity(dirname(path), token);
    // The label also holds the folder of its start, and the folder of a machine can move.
    if (record.launchd.domain !== domain || !record.launchd.label.endsWith('.' + token))
      throw new Error('Worker launchd custody does not match its record');
  } else if (record.state !== 'complete') {
    const observation =
      options.observation ??
      (options.fresh
        ? await runtime.fresh.capture(context, deadline)
        : await capture_observation(context, deadline));
    const found = retirement_process_scope(
      record,
      observation,
      context.primitives.owns_isolated_session_members,
      leaderless_session(record, observation) === null
        ? null
        : await claimable_orphans(record, observation, runtime),
    );
    const known = new Set(found.map((process) => `${process.pid}:${process.birth}`));
    const root = record.root;
    let members: typeof found = [];
    if (root != null && record.isolated && root.session === root.pid) {
      const leader = observation.stable.get(root.pid);
      if (!leader || leader.birth === root.birth) {
        members = (observation.latest_sessions.get(root.session) ?? []).filter(
          (process) => !process.zombie && !known.has(`${process.pid}:${process.birth}`),
        );
      }
    }
    // Retire only incarnations the cleanup check would already count as ended. Absence
    // from the stable pair is not that proof: a live process can change between inventories.
    record.processes = [];
    for (const process of found)
      if (
        alive(process, observation.stable) ||
        !(await context.primitives.is_absent(process, deadline))
      )
        record.processes.push(process);
    record.unattributed_session_members = members;
    delete record.observation_error;
  }
  if (stringify_python_json(record, { sort_keys: true, ensure_ascii: true }) !== previous)
    await records.write(path, record);
  return record;
}
function identity_matches(
  record: WorkerProcessRecord,
  identity: LocalChildIdentity | undefined,
): boolean {
  return (
    identity === undefined ||
    (record.launchd !== undefined &&
      record.boot === identity.boot &&
      identity.unit === `${record.launchd.domain}/${record.launchd.label}`) ||
    (record.root != null &&
      record.root.pid === identity.pid &&
      record.root.birth === identity.birth &&
      record.boot === identity.boot)
  );
}
async function revoke(path: string, record: WorkerProcessRecord): Promise<CleanupResult> {
  validate_pending_shape(record);
  if (record.owner == null || !record.host || !record.boot)
    return cleanup_result(false, 'Pending Worker launch ownership is unknown');
  Object.assign(record, {
    state: 'complete',
    launch_revoked: true,
    reason: 'Launch authorization revoked before backend execution',
  });
  await records.write(path, record);
  return cleanup_result(true, record.reason!);
}
export async function inspect_unlocked(
  path: string,
  options: InspectionOptions & { deadline: number; context: InspectionContext; fresh?: boolean },
): Promise<CleanupResult> {
  const { runtime, deadline, context } = options;
  let record = await observe_unlocked(path, options);
  if (!identity_matches(record, options.identity))
    return cleanup_result(false, 'Worker custody does not match its process record');
  if (record.state === 'complete') {
    runtime.active_jobs.delete(path);
    return cleanup_result(true, record.reason ?? 'Recorded processes ended');
  }
  if (record.launchd) {
    if (!runtime.jobs) throw new Error('Worker launchd inspector is unavailable');
    if (
      record.state === 'pending' &&
      !record.launch_revoked &&
      !record.launch_failed &&
      !options.revoke_pending
    )
      return cleanup_result(false, 'Worker job launch is pending');
    const status = await runtime.jobs.status(record.launchd, deadline);
    if (status !== 'absent')
      return cleanup_result(
        false,
        status === 'running' ? 'Worker job is running' : 'Worker job remains loaded',
      );
    await runtime.jobs.sweep(record.launchd, deadline);
    if (record.launchd_socket_directory) await cleanup_transport(record.launchd_socket_directory);
    Object.assign(record, {
      state: 'complete',
      launch_revoked: true,
      reason: 'Worker launchd job is absent',
    });
    await records.write(path, record);
    runtime.active_jobs.delete(path);
    return cleanup_result(true, record.reason!);
  }
  if (record.root == null) {
    if (
      !options.revoke_pending &&
      !record.launch_failed &&
      record.owner != null &&
      !(await context.primitives.is_absent(record.owner, deadline))
    )
      return cleanup_result(false, 'Worker launch is still pending with its live owner');
    return revoke(path, record);
  }
  for (const process of record.processes)
    if (!(await context.primitives.is_absent(process, deadline)))
      return cleanup_result(false, 'Recorded Worker processes remain');
  // Root absence alone cannot certify a late tool. Inspect fresh relationships again.
  record = await observe_unlocked(path, options);
  for (const process of record.processes)
    if (!(await context.primitives.is_absent(process, deadline)))
      return cleanup_result(false, 'Recorded Worker processes remain');
  if (record.unattributed_session_members?.length)
    return cleanup_result(false, 'Unattributed isolated-session processes remain');
  // A launch that ended before the backend started has no tools that a cgroup must account for.
  const before_backend = record.launch_phase === 'pending' || record.launch_phase === 'registered';
  if (context.primitives.requires_containment && !(before_backend && !record.cgroup_joined)) {
    if (!record.cgroup_joined)
      return cleanup_result(
        false,
        record.cgroup_error ?? 'Legacy Worker record lacks complete cgroup custody',
      );
    if (!runtime.cgroups || !record.cgroup)
      return cleanup_result(false, 'Worker cgroup custody inspector is unavailable');
    if (!(await runtime.cgroups.empty(record.cgroup)))
      return cleanup_result(false, 'Worker cgroup processes remain');
  }
  Object.assign(record, { state: 'complete', reason: 'All owned Worker processes ended' });
  await records.write(path, record);
  if (record.cgroup_joined && record.cgroup && runtime.cgroups) {
    // The committed empty receipt already proves process retirement.
    await runtime.cgroups.remove(record.cgroup).catch((error: NodeJS.ErrnoException) => {
      if (typeof error.code !== 'string') throw error;
    });
  }
  return cleanup_result(true, record.reason!);
}
export function inspect_record(path: string, options: InspectionOptions): Promise<CleanupResult> {
  return options.runtime.operation(async () => {
    const deadline = options.deadline ?? options.runtime.clock() + INSPECTION_SECONDS;
    try {
      return await records.locked(
        path,
        deadline,
        async () =>
          inspect_unlocked(path, {
            ...options,
            deadline,
            context: options.context ?? (await options.runtime.context(deadline)),
          }),
        { clock: options.runtime.clock },
      );
    } catch (error) {
      return cleanup_result(
        false,
        `Worker cleanup evidence unavailable: ${failure_message(error)}`,
      );
    }
  });
}
/** The record alone names what this may kill: this machine, this boot and the exact launch. */
async function stoppable_record(
  path: string,
  options: InspectionOptions,
  context: InspectionContext,
): Promise<WorkerProcessRecord | null> {
  const record = await records.read(path);
  validate_pending_shape(record);
  if (context.host.host !== record.host)
    throw new Error('Worker process record belongs to another machine');
  return identity_matches(record, options.identity) ? record : null;
}
/**
 * Asks the system to kill the whole cgroup, then each recorded process, because a tool can have
 * left the cgroup. Only the cgroup answer counts as an accepted kill: a child that nobody recorded
 * can survive the single signals. The kill has no deadline, so a slow machine still sends it.
 * Returns why the kill does not count, or null.
 */
async function send_kill(
  record: WorkerProcessRecord,
  runtime: WorkerSupervisionRuntime,
  context: InspectionContext,
): Promise<Error | null> {
  let refused: Error | null = null;
  if (!record.cgroup || !record.cgroup_joined)
    refused = new Error(
      record.cgroup_error ?? 'Legacy Worker record lacks complete cgroup custody',
    );
  if (record.cgroup)
    try {
      if (!runtime.cgroups) throw new Error('Worker cgroup custody inspector is unavailable');
      await runtime.cgroups.kill(record.cgroup);
    } catch (error) {
      refused = error instanceof Error ? error : new Error(String(error));
    }
  await signal_recorded(record, 9, context, Infinity);
  return refused;
}
/** One process can refuse its signal, for example a tool of root. The others still get theirs. */
async function signal_recorded(
  record: WorkerProcessRecord,
  signum: number,
  context: InspectionContext,
  deadline: number,
): Promise<void> {
  for (const process of record.processes)
    try {
      if (!(await context.primitives.is_absent(process, deadline)))
        await context.primitives.signal(process, signum, deadline);
    } catch (error) {
      console.warn(`Agent process ${process.pid} did not take signal ${signum}:`, error);
    }
}
function note_kill(
  path: string,
  record: WorkerProcessRecord,
  runtime: WorkerSupervisionRuntime,
): CleanupResult {
  runtime.active_jobs.delete(path);
  runtime.stop_requests.delete(path);
  if (record.source_child_id) runtime.killed_children.add(record.source_child_id);
  if (!runtime.unfinished.has(path)) runtime.clean_up_later(path, true);
  return killed_result();
}
export function stop_record(path: string, options: InspectionOptions): Promise<CleanupResult> {
  return options.runtime.operation(async () => {
    const { runtime } = options;
    const deadline = options.deadline ?? runtime.clock() + STOP_SECONDS;
    let exact_record = false;
    /** The cleanup loop repeats this stop, whoever asked for it. */
    const not_stopped = (reason: string): CleanupResult => {
      if (exact_record) {
        runtime.stop_requests.add(path);
        runtime.clean_up_later(path, false);
      }
      return cleanup_result(false, reason);
    };
    try {
      return await records.locked(
        path,
        deadline,
        async () => {
          const context = options.context ?? (await runtime.context(deadline));
          let settings = { ...options, deadline, context, fresh: true };
          let record = await stoppable_record(path, options, context);
          if (record === null)
            return cleanup_result(false, 'Worker custody does not match its process record');
          exact_record = true;
          if (record.killed && record.state !== 'complete') return note_kill(path, record, runtime);
          // The end of a boot, an ended record and a launch before its process need no signal.
          if (context.host.boot !== record.boot || record.launchd || record.state === 'complete')
            record = await observe_unlocked(path, settings);
          if (record.state === 'complete') {
            runtime.active_jobs.delete(path);
            if (record.launchd_socket_directory)
              await cleanup_transport(record.launchd_socket_directory);
            return cleanup_result(true, record.reason ?? 'Recorded processes ended');
          }
          if (record.launchd) {
            if (!runtime.jobs) throw new Error('Worker launchd inspector is unavailable');
            // Serialize revocation with the proxy's bootstrap. No late job can
            // appear after this stop's absence receipt.
            record.launch_revoked = true;
            await records.write(path, record);
            if ((await runtime.jobs.stop(record.launchd, deadline)) === 'accepted') {
              await records.mark_killed(path, record);
              return note_kill(path, record, runtime);
            }
            if (record.launchd_socket_directory)
              await cleanup_transport(record.launchd_socket_directory);
            record.state = 'complete';
            record.reason = 'Worker launchd job is absent';
            await records.write(path, record);
            runtime.active_jobs.delete(path);
            return cleanup_result(true, record.reason);
          }
          if (record.root == null) return revoke(path, record);
          let last_evidence_error: unknown = null;
          /** A failed check never replaces a signal. It leaves the processes the record names. */
          const observed = async (): Promise<WorkerProcessRecord> => {
            try {
              return await observe_unlocked(path, settings);
            } catch (error) {
              last_evidence_error = error;
              return records.read(path);
            }
          };
          const ended = async (until: number): Promise<CleanupResult | null> => {
            while (runtime.clock() < until) {
              try {
                const result = await inspect_unlocked(path, settings);
                if (result.complete) return result;
                last_evidence_error = null;
              } catch (error) {
                last_evidence_error = error;
                // A transient evidence failure is not a cleanup receipt. Keep
                // polling, including escalation after the TERM phase expires.
              }
              await pause(Math.min(50, Math.max(0, until - runtime.clock()) * 1000));
            }
            return null;
          };
          await signal_recorded(await observed(), 15, context, deadline);
          const quiet = await ended(Math.min(deadline, runtime.clock() + TERM_SECONDS));
          if (quiet) return quiet;
          const refused = await send_kill(await observed(), runtime, context);
          if (refused === null) {
            const until = runtime.clock() + KILL_PROOF_SECONDS;
            settings = { ...settings, deadline: until };
            const proof = await ended(until);
            if (proof) return proof;
            // A tool outside the cgroup can have started another process since the first signal.
            record = await records.read(path);
            await signal_recorded(record, 9, context, Infinity);
            await records.mark_killed(path, record);
            return note_kill(path, record, runtime);
          }
          const late = await ended(deadline);
          if (late) return late;
          record = await records.read(path);
          let reason = 'Worker stop deadline expired';
          if (context.primitives.requires_containment) reason += '; ' + refused.message;
          if (record.unattributed_session_members?.length)
            reason += '; unattributed isolated-session processes remain';
          if (last_evidence_error !== null)
            reason += `; last evidence failure: ${failure_message(last_evidence_error)}`;
          Object.assign(record, { state: 'not_proven', reason });
          await records.write(path, record);
          return not_stopped(reason);
        },
        { clock: runtime.clock },
      );
    } catch (error) {
      return not_stopped(`Worker cleanup not proven: ${failure_message(error)}`);
    }
  });
}
async function paths(root: string): Promise<string[]> {
  try {
    return (await readdir(root))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => join(root, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
interface RecordSource {
  readonly executor_incarnation: string;
  readonly child_id: string;
  readonly conversation_id: string;
}
/**
 * Deletes old finished records, each with its lock. `ended` names the agents whose stop or refused
 * start the journal proves. For any other agent, the record is the only proof that it ended, and
 * its Ticket cannot start again without it.
 */
export function delete_finished_records(
  root: string,
  options: {
    runtime: WorkerSupervisionRuntime;
    ended: readonly RecordSource[];
    now_ms: number;
  },
): Promise<number> {
  const { runtime, now_ms } = options;
  const key = (incarnation?: string | null, child?: string | null, conversation?: string | null) =>
    JSON.stringify([incarnation, child, conversation]);
  const ended = new Set(
    options.ended.map((source) =>
      key(source.executor_incarnation, source.child_id, source.conversation_id),
    ),
  );
  return runtime.operation(async () => {
    let deleted = 0;
    for (const path of await paths(root)) {
      try {
        const age_ms = now_ms - (await stat(path)).mtimeMs;
        if (age_ms < FINISHED_RECORD_SECONDS * 1000) continue;
        const record = await records.read(path);
        const { source_incarnation, source_child_id, conversation_id } = record;
        if (
          record.state !== 'complete' ||
          !ended.has(key(source_incarnation, source_child_id, conversation_id))
        )
          continue;
        await records.locked(
          path,
          runtime.clock() + INSPECTION_SECONDS,
          () => records.remove(path),
          { clock: runtime.clock, wait: false },
        );
        runtime.record_tickets.delete(path);
        deleted++;
      } catch (error) {
        console.warn('A finished process record was not deleted', path, error);
      }
    }
    return deleted;
  });
}
export function cleanup_uncertainties(
  root: string,
  options: {
    runtime: WorkerSupervisionRuntime;
    revoke_pending?: boolean;
    ticket_id?: string;
    observed?: (record: WorkerProcessRecord) => void;
    /** A command run has no source incarnation. */
    live?: (source: { executor_incarnation: string | null; child_id: string }) => boolean;
  },
): Promise<readonly CleanupUncertainty[]> {
  return options.runtime.operation(async () => {
    const uncertain: CleanupUncertainty[] = [];
    let context: InspectionContext | undefined, context_error: string | undefined;
    // Bound open files while preserving the order of inspections and live checks.
    const files = await paths(root);
    const batch_size = 16;
    for (let i = 0; i < files.length; i += batch_size) {
      const batch = files.slice(i, i + batch_size);
      const results = await Promise.allSettled(
        batch.map((path) => records.read_for_cleanup(path, options.runtime, options.ticket_id)),
      );
      for (const [index, read] of results.entries()) {
        const path = batch[index]!;
        if (read.status === 'rejected') {
          const error: unknown = read.reason;
          uncertain.push({
            ticket_id:
              error instanceof records.InvalidProcessRecord ? (error.ticket_id ?? null) : null,
            conversation_id: null,
            record_path: path,
            reason: failure_message(error),
          });
          continue;
        }
        const record = read.value;
        if (!record) continue;
        options.observed?.(record);
        if (
          record.source_child_id &&
          options.live?.({
            executor_incarnation: record.source_incarnation ?? null,
            child_id: record.source_child_id,
          })
        )
          continue;
        let result: CleanupResult;
        try {
          validate_pending_shape(record);
          if (record.state === 'complete' || record.killed) continue;
          if (!context && !context_error)
            try {
              context = await options.runtime.context(options.runtime.clock() + INSPECTION_SECONDS);
            } catch (error) {
              context_error = `Worker host evidence unavailable: ${failure_message(error)}`;
            }
          result = context_error
            ? cleanup_result(false, context_error)
            : await inspect_record(path, { ...options, context });
        } catch (error) {
          const reason = `Cannot inspect Worker process record ${path}. ${failure_message(error)}`;
          console.warn(reason);
          result = cleanup_result(false, reason);
        }
        if (!result.complete)
          uncertain.push({
            ticket_id: record.ticket_id,
            conversation_id: record.conversation_id ?? null,
            record_path: path,
            reason: result.reason,
          });
      }
    }
    return uncertain;
  });
}
/** True if a record of this machine names the added account and does not prove that its agent ended. */
export function agent_can_still_run(
  root: string,
  added_account: string,
  runtime: WorkerSupervisionRuntime,
): Promise<boolean> {
  return runtime.operation(async () => {
    for (const path of await paths(root)) {
      // A record that nobody can read names no account.
      const record = await records.read(path).catch(() => null);
      if (record?.added_account !== added_account || record.state === 'complete' || record.killed)
        continue;
      const context = await runtime.context(runtime.clock() + INSPECTION_SECONDS);
      if (context.host.host !== record.host) continue;
      if (!(await inspect_record(path, { runtime, context })).complete) return true;
    }
    return false;
  });
}
/** Finishes one record that this program does not hold. It never stops a launch with a live owner. */
async function reconcile_record(
  path: string,
  record: WorkerProcessRecord,
  runtime: WorkerSupervisionRuntime,
): Promise<CleanupResult> {
  let result: CleanupResult;
  try {
    validate_pending_shape(record);
    if (record.state === 'complete') {
      runtime.unfinished.delete(path);
      return cleanup_result(true, record.reason ?? 'Recorded cleanup complete');
    }
    const deadline = runtime.clock() + STOP_SECONDS;
    const context = await runtime.context(deadline);
    const settings = { runtime, deadline, context };
    if (context.host.host !== record.host)
      return cleanup_result(false, 'Prior Worker custody belongs to another machine');
    const only_look =
      record.killed ||
      (!runtime.stop_requests.has(path) &&
        (record.launchd
          ? runtime.active_jobs.has(path)
          : context.host.boot === record.boot &&
            record.owner != null &&
            !(await context.primitives.is_absent(record.owner, deadline))));
    result = await (only_look ? inspect_record : stop_record)(path, settings);
  } catch (error) {
    result = cleanup_result(
      false,
      `Worker cleanup evidence unavailable: ${failure_message(error)}`,
    );
  }
  if (result.complete) runtime.stop_requests.delete(path);
  if (result.complete && !result.remains) runtime.unfinished.delete(path);
  else runtime.clean_up_later(path, record.killed === true || result.remains === true);
  return record.killed && !result.complete ? killed_result() : result;
}
/** Repeats each open cleanup that is due. True when a record ended or its kill was accepted. */
export function repeat_open_cleanups(runtime: WorkerSupervisionRuntime): Promise<boolean> {
  return runtime.operation(async () => {
    let changed = false;
    for (const [path, { due }] of [...runtime.unfinished]) {
      if (due > runtime.clock()) continue;
      try {
        const record = await records.read(path);
        const result = await reconcile_record(path, record, runtime);
        changed ||= result.complete && (!record.killed || !result.remains);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') runtime.unfinished.delete(path);
        else runtime.clean_up_later(path, false);
      }
    }
    return changed;
  });
}
export function reconcile(
  root: string,
  options: { runtime: WorkerSupervisionRuntime; ticket_id?: string },
): Promise<ReconciliationResult> {
  return options.runtime.operation(async () => {
    const results: ReconciliationRecord[] = [];
    for (const path of await paths(root)) {
      let record: WorkerProcessRecord;
      try {
        record = await records.read(path);
      } catch (error) {
        if (records.is_missing(error)) continue;
        results.push({
          ticket_id: null,
          conversation_id: null,
          record_path: path,
          result: cleanup_result(false, `Worker record is unreadable: ${failure_message(error)}`),
        });
        continue;
      }
      if (options.ticket_id !== undefined && record.ticket_id !== options.ticket_id) continue;
      const result = await reconcile_record(path, record, options.runtime);
      results.push({
        record_path: path,
        ticket_id: record.ticket_id,
        conversation_id: record.conversation_id ?? null,
        result,
      });
    }
    const remaining = results.filter((item) => !item.result.complete).length;
    return {
      ...cleanup_result(
        remaining === 0,
        results.length === 0
          ? 'No recorded Worker launches'
          : remaining
            ? `${remaining} Worker launch records remain unproven`
            : 'All recorded Worker launches reconciled',
      ),
      records: results,
    };
  });
}
