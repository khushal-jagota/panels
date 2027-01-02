import { accounts_on_machine } from '../agent_accounts/index.ts';
import { connected_accounts } from '../connections/connected.ts';
import type { AreaServices } from '../core/authority/register.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import {
  PromptDeliveryRefusalReason,
  PromptDeliveryRefused,
  require_conversation_backend_key,
} from '../conversation/contracts.ts';
import { stored_catalog } from '../conversation/backend_state.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { home_machine_id } from '../machines/home.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { send_message } from '../message_delivery/service.ts';
import { packages_here } from '../packages/data.ts';
import { read_chief_settings } from '../worker_settings/service.ts';
import type { FirstTask } from './contracts.ts';
import {
  hold_first_task_again,
  read_note,
  remove_home_setup,
  type HeldTask,
  type SetupNote,
} from './data.ts';
import { agent_is_ready } from './ready_agent.ts';

const TRY_AGAIN_MS = 30_000;
const MOST_STARTS = 3;

/** Holds the first task until the agent of The Boss can answer, and sends it once. */
export class FirstTaskSender {
  private readonly services: AreaServices;
  private note: SetupNote | null;
  private sending = false;
  private not_before = 0;
  constructor(services: AreaServices) {
    this.services = services;
    this.note = read_note(services.config.db_path);
  }
  read(): FirstTask | null {
    const note = read_note(this.services.config.db_path);
    if (!note || note.unfinished_step) return null;
    return this.services.database.read((sql) => ({
      text: note.first_task?.text ?? null,
      waits_for: waits_for(sql, note.first_task !== undefined),
      agent: boss_agent(sql),
      any_agent_is_ready: BUILT_IN_DRIVERS.some(({ driver_kind }) =>
        accounts_on_machine(sql, home_machine_id(sql), driver_kind).some((id) =>
          is_ready(sql, driver_kind, id),
        ),
      ),
    }));
  }
  begin(): void {
    this.not_before = 0;
    this.note = read_note(this.services.config.db_path);
    this.wake();
  }
  /** Another agent gets its own tries, and a refused message was a try of the last one. */
  agent_changed(): void {
    const { config, database } = this.services;
    const task = read_note(config.db_path)?.first_task;
    if (task && database.read((sql) => recorded_send(sql, task))?.state === 'refused')
      hold_first_task_again(config.db_path, task.text, 0);
    this.begin();
  }
  /** Each change of the home can be the one that the task waits for. */
  wake(): void {
    if (!this.note || this.sending || Date.now() < this.not_before) return;
    this.sending = true;
    void this.settle()
      .catch((error: unknown) => {
        this.not_before = Date.now() + TRY_AGAIN_MS;
        console.error('the first task was not sent', error);
      })
      .finally(() => {
        this.sending = false;
      });
  }
  private async settle(): Promise<void> {
    const { database, clock, config, conversationSystem } = this.services;
    this.note = read_note(config.db_path);
    if (!this.note || this.note.unfinished_step) return;
    const task = this.note.first_task;
    if (task === undefined) {
      if (database.read(boss_has_conversation)) this.end();
      return;
    }
    if (conversationSystem === undefined) return;
    // The record holds each message before an agent gets it. So a server that stopped between the
    // send and the end of the note finds the message here, and does not send it again.
    const recorded = database.read((sql) => recorded_send(sql, task));
    const last_try = task.failed_starts + 1 >= MOST_STARTS;
    if (recorded?.state === 'refused' && !stopped_by_person(recorded.outcome) && !last_try) {
      // The start failed and the message never arrived, so the task goes again as a new message.
      hold_first_task_again(config.db_path, task.text, task.failed_starts + 1);
      return this.settle();
    }
    if (recorded === undefined) {
      if (database.read((sql) => waits_for(sql, true)) !== null) return;
      const { fate } = await send_message(
        conversationSystem,
        database,
        clock,
        { principal: OWNER, conversationId: null },
        CHIEF,
        task.text,
        undefined,
        {
          sender_message_id: task.message_id,
          // The person sees the last refused message in the conversation.
          retain_created_conversation: last_try,
        },
      );
      if (
        fate instanceof PromptDeliveryRefused &&
        !last_try &&
        fate.refusal_reason !== PromptDeliveryRefusalReason.stopped_before_delivery
      )
        throw new Error('The Boss did not take it: ' + fate.refusal_reason);
    }
    this.end();
  }
  private end(): void {
    remove_home_setup(this.services.config.db_path);
    this.note = null;
  }
}

/** A task that the page of The Boss no longer shows must not wait, so a conversation ends the wait. */
function waits_for(sql: ReadSql, has_task: boolean): FirstTask['waits_for'] {
  if (boss_has_conversation(sql)) return null;
  const choice = read_chief_settings(sql).launch_defaults;
  if (!is_ready(sql, choice.employee_backend, choice.employee_account_id)) return 'agent';
  if (has_task) return null;
  const has_coding = packages_here(sql)('coding').added_manager_id !== null;
  // The Boss makes the project himself, from any repository that this account opens.
  const has_code =
    sql.get('SELECT 1 FROM project_repositories LIMIT 1') !== undefined ||
    connected_accounts(sql, 'github').some(({ state }) => state === 'active');
  return has_coding && !has_code ? 'code' : null;
}
const boss_agent = (sql: ReadSql): string =>
  read_chief_settings(sql).launch_defaults.employee_backend;
function is_ready(sql: ReadSql, key: string, account_id: string | null): boolean {
  const card = stored_catalog(
    sql,
    home_machine_id(sql),
    require_conversation_backend_key(key),
    account_id,
  );
  return card !== null && agent_is_ready(card);
}
interface RecordedSend {
  readonly state: string;
  readonly outcome: string | null;
}
const recorded_send = (sql: ReadSql, { message_id }: HeldTask): RecordedSend | undefined =>
  sql.get<RecordedSend>('SELECT state,outcome FROM messages WHERE message_id=?', [message_id]);
const stopped_by_person = (outcome: string | null): boolean =>
  outcome !== null &&
  JSON.parse(outcome).refusal_reason === PromptDeliveryRefusalReason.stopped_before_delivery;
/** A conversation that still starts can go away again, so one message must have arrived. */
const boss_has_conversation = (sql: ReadSql): boolean =>
  sql.get(
    "SELECT 1 FROM agents a JOIN messages m ON m.conversation_id=a.conversation_id AND m.state='delivered' WHERE a.agent_key=? LIMIT 1",
    [CHIEF_AGENT_KEY],
  ) !== undefined;
