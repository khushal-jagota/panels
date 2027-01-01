import { is_setting } from '../../core/setting_names.ts';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import type { MachineAdapterHost } from '../../executor/machine/adapters.ts';
import { NotSignedInHere } from '../../executor/machine/login_folders/index.ts';

/** Answers one question with the agent and the account that the person chose. */
export async function ask_agent(
  host: MachineAdapterHost,
  { backend_key, account_id }: { readonly backend_key: string; readonly account_id: string },
  question: AgentQuestion,
): Promise<AgentAnswer> {
  if (!host.drivers.some((candidate) => candidate.instance_id === backend_key))
    throw new AgentAnswerRefused('failed', `${backend_key} is not known`);
  const driver = open_account(host, backend_key, account_id);
  if (driver.executor.answer_question === undefined)
    throw new AgentAnswerRefused('failed', `${backend_key} cannot answer without its tools`);
  const environment = { ...driver.host.environment };
  for (const name of Object.keys(environment)) if (is_setting(name)) delete environment[name];
  return driver.executor.answer_question(
    { ...driver.host, environment, panels_server_url: '' },
    question,
  );
}
function open_account(host: MachineAdapterHost, backend_key: string, account_id: string) {
  try {
    return host.account(backend_key, account_id);
  } catch (error) {
    if (error instanceof NotSignedInHere) throw new AgentAnswerRefused('signed_out', error.message);
    throw error;
  }
}
