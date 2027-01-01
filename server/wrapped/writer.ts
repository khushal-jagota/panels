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
  readonly key: string;
  readonly agent_label: string;
  readonly model: string;
  /** About how many tokens these questions cost, from the length of each one. */
  tokens_for(question_lengths: readonly number[]): number;
  ask(text: string, signal: AbortSignal): Promise<AgentAnswer>;
}
export interface FoundWriter {
  readonly writer: Writer | null;
  /** The home does not know yet if an agent is signed in, as in the first seconds after a start. */
  readonly looking: boolean;
  /** The agents that the home still cannot read after a minute. */
  readonly silent: readonly string[];
  /** The agents that can answer a question without their tools. */
  readonly able: readonly { readonly key: string; readonly label: string }[];
}
export type FindWriter = () => Promise<FoundWriter>;

const TOKENS_FOR_A_CHARACTER = 0.38;
/** For an agent that nobody measured. */
const TOKENS_BESIDE = 12_000;
/** A small model thinks for longer, and it needs a repair more often. */
const SMALL_MODEL = 2;
const ROUND = 5_000;
/** The machine code of the home connects some seconds after a start. */
const LOOK_MS = 60_000;
/** The card asks again after 30 seconds, so a longer pause starts a new silence. */
const SAME_SILENCE_MS = 90_000;

export function find_writer_with(
  { machine, snapshot }: HomeAgents,
  { backends, database }: { readonly backends: BackendHttpRuntime; readonly database: Database },
  /** An empty folder. The agent runs in it. */
  folder: string,
): FindWriter {
  /** Since when the home cannot read an agent, and when it last tried. */
  const silences = new Map<string, { since: number; last: number }>();
  const is_silent_for_long = (key: string): boolean => {
    const now = Date.now();
    const before = silences.get(key);
    const since = before && now - before.last < SAME_SILENCE_MS ? before.since : now;
    silences.set(key, { since, last: now });
    return now - since >= LOOK_MS;
  };
  return async () => {
    const boss = database.read((sql) => read_supervisor(sql, 'chief')).manager_launch_configuration;
    const others = backends.backend_ids.filter((key) => key !== boss.employee_backend);
    // The Boss's own agent and model come first, because the person chose them for good work.
    const able = [boss.employee_backend, ...others].flatMap((key) => {
      const driver = backends.driver_of(key);
      const known = driver?.manifest.memory;
      return known?.works_without_other_tools ? [{ key, known, label: driver!.client.label }] : [];
    });
    const silent: string[] = [];
    for (const { key, known, label } of able) {
      const found = await snapshot(key, key);
      if (!found) {
        // Another agent must not get the words because the first one is not known yet.
        if (!is_silent_for_long(key)) return { writer: null, looking: true, silent, able };
        silent.push(label);
        continue;
      }
      silences.delete(key);
      if (!found.installed || found.identity?.status === 'unauthenticated') continue;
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
      const writer: Writer = {
        key,
        agent_label: label,
        model: chosen.model_id,
        tokens_for(lengths) {
          const beside = known.tokens_beside_question ?? TOKENS_BESIDE;
          const questions = lengths.map((length) => length * TOKENS_FOR_A_CHARACTER + beside);
          const all = questions.reduce((sum, one) => sum + one, 0) * (is_small ? SMALL_MODEL : 1);
          return Math.ceil(all / ROUND) * ROUND;
        },
        async ask(text, signal) {
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          const first_account = { backend_key: key, account_id: key };
          return ask_agent(await machine(), first_account, {
            model: chosen.model_id,
            text,
            folder,
            signal,
          });
        },
      };
      return { writer, looking: false, silent, able };
    }
    return { writer: null, looking: false, silent, able };
  };
}
