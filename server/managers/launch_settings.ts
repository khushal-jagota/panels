import { require_usable_model } from '../conversation/backend_state.ts';
import {
  require_conversation_backend_key,
  require_non_worker_backend,
} from '../conversation/contracts.ts';
import { validate_launch_defaults } from '../worker_settings/service.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ConversationStartValues } from '../runtime/logic/conversation_start_resolution.ts';
import type { RunChoice } from '../conversation/logic/run_choice.ts';
import { read_conversation_run_choice } from '../conversation/record/data/run_choice.ts';
import { read_manager } from './data.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { home_machine_id } from '../machines/home.ts';
import type { AccountLaunchConfiguration } from '../drivers/core/launch_configuration.ts';
import { account_choice } from '../agent_accounts/choice.ts';
import type { ManagerLaunchConfiguration } from './contracts.ts';
export function validate_launch_configuration(
  sql: ReadSql,
  value: ManagerLaunchConfiguration,
  manager_id: string | null = null,
): void {
  require_non_worker_backend(value.employee_backend);
  require_usable_model(
    sql,
    value.employee_backend,
    value.employee_launch_model,
    manager_id === null
      ? home_machine_id(sql)
      : agent_machine_id(sql, { kind: 'manager', id: manager_id }),
    value.employee_account_id,
  );
}
export function manager_reuse_pick(
  sql: ReadSql,
  manager_id: string,
  conversation_id: string,
  values: ConversationStartValues | null,
  pick: RunChoice | null,
  steer_current_turn: boolean,
): RunChoice | null {
  const item = read_manager(sql, manager_id).item;
  if (
    pick !== null ||
    !item.launch_configuration_is_explicit ||
    values === null ||
    steer_current_turn
  )
    return pick;
  const running = read_conversation_run_choice(sql, conversation_id);
  if (running === null || running.backend_key !== values.backend_key) return null;
  // The conversation keeps its account. Another saved account waits for the next conversation.
  return running.model === values.model && running.reasoning_effort === values.reasoning_effort
    ? null
    : {
        backend_key: values.backend_key,
        account_id: running.account_id,
        model: values.model,
        reasoning_effort: values.reasoning_effort,
      };
}

export function parse_launch_configuration(
  sql: ReadSql,
  raw: Record<string, unknown>,
  saved: AccountLaunchConfiguration | null,
  runs_on: string,
): ManagerLaunchConfiguration {
  const { employee_account_id, ...rest } = raw;
  const defaults = validate_launch_defaults(rest);
  const employee_backend = require_conversation_backend_key(defaults.employee_backend);
  require_non_worker_backend(employee_backend);
  return {
    ...defaults,
    employee_backend,
    employee_account_id: account_choice(sql, employee_account_id, employee_backend, saved, runs_on),
  };
}
export function launch_configuration_json(
  configuration: ManagerLaunchConfiguration,
): Record<string, unknown> {
  return { ...configuration };
}
