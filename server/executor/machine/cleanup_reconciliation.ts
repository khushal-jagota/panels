import { join } from 'node:path';
import { is_record } from '../../core/records.ts';
import { INSPECTION_SECONDS } from '../../worker_supervision/config.ts';
import { cleanup_uncertainties, failure_message } from '../../worker_supervision/inspection.ts';
import { same_reference } from '../child_reference.ts';
import { decode_json } from '../protocol.ts';
import type { ChildReference, WorkerCleanupUncertainty } from '../wire.generated.ts';
import type { ExecutorPaths } from './configuration.ts';
import type {
  CleanupSnapshotOptions,
  CleanupReconciliationDependencies,
  CleanupSource,
  ExecutorCleanupSnapshot,
  ReadCleanupCommands,
} from './cleanup_contracts.ts';
import { read_record } from './runtime/records.ts';
import { read_canonical_body } from './mailbox/poll.ts';
import type { AsyncCommandJournal } from './storage/journal_contracts.ts';

import { LEGACY_CLEANUP_RECEIPT, legacy_targets } from './legacy_worker_cleanup.ts';
import { failure_detail } from './failure_detail.ts';
export { LEGACY_CLEANUP_RECEIPT } from './legacy_worker_cleanup.ts';
/** Borrow the journal cursor. Preserve stored field presence before wire defaults. */
export function read_cleanup_commands(
  journal: Pick<AsyncCommandJournal, 'cleanup_evidence'>,
): ReadCleanupCommands {
  return async function* (query) {
    const cursor = await journal.cleanup_evidence(query);
    try {
      for await (const row of cursor) {
        try {
          const command_json = await read_canonical_body(row.command);
          const result_json = row.result === null ? null : await read_canonical_body(row.result);
          yield { command_json, result_json };
        } finally {
          await Promise.all([row.command.close(), row.result?.close()]);
        }
      }
    } finally {
      await cursor.close();
    }
  };
}

function assign_source(sources: CleanupSource[], entry: CleanupSource): void {
  const index = sources.findIndex((existing) => same_reference(existing.source, entry.source));
  if (index === -1) sources.push(entry);
  else sources[index] = entry;
}
export async function command_evidence(
  read_commands: ReadCleanupCommands,
  options: CleanupSnapshotOptions = {},
) {
  const sources: CleanupSource[] = [];
  const modern: ChildReference[] = [];
  const stopped: ChildReference[] = [];
  const { ticket_id, source } = options;
  for await (const row of read_commands({ ticket_id, source })) {
    const command = decode_json(row.command_json, 'MailboxCommand').child_command;
    if (!command) continue;
    if (command.arguments.kind === 'start') {
      const ticket = new Map(
        command.arguments.resolved_start.role_materials?.identity_environment_variables ?? [],
      ).get('PLAN_TICKET_ID');
      if (!ticket || (ticket_id !== undefined && ticket !== ticket_id)) continue;
      assign_source(sources, { source: command.child, ticket_id: ticket });
      // Wire defaults can add a protocol to a start that predates supervision.
      const raw: unknown = JSON.parse(
        typeof row.command_json === 'string'
          ? row.command_json
          : new TextDecoder('utf-8', { fatal: true }).decode(row.command_json),
      );
      const child = is_record(raw) && raw.child_command;
      if (
        is_record(child) &&
        is_record(child.arguments) &&
        child.arguments.supervision_protocol === 24
      )
        modern.push(command.child);
    }
    if (row.result_json === null) continue;
    const outcome = decode_json(row.result_json, 'CommandResult').child_outcome;
    if (
      (command.operation === 'stop' && outcome?.disposition === 'succeeded') ||
      (command.operation === 'start' && outcome?.disposition === 'refused')
    )
      stopped.push(command.child);
  }
  return { sources, modern, stopped };
}
export function legacy_notice(
  run: string,
  dependencies: CleanupReconciliationDependencies,
): Promise<string | null> {
  return dependencies.runtime.operation(async () => {
    const receipt = await read_record(dependencies.files, join(run, LEGACY_CLEANUP_RECEIPT));
    if (receipt === null) return null;
    if (receipt.version !== 1 || receipt.attempted !== true)
      return 'The legacy cleanup receipt is unreadable';
    const targets = legacy_targets(receipt.targets);
    const deadline = dependencies.runtime.clock() + INSPECTION_SECONDS;
    const unresolved: number[] = [];
    for (const target of targets) {
      try {
        if (await dependencies.inspect_legacy(target, deadline)) unresolved.push(target.process_id);
      } catch (error) {
        console.warn(
          `Legacy Worker process inspection failed pid=${target.process_id}:`,
          failure_detail(error),
        );
        unresolved.push(target.process_id);
      }
    }
    return unresolved.length
      ? `Unassigned legacy Worker processes need cleanup: PID ${unresolved.join(', ')}`
      : null;
  });
}

export function snapshot_cleanup(
  paths: Pick<ExecutorPaths, 'run'>,
  dependencies: CleanupReconciliationDependencies,
  options: CleanupSnapshotOptions = {},
): Promise<ExecutorCleanupSnapshot> {
  return dependencies.runtime.operation(async () => {
    const notices: string[] = [];
    let source_evidence: CleanupSource[] = [],
      modern: ChildReference[] = [],
      stopped: ChildReference[] = [];
    try {
      ({
        sources: source_evidence,
        modern,
        stopped,
      } = await command_evidence(dependencies.read_commands, options));
    } catch (error) {
      notices.push(`Worker source evidence is unavailable: ${failure_message(error)}`);
    }
    const observed_records: ChildReference[] = [];
    const live = (source: { executor_incarnation: string | null; child_id: string }): boolean =>
      options
        .live_sources?.()
        .some(
          (current) =>
            (source.executor_incarnation ?? current.executor_incarnation) ===
              current.executor_incarnation && current.child_id === source.child_id,
        ) ?? false;
    const found = new Map<string, WorkerCleanupUncertainty>();
    function add(ticket_id: string, conversation_id: string, reason: string): void {
      found.set(JSON.stringify([ticket_id, conversation_id]), {
        ticket_id,
        conversation_id,
        reason,
      });
    }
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
        assign_source(source_evidence, { source, ticket_id });
        observed_records.push(source);
      },
    })) {
      if (uncertain.ticket_id !== null && uncertain.conversation_id !== null)
        add(uncertain.ticket_id, uncertain.conversation_id, uncertain.reason);
      else if (uncertain.ticket_id !== null) {
        const candidates = source_evidence.filter(
          (entry) => entry.ticket_id === uncertain.ticket_id,
        );
        for (const candidate of candidates)
          add(uncertain.ticket_id, candidate.source.conversation_id, uncertain.reason);
        if (!candidates.length) {
          add(uncertain.ticket_id, '', uncertain.reason);
          notices.push(uncertain.reason);
        }
      } else notices.push(uncertain.reason);
    }
    let legacy_attempted = false;

    try {
      const receipt = await read_record(
        dependencies.files,
        join(paths.run, LEGACY_CLEANUP_RECEIPT),
      );
      legacy_attempted = receipt?.version === 1 && receipt.attempted === true;
      const notice =
        options.ticket_id === undefined ? await legacy_notice(paths.run, dependencies) : null;
      if (notice !== null) notices.push(notice);
    } catch (error) {
      notices.push(failure_message(error));
      modern = source_evidence.map((entry) => entry.source);
    }
    if (options.ticket_id !== undefined && notices.length)
      add(options.ticket_id, '', notices.join(' '));
    for (const { source, ticket_id } of source_evidence) {
      if (
        live(source) ||
        observed_records.some((current) => same_reference(current, source)) ||
        stopped.some((current) => same_reference(current, source)) ||
        (legacy_attempted && !modern.some((current) => same_reference(current, source)))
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
