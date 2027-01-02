import { mkdirSync } from 'node:fs';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { AgentAnswer } from '../drivers/core/question.ts';
import { read_supervisor } from '../managers/data.ts';
import { ask_agent } from '../memory/agents/ask.ts';
import type { HomeAgents } from '../memory/agents/home.ts';
import { read_writer } from './pages.ts';
import type { WrappedChoice } from './contracts.ts';
import { full_model_id, newest_of_family } from '../memory/agents/models.ts';

/** The agent and model that write the page. */
export interface Writer {
  readonly choice: WrappedChoice;
  readonly key: string;
  readonly agent_label: string;
  readonly model: string;
  /** About how many tokens these questions cost, from the length of each one. */
  tokens_for(question_lengths: readonly number[]): number;
  ask(text: string, signal: AbortSignal): Promise<AgentAnswer>;
}
export interface FoundWriter {
  readonly unavailable_choice?: WrappedChoice | null;
  readonly problem?: string;

  readonly writer: Writer | null;
  /** The home does not know yet if an agent is signed in, as in the first seconds after a start. */
  readonly looking: boolean;
  /** The agents that the home still cannot read after a minute. */
  readonly silent: readonly string[];
  /** The agents that can answer a question without their tools. */
  readonly able: readonly { readonly key: string; readonly label: string }[];
}
export type FindWriter = (requested?: WrappedChoice) => Promise<FoundWriter>;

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
  { machine, snapshot, accounts }: HomeAgents,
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
  return async (requested) => {
    const saved = requested ?? database.read(read_writer);
    const boss = database.read((sql) => read_supervisor(sql, 'chief')).manager_launch_configuration;
    const others = backends.backend_ids.filter((key) => key !== boss.employee_backend);
    // The Boss's own agent and model come first, because the person chose them for good work.
    const able = [boss.employee_backend, ...others].flatMap((key) => {
      const driver = backends.driver_of(key);
      const known = driver?.manifest.memory;
      return known?.works_without_other_tools ? [{ key, known, label: driver!.client.label }] : [];
    });
    const program = saved ? saved.backend_key : boss.employee_backend;
    const account_id = saved ? saved.account_id : boss.employee_account_id;
    const entry = able.find((item) => item.key === program);
    const unavailable = {
      writer: null,
      looking: false,
      silent: [],
      able,
      unavailable_choice: saved,
    };
    if (!entry || !account_id) return { ...unavailable, problem: 'Choose a model for Wrapped.' };
    const { key, known } = entry;
    const available = accounts(key);
    const selected = available.find((row) => row.account_id === account_id);
    if (!selected)
      return {
        ...unavailable,
        problem: 'The account is missing. Choose another account for Wrapped.',
      };
    const label = entry.label + (available.length > 1 ? ' ' + selected.name : '');
    const found = await snapshot(key, account_id);
    if (!found) {
      if (!is_silent_for_long(account_id)) return { ...unavailable, looking: true };
      return { ...unavailable, silent: [label], problem: label + ' did not answer.' };
    }
    silences.delete(account_id);
    if (!found.installed || found.identity?.status === 'unauthenticated')
      return { ...unavailable, problem: label + ' must be signed in.' };
    const models = found.available_models;
    const chosen = saved
      ? models.find((m) => m.model_id === saved.model_id)
      : (models.find((m) => m.model_id === boss.employee_launch_model) ??
        models.find((m) => m.model_id === newest_of_family(models, known.middle_model_family)) ??
        models[0]);
    if (!chosen)
      return { ...unavailable, problem: 'The model is unavailable. Choose a model for Wrapped.' };
    const choice = { backend_key: key, account_id, model_id: chosen.model_id };
    const is_small = full_model_id(chosen).toLowerCase().includes(known.small_model_family);
    const writer: Writer = {
      choice,
      key: JSON.stringify(choice),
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
        const host = await machine();
        if (!accounts(key).some((row) => row.account_id === account_id))
          throw new Error('The Wrapped account is missing.');
        return ask_agent(host, choice, {
          model: chosen.model_id,
          text,
          folder,
          signal,
        });
      },
    };
    return { writer, looking: false, silent: [], able };
  };
}
