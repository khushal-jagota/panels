import { mkdirSync } from 'node:fs';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { AgentAnswer } from '../drivers/core/question.ts';
import { read_supervisor } from '../managers/data.ts';
import { ask_agent } from '../memory/agents/ask.ts';
import type { HomeAgents } from '../memory/agents/home.ts';
import { full_model_id, newest_of_family } from '../memory/agents/models.ts';

/** The agent and model that write the page. */
export interface Writer {
  readonly agent_label: string;
  readonly model: string;
  /** About how many tokens a page costs, from the length of its question. */
  tokens_for(question_length: number): number;
  ask(text: string, signal: AbortSignal): Promise<AgentAnswer>;
}
/** Null: no agent on the home machine can answer a question without its tools. */
export type FindWriter = () => Promise<Writer | null>;

const TOKENS_FOR_A_CHARACTER = 0.38;
/** For an agent that nobody measured. */
const TOKENS_BESIDE = 12_000;
/** The draft and the editor. */
const QUESTIONS = 2;
/** A small model thinks for longer, and it needs a repair more often. */
const SMALL_MODEL = 2;
const ROUND = 5_000;

export function find_writer_with(
  { machine, snapshot }: HomeAgents,
  { backends, database }: { readonly backends: BackendHttpRuntime; readonly database: Database },
  /** An empty folder. The agent runs in it. */
  folder: string,
): FindWriter {
  return async () => {
    const boss = database.read((sql) => read_supervisor(sql, 'chief')).manager_launch_configuration;
    const others = backends.backend_ids.filter((key) => key !== boss.employee_backend);
    // The Boss's own agent and model come first, because the person chose them for good work.
    for (const key of [boss.employee_backend, ...others]) {
      const driver = backends.driver_of(key);
      const known = driver?.manifest.memory;
      if (!driver || !known?.works_without_other_tools) continue;
      const found = await snapshot(key);
      if (!found?.installed || found.identity?.status === 'unauthenticated') continue;
      const models = found.available_models;
      const chosen =
        (key === boss.employee_backend &&
          models.find(({ model_id }) => model_id === boss.employee_launch_model)) ||
        models.find(
          ({ model_id }) => model_id === newest_of_family(models, known.middle_model_family),
        ) ||
        models[0];
      if (!chosen) continue;
      const is_small = full_model_id(chosen).toLowerCase().includes(known.small_model_family);
      return {
        agent_label: driver.client.label,
        model: chosen.model_id,
        tokens_for(length) {
          const question = length * TOKENS_FOR_A_CHARACTER;
          const beside = known.tokens_beside_question ?? TOKENS_BESIDE;
          const all = QUESTIONS * (question + beside) * (is_small ? SMALL_MODEL : 1);
          return Math.ceil(all / ROUND) * ROUND;
        },
        async ask(text, signal) {
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          return ask_agent(await machine(), key, { model: chosen.model_id, text, folder, signal });
        },
      };
    }
    return null;
  };
}
