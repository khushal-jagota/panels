import {
  retry_inspection,
  start_blockers,
  type Problem,
} from '../../worker_supervision/start_safety.ts';
import { join } from 'node:path';
import { INSPECTION_SECONDS } from '../../worker_supervision/config.ts';
import { cleanup_uncertainties, failure_message } from '../../worker_supervision/inspection.ts';
import { reference_key } from '../child_reference.ts';
import type { ChildReference, WorkerCleanupUncertainty } from '../wire.generated.ts';
import type { ExecutorPaths } from './configuration.ts';
import type {
  CleanupSnapshotOptions,
  CleanupReconciliationDependencies,
  CleanupSource,
  ExecutorCleanupSnapshot,
} from './cleanup_contracts.ts';
import { read_record } from './runtime/records.ts';

import { LEGACY_CLEANUP_RECEIPT, legacy_targets } from './legacy_worker_cleanup.ts';
import { failure_detail } from './failure_detail.ts';
export { LEGACY_CLEANUP_RECEIPT } from './legacy_worker_cleanup.ts';
export function legacy_notice(
  run: string,
  dependencies: Pick<CleanupReconciliationDependencies, 'runtime' | 'files' | 'inspect_legacy'>,
): Promise<string | null> {
  return dependencies.runtime.operation(async () => {
    const receipt = await read_record(dependencies.files, join(run, LEGACY_CLEANUP_RECEIPT));
    return inspect_receipt(receipt, dependencies, []);
  });
}
async function inspect_receipt(
  receipt: Record<string, unknown> | null,
  dependencies: Pick<CleanupReconciliationDependencies, 'runtime' | 'inspect_legacy'>,
  live: number[],
  scoped = false,
): Promise<string | null> {
  if (receipt === null) return null;
  if (receipt.version !== 1 || receipt.attempted !== true)
    return 'The legacy cleanup receipt is unreadable';
  const targets = legacy_targets(receipt.targets);
  const unresolved: number[] = [];
  const { runtime } = dependencies;
  for (const target of targets) {
    const key = JSON.stringify([target.process_id, target.started]);
    const previous = runtime.legacy_processes.get(key);
    if (previous === 'gone') continue;
    if (scoped && previous === 'unknown') {
      unresolved.push(target.process_id);
      continue;
    }
    try {
      const alive = await retry_inspection(() =>
        dependencies.inspect_legacy(target, runtime.clock() + INSPECTION_SECONDS),
      );
      runtime.legacy_processes.set(key, alive ? 'live' : 'gone');
      if (!alive) continue;
      live.push(target.process_id);
    } catch (error) {
      runtime.legacy_processes.set(key, 'unknown');
      console.warn(
        `Legacy Worker process inspection failed pid=${target.process_id}:`,
        failure_detail(error),
      );
    }
    unresolved.push(target.process_id);
  }
  return unresolved.length
    ? `Check legacy process identities for PID ${unresolved.join(', ')}`
    : null;
}

export function snapshot_cleanup(
  paths: Pick<ExecutorPaths, 'run'>,
  dependencies: CleanupReconciliationDependencies,
  options: CleanupSnapshotOptions = {},
): Promise<ExecutorCleanupSnapshot> {
  return dependencies.runtime.operation(async () => {
    const notices: string[] = [];
    const problems: Problem[] = [];
    const legacy: number[] = [];
    let journal_failure: string | undefined;
    const sources = new Map<string, CleanupSource>();
    let modern: ChildReference[] = [],
      stopped: ChildReference[] = [];
    const found = new Map<string, WorkerCleanupUncertainty>();
    function add(ticket_id: string, conversation_id: string, reason: string): void {
      found.set(JSON.stringify([ticket_id, conversation_id]), {
        ticket_id,
        conversation_id,
        reason,
      });
    }
    try {
      const evidence = await retry_inspection(() =>
        dependencies.read_commands({
          ticket_id: options.ticket_id,
          source: options.source,
        }),
      );
      for (const entry of evidence.sources) sources.set(reference_key(entry.source), entry);
      modern = evidence.modern;
      stopped = evidence.stopped;
      problems.push(...evidence.problems);
    } catch (error) {
      journal_failure = `Worker source evidence is unavailable after three attempts: ${failure_message(error)}`;
    }
    const observed_records = new Set<string>();
    const live = (source: { executor_incarnation: string | null; child_id: string }): boolean =>
      options
        .live_sources?.()
        .some(
          (current) =>
            (source.executor_incarnation ?? current.executor_incarnation) ===
              current.executor_incarnation && current.child_id === source.child_id,
        ) ?? false;
    for (const uncertain of await cleanup_uncertainties(join(paths.run, 'worker-processes'), {
      runtime: dependencies.runtime,
      ticket_id: options.ticket_id,
      revoke_pending: options.revoke_pending,
      live,
      observed(record) {
        const { ticket_id, source_incarnation, source_child_id, conversation_id } = record;
        if (!ticket_id || !source_incarnation || !source_child_id || !conversation_id) return;
        const source = {
          executor_incarnation: source_incarnation,
          child_id: source_child_id,
          conversation_id,
        };
        const key = reference_key(source);
        sources.set(key, { source, ticket_id });
        observed_records.add(key);
      },
    })) {
      if (uncertain.ticket_id && uncertain.conversation_id !== null)
        add(uncertain.ticket_id, uncertain.conversation_id, uncertain.reason);
      else problems.push(uncertain);
    }
    const source_evidence = [...sources.values()];
    let legacy_attempted = false;

    try {
      const receipt = await read_record(
        dependencies.files,
        join(paths.run, LEGACY_CLEANUP_RECEIPT),
      );
      legacy_attempted = receipt?.version === 1 && receipt.attempted === true;
      const notice = await inspect_receipt(
        receipt,
        dependencies,
        legacy,
        options.ticket_id !== undefined,
      );
      if (notice !== null) {
        if (legacy_attempted) notices.push(notice);
        else problems.push({ ticket_id: null, reason: notice });
      }
    } catch {
      const reason = `Cannot read Worker cleanup receipt ${join(paths.run, LEGACY_CLEANUP_RECEIPT)}`;
      problems.push({ ticket_id: null, reason });
      legacy_attempted = false;
    }
    for (const problem of problems)
      if (!problem.ticket_id) {
        notices.push(problem.reason);
        if (!problem.record_path) console.warn(problem.reason);
      }
    const blockers = await start_blockers(
      dependencies.runtime,
      join(paths.run, 'worker-processes'),
      problems,
      legacy,
    );
    if (journal_failure) blockers.push({ ticket_id: null, reason: journal_failure });
    for (const { ticket_id, reason } of blockers) {
      if (ticket_id === null) {
        notices.push(reason);
        console.warn(reason);
        const tickets =
          options.ticket_id === undefined
            ? new Set(source_evidence.map((entry) => entry.ticket_id))
            : [options.ticket_id];
        for (const ticket of tickets) add(ticket, '', reason);
      } else if (ticket_id && (options.ticket_id === undefined || options.ticket_id === ticket_id))
        add(ticket_id, '', reason);
    }
    const modern_keys = new Set(modern.map(reference_key));
    const stopped_keys = new Set(stopped.map(reference_key));
    for (const [key, { source, ticket_id }] of sources) {
      if (
        live(source) ||
        observed_records.has(key) ||
        stopped_keys.has(key) ||
        (legacy_attempted && !modern_keys.has(key))
      )
        continue;
      add(
        ticket_id,
        source.conversation_id,
        'There is no record that an old Worker stopped. If its process still runs there, stop it.',
      );
    }
    return {
      uncertainties: [...found.values()].sort((left, right) =>
        left.ticket_id < right.ticket_id
          ? -1
          : left.ticket_id > right.ticket_id
            ? 1
            : left.conversation_id < right.conversation_id
              ? -1
              : left.conversation_id > right.conversation_id
                ? 1
                : 0,
      ),
      sources: source_evidence,
      stopped,
      notice: notices.length ? [...new Set(notices)].join(' ') : null,
    };
  });
}
