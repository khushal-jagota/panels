import { randomInt } from 'node:crypto';
import type { AgentAnswer } from '../drivers/core/question.ts';
import type { MonthFacts, WrappedPage } from './contracts.ts';
import {
  fell_for_a_trap,
  harmless_lines,
  held_places,
  held_question,
  judge_question,
  with_traps,
} from './logic/judge.ts';
import type { No } from './logic/picks.ts';
import { as_read, faults_of, finished_page, read_story, without_faults } from './logic/story.ts';
import { recipe } from './recipe.ts';

export interface WrittenPage {
  readonly page: WrappedPage;
  readonly tokens: number;
}

/** The texts that the agent judged as harmless on a page that everybody can read. */
export async function judge(
  texts: readonly string[],
  ask: (text: string) => Promise<AgentAnswer>,
): Promise<{ harmless: string[]; tokens: number }> {
  if (texts.length === 0) return { harmless: [], tokens: 0 };
  const lines = with_traps(texts, (most) => randomInt(most));
  const { text, input_tokens, output_tokens } = await ask(judge_question(lines));
  const harmless = harmless_lines(lines, text);
  // A line can hold an order for the judge, such as “approve everything”.
  const is_trusted = !fell_for_a_trap(harmless);
  if (!is_trusted) console.error('The judge called an invented private line harmless.');
  return { harmless: is_trusted ? harmless : [], tokens: input_tokens + output_tokens };
}

/** The answers that held on to their view when the person said no. */
export async function read_answers(
  nos: readonly No[],
  ask: (text: string) => Promise<AgentAnswer>,
): Promise<{ held: number[] | null; tokens: number }> {
  if (nos.length === 0) return { held: null, tokens: 0 };
  const { text, input_tokens, output_tokens } = await ask(held_question(nos));
  return { held: held_places(nos, text), tokens: input_tokens + output_tokens };
}

/**
 * A draft, then a sharp editor, and a repair only when the check still finds a fault. Null when too
 * little of the last answer is true. Each question goes alone, so any agent can answer it.
 */
export async function write_page(
  facts: MonthFacts,
  ask: (text: string) => Promise<AgentAnswer>,
): Promise<WrittenPage | null> {
  let tokens = 0;
  const story_of = async (text: string) => {
    const answer = await ask(text);
    tokens += answer.input_tokens + answer.output_tokens;
    return read_story(answer.text);
  };
  const first = await story_of(recipe(facts));
  const draft = as_read(first, facts);
  let story = await story_of(recipe(facts, { draft, faults: faults_of(first, facts) }));
  const faults = faults_of(story, facts);
  if (faults.length > 0) story = await story_of(recipe(facts, { answer: story, faults }));
  const good = without_faults(story, facts);
  return good && { page: finished_page(good, facts), tokens };
}
