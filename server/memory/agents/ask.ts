import { is_setting } from '../../core/setting_names.ts';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import type { MachineAdapterHost } from '../../executor/machine/adapters.ts';

/** Answers one question with the agent that the person chose. */
export async function ask_agent(
  host: MachineAdapterHost,
  backend_key: string,
  question: AgentQuestion,
): Promise<AgentAnswer> {
  const driver = host.drivers.find((candidate) => candidate.instance_id === backend_key);
  if (driver === undefined) throw new AgentAnswerRefused('failed', `${backend_key} is not known`);
  if (driver.executor.answer_question === undefined)
    throw new AgentAnswerRefused('failed', `${backend_key} cannot answer without its tools`);
  const environment = { ...driver.host.environment };
  for (const name of Object.keys(environment)) if (is_setting(name)) delete environment[name];
  return driver.executor.answer_question(
    { ...driver.host, environment, panels_server_url: '' },
    question,
  );
}
