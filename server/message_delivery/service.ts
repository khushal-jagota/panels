import { has_user_rights } from '../core/authority/user_rights.ts';
import { account_switch_refusal } from '../agent_accounts/index.ts';
import { account_choice } from '../agent_accounts/choice.ts';
import { SUBAGENT_KEY_PREFIX } from '../agent_identity/subagents.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import { discover_model } from '../conversation/backend_state.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { admitMessage } from '../core/authority/intake.ts';
import { isAbove } from '../core/authority/service.ts';
import { workTarget, sameAuthor } from '../core/authority/logic.ts';
import { require_recipient_available } from './data/lifecycles.ts';
import { own_recipient_delivery } from './lifetime.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type {
  ConversationMessageContent,
  ConversationSystem,
  NativeMessageOperation,
  PromptDeliveryMode,
} from '../conversation/contracts.ts';
import {
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import {
  names_a_choice,
  whole_pick,
  type NamedChoice,
  type RunChoice,
} from '../conversation/logic/run_choice.ts';
import { read_next_run_choice } from '../conversation/record/data/run_choice.ts';
import {
  read_ticket,
  refuse_message_the_ticket_would_drop,
  ticket_run_choice,
} from '../tickets/data/index.ts';
import { needs_new_cloud_computer, replace_cloud_computer } from '../work_moves/removed_machine.ts';
import { read_manager, update_manager_launch_configuration } from '../managers/data.ts';
import { manager_lifecycle_lock } from '../managers/service.ts';
import { validate_launch_configuration } from '../managers/launch_settings.ts';
import { CHIEF_AGENT_KEY, CHIEF_ID } from '../managers/supervisors.ts';
import { MessageRecordedToOwner } from './contracts.ts';
import type { MessageAdmission, MessageDeliveryResult } from './contracts.ts';
export function sender_label(ctx: RequestContext, detail?: ReadSql): string {
  const sender = ctx.principal;
  if (sender.kind === 'owner') return 'owner';
  if (sender.kind === 'chief') return CHIEF_LABEL;
  if (sender.kind === 'unidentified') return 'External sender';
  if (sender.kind === 'ticket') {
    if (!detail) return `Worker ${sender.id}`;
    const ticket = read_ticket(detail, sender.id);
    const under =
      ticket.manager_id === CHIEF_ID
        ? CHIEF_LABEL
        : `Manager "${ticket.manager_title}" (manager ${ticket.manager_id})`;
    return `Worker on "${ticket.title}" (ticket ${sender.id}), under ${under}`;
  }
  if (!detail) return `Manager ${sender.id}`;
  return `Manager "${read_manager(detail, sender.id).item.title}" (manager ${sender.id})`;
}
function sender_conversation_id(database: Database, sender: Principal): string | null {
  if (sender.kind === 'ticket')
    return database.read((sql) => read_ticket(sql, sender.id).conversation_id);
  if (sender.kind === 'chief')
    return conversation_start.read_agent_conversation(database, CHIEF_AGENT_KEY);
  if (sender.kind === 'manager') {
    const item = database.read((sql) => read_manager(sql, sender.id).item);
    return conversation_start.read_agent_conversation(database, item.manager_agent_key);
  }
  return null;
}
/**
 * The message was already delivered or refused, so a record that fails does not fail the send.
 */
async function record_in_sender_conversation(
  conversations: ConversationSystem,
  database: Database,
  caller: Principal,
  sender: Principal | null,
  recipient: Principal,
  label: string,
  content: ConversationMessageContent,
  options: SendMessageOptions,
  delivery_failure: string | null,
): Promise<void> {
  if (sender === null || sender.kind === 'owner' || sender.kind === 'unidentified') return;
  try {
    const conversation_id = sender_conversation_id(database, caller);
    if (conversation_id === null) return;
    const resolved = typeof content === 'function' ? await content(conversation_id) : content;
    await conversations.record_message_to_agent(conversation_id, resolved, {
      sender_label: label,
      sender,
      recipient,
      sender_message_id: options.sender_message_id ?? null,
      sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
      delivery_failure,
    });
  } catch (error) {
    console.error('Recording a sent message in its sender conversation failed', error);
  }
}
export function sender_conversation_link_key(database: Database, sender: Principal): string {
  if (sender.kind === 'ticket') return `ticket:${sender.id}`;
  if (sender.kind === 'chief') return `agent:${CHIEF_AGENT_KEY}`;
  if (sender.kind === 'subagent') return `agent:${SUBAGENT_KEY_PREFIX}${sender.id}`;
  if (sender.kind === 'manager') {
    return `agent:${database.read((sql) => read_manager(sql, sender.id).item.manager_agent_key)}`;
  }
  throw new Error('the owner has no sender conversation link');
}
export interface SendMessageOptions {
  conversation_id?: string | null;
  created_conversation_id?: string | null;
  named_choice?: NamedChoice;
  owner_read_through_sequence?: number | null;
  sender_message_id?: string | null;
  sent_at_unix_milliseconds?: number | null;
  reconciles_sequence?: number | null;
  retain_created_conversation?: boolean;
  system_message?: boolean;
  /** Where outside the app the User wrote this, such as Slack. */
  from_place?: string;
  /** Only a message to the User can be urgent. */
  urgent?: boolean;
  admission?: MessageAdmission | null;
  recording_receipt?: NativeMessageOperation | null;
  chief_admission_signal?: AbortSignal;
}
export function send_message(
  conversations: ConversationSystem,
  database: Database,
  clock: Clock,
  ctx: RequestContext,
  recipient: Principal,
  message: string | ConversationMessageContent,
  mode: PromptDeliveryMode | undefined = undefined,
  options: SendMessageOptions = {},
): Promise<MessageDeliveryResult> {
  return own_recipient_delivery(conversations, () =>
    send_message_owned(conversations, database, clock, ctx, recipient, message, mode, options),
  );
}
async function send_message_owned(
  conversations: ConversationSystem,
  database: Database,
  clock: Clock,
  ctx: RequestContext,
  recipient: Principal,
  message: string | ConversationMessageContent,
  mode: PromptDeliveryMode | undefined = undefined,
  options: SendMessageOptions = {},
): Promise<MessageDeliveryResult> {
  const caller = ctx.principal;
  admitMessage(caller, recipient);
  const system_message = options.system_message ?? false;
  if (options.owner_read_through_sequence != null && system_message) {
    throw new Error('this sender cannot acknowledge messages with a reply');
  }
  if (system_message && recipient.kind === 'owner') {
    throw new PlannerError('validation', 'A system message cannot be addressed to the User');
  }
  if (recipient.kind !== 'owner')
    database.read((sql) => require_recipient_available(sql, recipient));
  const label = system_message
    ? 'Regular Staff'
    : recipient.kind === 'owner'
      ? sender_label(ctx)
      : database.read((sql) => sender_label(ctx, sql));
  const shown_label = options.from_place ? `${label}, from ${options.from_place}` : label;
  const content = typeof message === 'string' ? text_message_content(message) : message;
  const named = options.named_choice ?? {};
  const pick_against = async (
    target: string | null,
    saved: () => RunChoice,
    machine: () => string,
  ): Promise<RunChoice | null> => {
    if (!names_a_choice(named)) return null;
    const base =
      (target === null ? null : database.read((sql) => read_next_run_choice(sql, target))) ??
      saved();
    const switching =
      target !== null &&
      named.backend_key != null &&
      named.backend_key !== base.backend_key &&
      has_user_rights(caller) &&
      !system_message &&
      named.account_id != null;
    const pick = whole_pick(named, base, {
      backend_fixed: target !== null && !switching,
      can_change_account: has_user_rights(caller) && !system_message,
    });
    const destination = pick?.account_id;
    if (target !== null && destination && destination !== base.account_id) {
      const machine_id = machine();
      const refusal = database.read((sql) =>
        account_switch_refusal(sql, pick.backend_key, destination, machine_id, switching),
      );
      if (refusal) throw new PlannerError('validation', refusal);
    }
    if (target === null && pick !== null && named.account_id === undefined) {
      // The iPhone names the saved values on each first message. Only a change of them is a choice.
      const from = { employee_backend: base.backend_key, employee_account_id: base.account_id };
      const machine_id = machine();
      const account_id = database.read((sql) =>
        account_choice(sql, undefined, pick.backend_key, from, machine_id),
      );
      return { ...pick, account_id };
    }
    if (target !== null && pick)
      await discover_model(database, machine(), pick.backend_key, pick.model, pick.account_id);
    return pick;
  };
  const sender = system_message ? null : caller;
  const admission = options.admission ?? null;
  if (recipient.kind === 'owner') {
    if (sameAuthor(caller, recipient)) {
      throw new PlannerError('validation', 'The User cannot send a message to the same User');
    }
    const record = async () => {
      const current = sender_conversation_id(database, caller);
      if (current === null) {
        throw new PlannerError('not_found', 'the sender has no current conversation', {
          kind: caller.kind,
          id: caller.id,
        });
      }
      if ((await admission?.preflight(current)) != null)
        throw new PlannerError(
          'validation',
          'The conversation of the sender changed. Attach the files again.',
        );
      try {
        const resolved = typeof content === 'function' ? await content(current) : content;
        await conversations.record_message_to_owner(current, resolved, {
          sender_label: label,
          sender: caller,
          recipient,
          urgent: options.urgent,
          sender_message_id: options.sender_message_id ?? null,
          sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
          recording_receipt: options.recording_receipt ?? null,
        });
      } catch (error) {
        admission?.abort_before_dispatch();
        throw error;
      }
      admission?.finish(new PromptDeliveryStarted());
      return {
        recipient,
        conversation_id: current,
        fate: new MessageRecordedToOwner(),
      };
    };
    // Home custody records a local event. A native operation cannot hold its receipt.
    if (options.recording_receipt != null) return record();
    return conversation_start
      .conversation_link_lock(sender_conversation_link_key(database, caller))
      .run(record);
  }
  const metadata = {
    named_program:
      has_user_rights(caller) && !system_message && named.account_id != null
        ? (named.backend_key ?? undefined)
        : undefined,
    named_account_id:
      has_user_rights(caller) && !system_message ? (named.account_id ?? undefined) : undefined,
    sender_label: shown_label,
    mode,
    owner_read_through_sequence: options.owner_read_through_sequence ?? null,
    sender_message_id: options.sender_message_id ?? null,
    sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
    reconciles_sequence: options.reconciles_sequence ?? null,
    sender,
    recipient,
    recording_receipt: options.recording_receipt ?? null,
  };
  let delivered: conversation_start.DeliveredMessage | MessageDeliveryResult;
  try {
    if (recipient.kind === 'ticket') {
      delivered = await conversation_start
        .conversation_link_lock(`ticket:${recipient.id}`)
        .run(async () => {
          let ticket = database.read((sql) => read_ticket(sql, recipient.id));
          let target = options.conversation_id ?? ticket.conversation_id;
          if (admission !== null) {
            const prior = await admission.preflight(
              database.read((sql) => read_ticket(sql, recipient.id).conversation_id),
            );
            if (prior !== null) return prior;
          }
          if (sender !== null)
            database.read((sql) => refuse_message_the_ticket_would_drop(sql, recipient.id, sender));
          if (
            target === ticket.conversation_id &&
            database.read((sql) => needs_new_cloud_computer(sql, recipient.id))
          ) {
            await replace_cloud_computer(database, conversations, recipient.id, clock.nowUnix());
            ticket = database.read((sql) => read_ticket(sql, recipient.id));
            target = null;
          }
          return conversation_start.send_to_ticket_conversation(
            conversations,
            database,
            recipient.id,
            content,
            {
              ...metadata,
              pick: await pick_against(
                target,
                () => ticket_run_choice(ticket),
                () => ticket.machine_id,
              ),
              conversation_id: target,
              created_conversation_id:
                options.created_conversation_id ?? conversation_start.new_conversation_id(),
              now: clock.nowUnix(),
            },
          );
        });
    } else if (recipient.kind === 'chief') {
      delivered = await conversation_start
        .conversation_link_lock(`agent:${CHIEF_AGENT_KEY}`)
        .run(async () => {
          options.chief_admission_signal?.throwIfAborted();
          if (admission !== null) {
            const prior = await admission.preflight(
              conversation_start.read_agent_conversation(database, CHIEF_AGENT_KEY),
            );
            if (prior !== null) return prior;
          }
          const current = conversation_start.read_agent_conversation(database, CHIEF_AGENT_KEY);
          const target = options.conversation_id ?? current;
          const pick = await pick_against(
            target,
            () => database.read(conversation_start.chief_run_choice),
            () => database.read((sql) => agent_machine_id(sql, { kind: 'chief' })),
          );
          const values =
            target !== null && pick === null
              ? null
              : conversation_start.agent_resolve(database, pick);
          return conversation_start.send_to_agent_conversation(
            conversations,
            database,
            CHIEF_AGENT_KEY,
            content,
            values,
            {
              ...metadata,
              signal: options.chief_admission_signal,
              pick,
              retain_created_conversation: options.retain_created_conversation ?? false,
              conversation_id: target,
              created_conversation_id:
                options.created_conversation_id ?? conversation_start.new_conversation_id(),
            },
          );
        }, options.chief_admission_signal);
    } else {
      delivered = await manager_lifecycle_lock(recipient.id).run(async () => {
        const item = database.read((sql) => read_manager(sql, recipient.id).item);
        return conversation_start
          .conversation_link_lock(`agent:${item.manager_agent_key}`)
          .run(async () => {
            const current = conversation_start.read_agent_conversation(
              database,
              item.manager_agent_key,
            );
            if (admission !== null) {
              const prior = await admission.preflight(current);
              if (prior !== null) return prior;
            }
            const target = options.conversation_id ?? current;
            const pick = await pick_against(
              target,
              () => conversation_start.manager_run_choice(item),
              () => database.read((sql) => agent_machine_id(sql, { kind: 'manager', id: item.id })),
            );
            const resolved = conversation_start.manager_resolve(database, item, pick);
            const explicit_choice = pick !== null;
            const configuration = {
              employee_backend: resolved.backend_key,
              employee_launch_model: resolved.model,
              employee_launch_reasoning_effort: resolved.reasoning_effort,
              // An in-chat switch does not change the default for later conversations.
              employee_account_id:
                target === null ||
                resolved.backend_key !== item.manager_launch_configuration.employee_backend
                  ? resolved.account_id
                  : item.manager_launch_configuration.employee_account_id,
            };
            if (target !== null && explicit_choice)
              database.read((sql) =>
                validate_launch_configuration(
                  sql,
                  { ...configuration, employee_account_id: resolved.account_id },
                  item.id,
                ),
              );
            const result = await conversation_start.send_to_agent_conversation(
              conversations,
              database,
              item.manager_agent_key,
              content,
              resolved,
              {
                ...metadata,
                pick,
                conversation_id: target,
                created_conversation_id:
                  options.created_conversation_id ?? conversation_start.new_conversation_id(),
                required_manager_id: item.id,
                retain_created_conversation: options.retain_created_conversation ?? false,
              },
            );
            if (
              database.read((sql) => isAbove(sql, caller, workTarget(recipient))) &&
              ((current === null && result.conversation_id !== null) ||
                (explicit_choice &&
                  (result.fate instanceof PromptDeliveryStarted ||
                    result.fate instanceof PromptDeliveryQueued)))
            ) {
              database.write((tx) =>
                update_manager_launch_configuration(tx, item.id, configuration, {
                  principal: caller,
                  clock,
                  expected_configuration: item.manager_launch_configuration,
                  explicit_choice,
                }),
              );
            }
            return result;
          });
      });
    }
  } catch (error) {
    admission?.abort_before_dispatch();
    await record_in_sender_conversation(
      conversations,
      database,
      caller,
      sender,
      recipient,
      label,
      content,
      options,
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }
  if ('recipient' in delivered) return delivered;
  admission?.finish(delivered.fate);
  await record_in_sender_conversation(
    conversations,
    database,
    caller,
    sender,
    recipient,
    label,
    content,
    options,
    delivered.fate instanceof PromptDeliveryRefused ? delivered.fate.refusal_reason : null,
  );
  return {
    recipient,
    conversation_id: delivered.conversation_id,
    fate: delivered.fate,
  };
}
