import { choose_ticket_instructions } from '../starting_files/homes.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import { keep_waiting_messages } from '../message_delivery/data/messages.ts';
import {
  FIRST_MESSAGE_PREFIX,
  needs_a_first_prompt,
  stopped_before_its_first_prompt,
  take_waiting_messages,
  unfinished_messages,
} from '../message_delivery/data/moved_messages.ts';
import {
  supervisor_agent_key,
  supervisor_id,
  supervisor_with_id,
} from '../managers/supervisors.ts';
import { name_list } from '../files/logic/name_list.ts';
import { requireAbove } from '../core/authority/service.ts';
import { HttpError } from '../core/http/errors.ts';
import { workTarget } from '../core/authority/logic.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
  hold_agents_that_stop,
} from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
/** One explicit rule for an individual move and every member of a bulk move. */
import { setTimeout as pause } from 'node:timers/promises';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { awake } from '../cloud/bound.ts';
import { is_unborn_cloud_computer } from '../cloud/data.ts';
import { PromptDeliveryQueued, PromptDeliveryRefused } from '../conversation/contracts.ts';
import { leave_removed_machine, pushed_branches } from './removed_machine.ts';
import { text_message_content, type MessageContent } from '../conversation/message_content.ts';
import { quote_messages } from '../conversation/deploy_interruptions/logic/quote.ts';
import { is_command_stage } from '../runtime/command_step_start.ts';
import { account_refusal_for_move } from '../agent_accounts/index.ts';
import { require_usable_model } from '../conversation/backend_state.ts';
import { machine_is_removed, read_machine, read_present_machine } from '../machines/data.ts';
import { machine_can_run, machine_driver_kinds } from '../executor/machine_drivers.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import {
  can_execute_machine,
  machine_is_present,
  machine_unavailable_reason,
} from '../tickets/locale_configuration.ts';
import * as conversations from '../runtime/conversation_start.ts';
import { read_ticket, awaited_ticket_files } from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { command_run_is_live } from '../command_runs/home.ts';
import { read_manager } from '../managers/data.ts';
import type { HomeMove } from './home_moves.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import type {
  WorkMoveOwner,
  WorkMoveRequest,
  WorkMoveResult,
  WorkMovePhase,
  WorkMoveSource,
} from './contracts.ts';
import { move_account, read_work, write_work_destination } from './data.ts';
import { restart_review } from './reviews.ts';

export interface WorkMoveServices {
  database: Database;
  system: ConversationSystem;
  registry: Pick<
    HomeExecutorRegistry,
    'work_move_source' | 'work_move_files_sent' | 'begin_home_move'
  >;
  now: () => number;
  principal: Principal;
  /** "This machine is gone" already recorded the new machine, so each work starts new there. */
  left_removed_machine?: boolean;
}
function join_words(...words: (string | undefined)[]): string | undefined {
  return words.filter(Boolean).join(' ') || undefined;
}
/** Where the checkout starts when the old machine gave no commit. */
function home_start_words({ home_start, checkout_note }: WorkMoveSource): string | undefined {
  if (home_start === undefined) return undefined;
  const { branch, revision } = home_start;
  const words =
    revision === null
      ? `The checkout starts from ${branch}.`
      : `The checkout starts from branch ${branch} at commit ${revision}, which the home recorded at an earlier move.`;
  if (checkout_note !== undefined) return words;
  return revision === null
    ? `The old machine had no checkout of this Ticket and knows no branch of it. ${words}`
    : `The old machine has no newer work of this Ticket. ${words}`;
}
/** What the person and the new Worker must know about a move that worked. */
function move_note(source: WorkMoveSource, machine: string): string | undefined {
  const refused = source.files_refused ?? [];
  const unsent = source.files_unsent ?? [];
  const parts: string[] = [];
  if (source.checkout_note !== undefined) parts.push(source.checkout_note);
  if (refused.length)
    parts.push(
      `Not sent to the home, so only in the Ticket folder on ${machine}: ${name_list(refused, source.files_refused_count)}. ` +
        'If the work needs one, add a smaller copy, or a copy with a simple name, to the Ticket.',
    );
  if (unsent.length)
    parts.push(
      `Only at the home, because it cannot send them to another machine: ${name_list(unsent)}. ` +
        'If the work needs one, let the home read it, or add an ordinary copy to the Ticket.',
    );
  return parts.length ? parts.join(' ') : undefined;
}
/** The record holds the full reason, such as the file of a home that did not arrive. */
/** A stopped command ends within its machine's own stop budget. */
const COMMAND_STOP_LIMIT_MS = 30_000;
/**
 * A command stops before the Git proof reads its checkout, as the Worker does. The step queues
 * again first, so the mover stops the run that lost its attempt. No step starts while the move
 * holds the Ticket. After a move that failed, a second move or a restart lets it start.
 */
async function stop_command_run(
  database: Database,
  ticket_id: string,
  machine_id: string,
  now: () => number,
): Promise<void> {
  const is_live = () => database.read((sql) => command_run_is_live(sql, ticket_id, machine_id));
  if (!is_live()) return;
  database.write((tx) =>
    apply(tx, 'worker_restarted', ticket_id, { killed_conversation_id: null, now: now() }),
  );
  const limit = AbortSignal.timeout(COMMAND_STOP_LIMIT_MS);
  while (is_live()) {
    if (limit.aborted)
      throw new PlannerError('retry_later', 'The command did not stop, so the work stays here.');
    await pause(100);
  }
}
/** The new agent starts from the record, and from what the old one had not finished. */
function first_message(database: Database, owner: WorkMoveOwner) {
  const record = database.read((sql) => read_work(sql, owner).record);
  const words =
    'Your work moved to this machine. This is a fresh conversation. ' +
    'Recover your context from the following canonical record and read your Regular Staff skill layers. ' +
    (owner.kind === 'ticket'
      ? 'Read your full Ticket record and workflow, including settled stage text, the pending proposal, recap and relevant history. Preserve every approval gate and backlog pause. This message only restores context. Wait for the next authorized Worker step before substantive work. '
      : owner.kind === 'manager'
        ? 'Read your Manager page, recap and current child Tickets through Regular Staff before you act. Continue only work that the record authorizes. '
        : 'Read your current page for The Boss, recap and Manager and Ticket records through Regular Staff before you act. Continue only work that the record authorizes. ') +
    '\n\nCanonical record:\n' +
    JSON.stringify(record);
  const files = conversations.conversation_message_files(database);
  const unfinished = database.read((sql) =>
    unfinished_messages(
      sql,
      owner.kind === 'ticket' ? owner : supervisor_with_id(supervisor_id(owner)),
    ),
  );
  return {
    async content(into: string): Promise<MessageContent> {
      for (const { conversation_id, content } of unfinished)
        await files.copy(
          conversation_id,
          into,
          content.flatMap((piece) => ('stored_file_id' in piece ? [piece.stored_file_id] : [])),
        );
      return [
        ...text_message_content(words),
        ...quote_messages(unfinished, {
          before:
            'The old agent worked on this when the move stopped it. A part can be done already. Check that before you act on it.',
          after: 'End of the messages that the old agent had not finished.',
        }),
      ];
    },
    options: {
      sender_label: 'machine move',
      sender_message_id: `${FIRST_MESSAGE_PREFIX}${conversations.new_conversation_id()}`,
      mode: 'queue' as const,
      quoted_messages: unfinished.map(({ conversation_id, message_id }) => ({
        conversation_id,
        message_id,
      })),
    },
  };
}
export async function move_work(
  services: WorkMoveServices,
  request: WorkMoveRequest,
  progress: (
    phase: WorkMovePhase,
    conversation_id?: string,
    delivery_pending?: boolean,
    note?: string,
  ) => void = () => {},
): Promise<WorkMoveResult & { failure_code?: string }> {
  const { database, system, registry, now } = services;
  const { owner, machine_id } = request;
  let title = owner.kind === 'chief' ? CHIEF_LABEL : owner.id;
  let moved = false;
  let note: string | undefined;
  let source_gives_no_answer = false;
  let left_removed_machine = services.left_removed_machine === true;
  const read_movable_work = () =>
    database.read((sql) => {
      requireAbove(sql, services.principal, workTarget(owner));
      const work = read_work(sql, owner);
      title = work.title;
      if (owner.kind === 'manager' && read_manager(sql, owner.id).item.archived_at !== null)
        throw new PlannerError('validation', 'Restore this archived Manager before a move.');
      read_present_machine(sql, machine_id);
      if (work.machine_id === machine_id) return work;
      // A removed machine gives no answer and no proof. The person said that it is gone.
      // A cloud computer that never started has nothing to prove.
      source_gives_no_answer =
        machine_is_removed(sql, work.machine_id) || is_unborn_cloud_computer(sql, work.machine_id);
      const machines = source_gives_no_answer ? [machine_id] : [machine_id, work.machine_id];
      for (const selected of machines)
        if (!can_execute_machine(selected, sql) || !machine_is_present(sql, Date.now(), selected))
          throw new PlannerError('validation', machine_unavailable_reason(selected, sql));
      for (const selected of machines)
        if (read_presence(sql, selected)?.identity?.supports_work_moves !== true)
          throw new PlannerError(
            'validation',
            'Update source and destination machine code before a move.',
          );
      if (
        owner.kind === 'ticket' &&
        read_presence(sql, machine_id)?.lease?.brings_ticket_files !== true
      )
        throw new PlannerError(
          'validation',
          "Update the destination machine code before a move. It cannot bring the Ticket's files.",
        );
      if (owner.kind !== 'ticket')
        for (const selected of machines)
          if (read_presence(sql, selected)?.lease?.brings_homes !== true)
            throw new PlannerError(
              'validation',
              `Update the machine code on ${read_machine(sql, selected).name} before a move. It cannot move the home of an agent.`,
            );
      if (!machine_can_run(machine_driver_kinds(sql, machine_id), work.backend))
        throw new PlannerError('validation', 'The selected machine cannot run this backend.');
      const { backend, model } = work;
      const account_id = move_account(work);
      const refusal = account_refusal_for_move(sql, { program: backend, account_id, machine_id });
      if (refusal !== null) throw new PlannerError('validation', refusal);
      if (model !== null) require_usable_model(sql, backend, model, machine_id, account_id);
      return work;
    });
  let home_move: HomeMove | undefined;
  let release_agent = () => {};
  let release_review = () => {};
  const stop_reviews = (): readonly string[] => {
    if (owner.kind !== 'ticket') return [];
    const stopped = restart_review(database, owner.id);
    release_review = stopped.release;
    return stopped.conversation_ids;
  };
  let stays_on: string | undefined;
  let stopped_conversation: string | null = null;
  const recipient = owner.kind === 'ticket' ? owner : supervisor_with_id(supervisor_id(owner));
  try {
    const machines = database.read((sql) => {
      const source = read_work(sql, owner).machine_id;
      return is_unborn_cloud_computer(sql, source) ? [machine_id] : [machine_id, source];
    });
    await Promise.all(machines.map((id) => awake(database, id)));
    // Before the stop, and before messages wait: a refusal here leaves the Worker as it was. The
    // source check after the stop waits again, for the files that the Worker wrote last.
    const source = read_movable_work();
    if (source_gives_no_answer) {
      // Nothing there can answer, and a home that waits at the server needs no collection.
    } else if (owner.kind === 'ticket' && source.machine_id !== machine_id)
      await registry.work_move_files_sent(source.machine_id, owner.id);
    else if (owner.kind !== 'ticket' && source.machine_id !== machine_id) {
      home_move = registry.begin_home_move(owner);
      await home_move.prepare(source.machine_id, machine_id);
    }
    return await conversations.run_recipient_lifecycle(
      owner.kind === 'ticket' ? `ticket:${owner.id}` : `agent:${supervisor_agent_key(owner)}`,
      async () => {
        const previous = read_movable_work();
        if (previous.machine_id !== machine_id && source_gives_no_answer) {
          progress('recording');
          const branches = await pushed_branches(database, [owner]);
          for (const id of stop_reviews())
            await system.leave_removed_machine(id, { for_good: true });
          database.write((tx) => {
            requireAbove(tx, services.principal, workTarget(owner));
            const source = read_work(tx, owner).machine_id;
            if (!machine_is_removed(tx, source) && !is_unborn_cloud_computer(tx, source))
              throw new PlannerError(
                'validation',
                'The cloud computer started a moment ago. Try the move again.',
              );
            leave_removed_machine(tx, owner, machine_id, branches, now());
          });
          left_removed_machine = true;
          if (previous.conversation_id !== null)
            await system.leave_removed_machine(previous.conversation_id, { for_good: true });
        } else if (previous.machine_id !== machine_id) {
          const from_conversation = previous.conversation_id;
          const keep_messages = (tx: TransactionSql) => {
            if (from_conversation !== null) keep_waiting_messages(tx, from_conversation, recipient);
          };
          const runs_a_command =
            owner.kind === 'ticket' &&
            database.read((sql) => is_command_stage(read_ticket(sql, owner.id)));
          const generation = database.write((tx) => {
            const next = begin_recipient_lifecycle(tx, recipient);
            keep_messages(tx);
            return next;
          });
          release_admission_leases();
          // The link remains current until both exact process cleanup and the Git proof succeed.
          progress('stopping');
          if (from_conversation !== null) {
            stopped_conversation = from_conversation;
            await system.kill(from_conversation, {
              reason: 'work_moved',
              principal: services.principal,
            });
          }
          if (owner.kind === 'ticket') {
            for (const id of stop_reviews())
              await system.kill(id, { reason: 'work_moved', principal: services.principal });
            await stop_command_run(database, owner.id, previous.machine_id, now);
          }
          // The stop is proven, so the stored block ends here. A move that fails later, or a server
          // that stops, leaves the agent on its machine, ready for a message. A command stage keeps
          // the block: without it, the stopped command starts again there by itself.
          if (!runs_a_command) {
            release_agent = hold_agents_that_stop([{ ...recipient, conversation_id: null }]);
            database.write((tx) => {
              keep_messages(tx);
              finish_recipient_lifecycle(tx, recipient, generation);
            });
            stays_on = database.read((sql) => read_machine(sql, previous.machine_id).name);
          }
          progress('verifying');
          const source = await registry.work_move_source(previous.machine_id, owner);
          if (owner.kind !== 'ticket' && home_move === undefined)
            throw new PlannerError('validation', 'The work changed. Retry the move.');
          const finished = await home_move?.finish(previous.machine_id, machine_id);
          const from = database.read((sql) => read_machine(sql, previous.machine_id).name);
          const start = home_start_words(source);
          note = finished?.note ?? move_note(source, from);
          // A person hears of a start that nobody could check.
          if (source.checkout_note !== undefined) note = join_words(note, start);
          // The arrival names what the home cannot send.
          const for_worker = move_note({ ...source, files_unsent: [] }, from);
          // For the Worker only. A Ticket that no machine started yet is an ordinary case.
          const worker_note = join_words(for_worker, start);
          progress('recording', undefined, undefined, note);
          database.write((tx) => {
            requireAbove(tx, services.principal, workTarget(owner));
            if (from_conversation !== null) take_waiting_messages(tx, from_conversation, recipient);
            write_work_destination(
              tx,
              owner,
              previous,
              machine_id,
              source,
              now(),
              worker_note,
              finished?.home,
            );
            if (runs_a_command) finish_recipient_lifecycle(tx, recipient, generation);
          });
          stays_on = undefined;
          release_agent();
        } else if (
          !left_removed_machine &&
          // Messages of an earlier move still wait for the first message of their new agent.
          !database.read((sql) => needs_a_first_prompt(sql, recipient)) &&
          // An earlier move recorded this machine, but the files did not arrive. Start again.
          (owner.kind === 'ticket'
            ? database.read((sql) => awaited_ticket_files(sql, owner.id)) === null
            : previous.home_move_id === null)
        )
          return { owner, title, machine_id, moved: false, error: null };
        moved = true;
        progress('recovering');
        const first = first_message(database, owner);
        if (owner.kind === 'ticket') {
          const ticket = database.read((sql) => read_ticket(sql, owner.id));
          if (ticket.conversation_id === null) choose_ticket_instructions(database, ticket, now());
          const conversation_id =
            ticket.conversation_id ??
            (
              await conversations.start_ticket_conversation(
                system,
                database,
                ticket,
                conversations.worker_resolve(database, ticket),
                { conversation_id: conversations.new_conversation_id(), now: now() },
              )
            ).conversation_id;
          progress('recovering', conversation_id);
          const fate = await system.send(
            conversation_id,
            await first.content(conversation_id),
            first.options,
          );
          if (fate instanceof PromptDeliveryQueued) progress('queued', conversation_id, true);
          if (fate instanceof PromptDeliveryRefused)
            throw new PlannerError(
              'validation',
              `The work moved, but its new conversation refused the recovery prompt: ${conversations.refusal_words(database, conversation_id, fate)}`,
            );
        } else {
          const values =
            owner.kind === 'chief'
              ? conversations.agent_resolve(database)
              : conversations.manager_resolve(
                  database,
                  database.read((sql) => read_manager(sql, owner.id).item),
                );
          const created_conversation_id = conversations.new_conversation_id();
          progress('recovering', created_conversation_id);
          const delivered = await conversations.send_to_agent_conversation(
            system,
            database,
            supervisor_agent_key(owner),
            first.content,
            values,
            {
              conversation_id: null,
              created_conversation_id,
              ...first.options,
              required_manager_id: owner.kind === 'manager' ? owner.id : null,
              retain_created_conversation: true,
            },
          );
          if (delivered.fate instanceof PromptDeliveryQueued && delivered.conversation_id !== null)
            progress('queued', delivered.conversation_id, true);
          if (delivered.fate instanceof PromptDeliveryRefused)
            throw new PlannerError(
              'validation',
              `The work moved, but its new conversation refused the recovery prompt: ${conversations.refusal_words(database, created_conversation_id, delivered.fate)}`,
            );
        }
        return {
          owner,
          title,
          machine_id,
          moved: true,
          error: null,
          ...(note === undefined ? {} : { note }),
        };
      },
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'The move failed.';
    return {
      failure_code:
        error instanceof PlannerError
          ? error.code
          : error instanceof HttpError
            ? 'HTTP ' + error.statusCode
            : error instanceof TypeError
              ? 'TypeError'
              : 'Error',
      owner,
      title,
      machine_id,
      moved,
      error:
        stays_on === undefined
          ? reason
          : `${reason.replace(/[^.!?]$/, '$&.')} The agent stopped and stays on ${stays_on}. Send it a message to start it again.`,
      // The files stayed behind, also when the new Worker did not start.
      ...(moved && note !== undefined ? { note } : {}),
    };
  } finally {
    release_agent();
    release_review();
    if (stopped_conversation !== null) {
      const conversation_id: string = stopped_conversation;
      system.end_move(conversation_id, { moved });
      // The stop dropped the first message of an earlier move, and messages of that move wait for it.
      if (
        stays_on !== undefined &&
        database.read((sql) => stopped_before_its_first_prompt(sql, conversation_id))
      )
        await Promise.resolve(first_message(database, owner))
          .then(async ({ content, options }) =>
            system.send(conversation_id, await content(conversation_id), options),
          )
          .catch((error: unknown) => console.error('A stopped agent did not start again', error));
    }
    await home_move
      ?.end()
      .catch((error: unknown) => console.warn('Cannot remove the copy of a moved home', error));
  }
}
