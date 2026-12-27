import { randomInt } from 'node:crypto';
import type { AgentAnswer } from '../drivers/core/question.ts';
import type { MonthFacts, WrappedPage } from './contracts.ts';
import { as_read, faults_of, finished_page, read_story, without_faults } from './logic/story.ts';
import { recipe } from './recipe.ts';

export interface WrittenPage {
  readonly page: WrappedPage;
  readonly tokens: number;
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
  return good && { page: finished_page(good, facts, randomInt(1, 10_000)), tokens };
}
