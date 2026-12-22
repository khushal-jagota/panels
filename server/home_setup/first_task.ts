import type { AreaServices } from '../core/authority/register.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PromptDeliveryRefused } from '../conversation/contracts.ts';
import { stored_catalog } from '../conversation/backend_state.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import { home_machine_id } from '../machines/home.ts';
import { send_message } from '../message_delivery/service.ts';
import { packages_here } from '../packages/data.ts';
import { CHIEF_SETTINGS_KEY, read_chief_settings } from '../worker_settings/service.ts';
import type { FirstTask } from './contracts.ts';
import {
  hold_first_task,
  read_note,
  remove_home_setup,
  type HeldTask,
  type SetupNote,
} from './data.ts';
import { agent_is_ready } from './ready_agent.ts';
import { choose_agent } from './service.ts';

const TRY_AGAIN_MS = 30_000;

/** Holds the first task until an agent can answer and Coding has its code, and sends it once. */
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
    return {
      text: note.first_task?.text ?? null,
      waits_for: this.services.database.read((sql) => this.waits_for(sql)),
    };
  }
  begin(): void {
    this.note = read_note(this.services.config.db_path);
    this.wake();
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
    const recorded = database.read((sql) => recorded_state(sql, task));
    // A refused message never arrived, so the task goes again as a new message.
    if (recorded === 'refused') {
      hold_first_task(config.db_path, task.text);
      return this.settle();
    }
    if (recorded === null) {
      if (database.read((sql) => this.waits_for(sql)) !== null) return;
      this.choose_ready_agent();
      const { fate } = await send_message(
        conversationSystem,
        database,
        clock,
        { principal: OWNER, conversationId: null },
        CHIEF,
        task.text,
        undefined,
        { sender_message_id: task.message_id },
      );
      if (fate instanceof PromptDeliveryRefused)
        throw new Error('The Boss did not take it: ' + fate.refusal_reason);
    }
    this.end();
  }
  private end(): void {
    remove_home_setup(this.services.config.db_path);
    this.note = null;
  }
  private waits_for(sql: ReadSql): FirstTask['waits_for'] {
    if (ready_agents(sql).length === 0) return 'agent';
    const has_coding = packages_here(sql)('coding').added_manager_id !== null;
    const has_code = sql.get('SELECT 1 FROM projects WHERE repository_url IS NOT NULL LIMIT 1');
    return has_coding && has_code === undefined ? 'code' : null;
  }
  /** The chosen agent can fail to install while the person signs in to another one. */
  private choose_ready_agent(): void {
    const { ready, own } = this.services.database.read((sql) => ({
      ready: ready_agents(sql),
      own: read_chief_settings(sql).launch_defaults.employee_backend,
    }));
    if (!ready.includes(own)) choose_agent(this.services, ready[0]!, '');
  }
}

function ready_agents(sql: ReadSql): string[] {
  const machine = home_machine_id(sql);
  return BUILT_IN_DRIVERS.map(({ driver_kind }) => driver_kind as string).filter((key) => {
    const card = stored_catalog(sql, machine, key as Parameters<typeof stored_catalog>[2]);
    return card !== null && agent_is_ready(card);
  });
}
const recorded_state = (sql: ReadSql, { message_id }: HeldTask): string | null =>
  sql.get<{ state: string }>('SELECT state FROM messages WHERE message_id=?', [message_id])
    ?.state ?? null;
const boss_has_conversation = (sql: ReadSql): boolean =>
  sql.get('SELECT 1 FROM agents WHERE agent_key=? AND conversation_id IS NOT NULL', [
    CHIEF_SETTINGS_KEY,
  ]) !== undefined;
