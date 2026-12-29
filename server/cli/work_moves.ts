import { CLI_COMMAND } from './command_name.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { is_record } from '../core/records.ts';
import type {
  WorkMoveOperation,
  WorkMoveOwner,
  WorkMoveOperationsResponse,
} from '../work_moves/contracts.ts';
import type { CommandResult, Invocation } from './contracts.ts';
import { CliFailure } from './errors.ts';
import { send, emit, fail_validation } from './http.ts';

const path = '/api/work-moves/operations';

async function start(inv: Invocation, owner?: WorkMoveOwner): Promise<string> {
  const machine_id = inv.values.machine_id;
  try {
    const operation: WorkMoveOperation = await send(inv, 'POST', path, {
      json_body: owner ? { machine_id, owner } : { machine_id },
    });
    return operation.operation_id;
  } catch (error) {
    // The server identifies a conflicting move only for a matching destination.
    const detail = error instanceof CliFailure ? error.refusal?.detail : undefined;
    if (is_record(detail) && typeof detail.operation_id === 'string') return detail.operation_id;
    throw error;
  }
}

async function read(inv: Invocation, operation_id: string): Promise<WorkMoveOperation> {
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      const feed: WorkMoveOperationsResponse = await send(inv, 'GET', path, {
        params: { operation_id },
      });
      const operation = feed.operations[0];
      if (!operation)
        return fail_validation(inv, 'This move does not exist or is no longer visible.');
      return operation;
    } catch (error) {
      if (
        !(error instanceof CliFailure) ||
        Date.now() >= deadline ||
        (error.result.exit_code !== 2 &&
          !['server_stopping', 'gateway_offline'].includes(error.refusal?.code ?? '') &&
          !/^HTTP 50[234]$/.test(error.refusal?.message ?? ''))
      )
        throw error;
      await delay(1000);
    }
  }
}

export async function follow_move(inv: Invocation): Promise<CommandResult> {
  const v = inv.values;
  const as_json = v.as_json;
  let owner: WorkMoveOwner | undefined;
  let operation_id: string = v.operation_id;
  if (inv.command.path[1] === 'move-work') {
    if (
      [v.ticket_id != null, v.manager_id != null, v.chief, v.everything].filter(Boolean).length !==
      1
    )
      return fail_validation(
        inv,
        'Choose exactly one of --ticket, --manager, --chief or --everything',
      );
    owner = v.everything
      ? undefined
      : v.chief
        ? { kind: 'chief' }
        : v.ticket_id != null
          ? { kind: 'ticket', id: v.ticket_id }
          : { kind: 'manager', id: v.manager_id };
    operation_id = await start(inv, owner);
    const target =
      owner === undefined
        ? 'all eligible work'
        : owner.kind === 'chief'
          ? CHIEF_LABEL
          : owner.kind + ' ' + owner.id;
    await inv.write_stderr?.(
      `Moving ${target} to ${v.machine_id}. To check later, run ${CLI_COMMAND} machine follow-move ${operation_id}\n`,
    );
  }
  let previous = '';
  for (;;) {
    const operation = await read(inv, operation_id);
    const items = owner
      ? operation.items.filter(
          (item) =>
            item.owner.kind === owner.kind &&
            (owner.kind === 'chief' || (item.owner.kind !== 'chief' && item.owner.id === owner.id)),
        )
      : operation.items;
    if (owner && !items.length) return fail_validation(inv, 'This work is no longer visible.');
    if (items.every((item) => item.result !== null)) {
      const results = items.map((item) => item.result!);
      const data =
        !owner && (operation.everything || results.length > 1) ? { results } : results[0];
      const output = emit(
        data,
        as_json,
        results
          .map(
            (result) =>
              `${result.title}: ${result.error ? `${result.moved ? 'Moved, but ' : ''}${result.error}` : result.moved ? 'Moved' : 'Already on this machine'}${result.note ? `. ${result.note}` : ''}`,
          )
          .join('\n'),
      );
      return results.some((result) => result.error !== null) ? { ...output, exit_code: 1 } : output;
    }

    const pending = items.filter((item) => !item.result);
    const current = pending.find((item) => item.phase !== 'queued') ?? pending[0]!;
    const count =
      items.length > 1 ? `${items.length - pending.length} of ${items.length} finished. ` : '';
    const progress = count + current.title + ' — ' + current.phase;
    if (!as_json && progress !== previous) await inv.write_stderr?.(progress + '\n');
    previous = progress;
    await delay(1000);
  }
}
